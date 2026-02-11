const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;
const API_KEY = process.env.API_KEY || 'HR_SYSTEM_SECRET_KEY';

// Middleware
app.use(cors());
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '50mb' }));

// Auth Middleware (To protect against unauthorized remote access)
const authenticate = (req, res, next) => {
    const apiKey = req.headers['x-api-key'];
    if (apiKey && apiKey === API_KEY) {
        next();
    } else {
        res.status(401).json({ success: false, error: 'Unauthorized access. Valid API Key required.' });
    }
};

// Protect all /api/data and /api/users routes
app.use('/api', (req, res, next) => {
    if (req.path === '/health' || req.method === 'OPTIONS') return next();
    authenticate(req, res, next);
});

// Database setup
const dbPath = path.join(__dirname, 'hr_system.db');
const db = new Database(dbPath);

// Initialize database tables
function initDatabase() {
    // Create users table
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        role TEXT NOT NULL,
        name TEXT,
        avatarUrl TEXT,
        permissions TEXT,
        customShortcuts TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create main data table with user_id support
    db.exec(`
    CREATE TABLE IF NOT EXISTS app_data (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 0,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, key)
    )
  `);

    // Create sync log table with user_id support
    db.exec(`
    CREATE TABLE IF NOT EXISTS sync_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 0,
      action TEXT NOT NULL,
      key TEXT NOT NULL,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      client_id TEXT
    )
  `);

    // --- Robust Migrations for Existing Databases ---
    try {
        // 1. Migrate app_data (Check for user_id)
        const appDataInfo = db.prepare("PRAGMA table_info(app_data)").all();
        if (!appDataInfo.some(c => c.name === 'user_id')) {
            console.log('🚀 [Migration] app_data is outdated. Performing structural migration...');
            db.transaction(() => {
                db.exec(`
                    ALTER TABLE app_data RENAME TO app_data_old;
                    CREATE TABLE app_data (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id INTEGER DEFAULT 0,
                        key TEXT NOT NULL,
                        value TEXT NOT NULL,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE(user_id, key)
                    );
                    INSERT INTO app_data (user_id, key, value, updated_at)
                    SELECT 0, key, value, updated_at FROM app_data_old;
                    DROP TABLE app_data_old;
                `);
            })();
            console.log('✅ [Migration] app_data migrated successfully.');
        }

        // 2. Migrate sync_log (Check for user_id)
        const syncLogInfo = db.prepare("PRAGMA table_info(sync_log)").all();
        if (!syncLogInfo.some(c => c.name === 'user_id')) {
            console.log('🚀 [Migration] sync_log is outdated. Adding user_id...');
            db.exec("ALTER TABLE sync_log ADD COLUMN user_id INTEGER DEFAULT 0");
        }

        // 3. Migrate users (Check for newer columns like permissions)
        const usersInfo = db.prepare("PRAGMA table_info(users)").all();
        if (usersInfo.length > 0) {
            if (!usersInfo.some(c => c.name === 'permissions')) {
                console.log('🚀 [Migration] users table is outdated. Adding permissions column...');
                db.exec("ALTER TABLE users ADD COLUMN permissions TEXT");
            }
            if (!usersInfo.some(c => c.name === 'customShortcuts')) {
                console.log('🚀 [Migration] users table is outdated. Adding customShortcuts column...');
                db.exec("ALTER TABLE users ADD COLUMN customShortcuts TEXT");
            }
        }

    } catch (migrationError) {
        console.error('❌ [Migration Critical Error]:', migrationError);
    }

    // Insert default admin if not exists
    const adminExists = db.prepare('SELECT id FROM users WHERE username = ?').get('1');
    if (!adminExists) {
        db.prepare(`
      INSERT INTO users (username, password, role, name, avatarUrl) 
      VALUES (?, ?, ?, ?, ?)
    `).run('1', '1', 'admin', 'مدير النظام', 'https://i.pravatar.cc/150?u=admin');
    }

    console.log('✅ Database initialized and migrated successfully');
}

initDatabase();

// API Routes

// Health check
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        message: 'HR System Server is running',
        timestamp: new Date().toISOString()
    });
});

