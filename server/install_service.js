const Service = require('node-windows').Service;
const path = require('path');

// Create a new service object
const svc = new Service({
    name: 'HR_Management_Agent',
    description: 'الخادم الوسيط لمنظومة الموارد البشرية - يربط بين تطبيق سطح المكتب والويب',
    script: path.join(__dirname, 'server.js'),
    nodeOptions: [
        '--harmony',
        '--max_old_space_size=4096'
    ]
});

// Calculate wait time based on service activity
// Listen for the "install" event, which indicates the
// process is available as a service.
svc.on('install', function () {
    console.log('Installation Complete.');
    svc.start();
    console.log('Service Started.');
});

// Just in case this file is run twice.
svc.on('alreadyinstalled', function () {
    console.log('This service is already installed.');
    console.log('Attempting to start it...');
    svc.start();
});

// Installs the service
svc.install();