// Get all data
app.get('/api/data', (req, res) => {
    try {
        const userId = req.query.userId ? parseInt(req.query.userId) : null;
        let rows;
        if (userId === null) {
            rows = db.prepare('SELECT user_id, key, value, updated_at FROM app_data').all();
        } else {
            rows = db.prepare('SELECT key, value, updated_at FROM app_data WHERE user_id = ?').all(userId);
        }

        const data = {};
        rows.forEach(row => {
            let val;
            try {
                val = JSON.parse(row.value);
            } catch (e) {
                val = row.value;
            }

            if (userId === null && data[row.key] && Array.isArray(data[row.key]) && Array.isArray(val)) {
                data[row.key] = data[row.key].concat(val);
            } else {
                data[row.key] = val;
            }
        });

        res.json({ success: true, data });
    } catch (error) {
        console.error('Error fetching data:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Get specific key
app.get('/api/data/:key', (req, res) => {
    try {
        const { key } = req.params;
        const userId = req.query.userId ? parseInt(req.query.userId) : 0;

        const stmt = db.prepare('SELECT value, updated_at FROM app_data WHERE key = ? AND user_id = ?');
        const row = stmt.get(key, userId);

        if (row) {
            let value;
            try {
                value = JSON.parse(row.value);
            } catch (e) {
                value = row.value;
            }
            res.json({ success: true, data: value, updated_at: row.updated_at });
        } else {
            res.status(404).json({ success: false, error: 'Key not found' });
        }
    } catch (error) {
        console.error('Error fetching key:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Set data (single key)
app.post('/api/data/:key', (req, res) => {
    try {
        const { key } = req.params;
        const { value } = req.body;
        const userId = req.query.userId ? parseInt(req.query.userId) : 0;
        const clientId = req.headers['x-client-id'] || 'unknown';

        const valueStr = typeof value === 'string' ? value : JSON.stringify(value);

        const stmt = db.prepare(`
      INSERT INTO app_data (user_id, key, value, updated_at) 
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, key) DO UPDATE SET 
        value = excluded.value,
        updated_at = CURRENT_TIMESTAMP
    `);

        stmt.run(userId, key, valueStr);

        // Log sync
        const logStmt = db.prepare('INSERT INTO sync_log (user_id, action, key, client_id) VALUES (?, ?, ?, ?)');
        logStmt.run(userId, 'UPDATE', key, clientId);

        res.json({ success: true, message: 'Data saved successfully' });
    } catch (error) {
        console.error('Error saving data:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// User routes
app.get('/api/users', (req, res) => {
    try {
        const users = db.prepare('SELECT * FROM users').all().map(u => ({
            ...u,
            permissions: JSON.parse(u.permissions || '{}'),
            customShortcuts: JSON.parse(u.customShortcuts || '[]')
        }));
        res.json({ success: true, data: users });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

app.post('/api/users', (req, res) => {
    try {
        const user = req.body;
        const stmt = db.prepare(`
            INSERT INTO users (id, username, password, role, name, avatarUrl, permissions, customShortcuts)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                username = excluded.username,
                password = excluded.password,
                role = excluded.role,
                name = excluded.name,
                avatarUrl = excluded.avatarUrl,
                permissions = excluded.permissions,
                customShortcuts = excluded.customShortcuts,
                updated_at = CURRENT_TIMESTAMP
        `);
        stmt.run(
            user.id,
            user.username,
            user.password,
            user.role,
            user.name,
            user.avatarUrl,
            JSON.stringify(user.permissions || {}),
            JSON.stringify(user.customShortcuts || [])
        );
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

app.delete('/api/users/:id', (req, res) => {
    try {
        db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// Error handling middleware
app.use((err, req, res, next) => {
    console.error('Server error:', err);
    res.status(500).json({
        success: false,
        error: 'Internal server error',
        message: err.message
    });
});

// Start server
app.listen(PORT, '0.0.0.0', () => {
    console.log('='.repeat(50));
    console.log('🚀 HR Management System Server v1.1.5 (Advanced UI & Table System Update)');
    console.log('='.repeat(50));
    console.log(`✅ Server running on port ${PORT}`);
    console.log(`📊 Database: ${dbPath}`);
    console.log(`🌐 Access from network: http://<server-ip>:${PORT}`);
    console.log('='.repeat(50));
});

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('\n🛑 Shutting down server...');
    db.close();
    process.exit(0);
});
