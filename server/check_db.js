const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'database.sqlite'));

try {
    const services = db.prepare('SELECT * FROM services LIMIT 5').all();
    console.log('--- Services Check ---');
    console.log('Count:', db.prepare('SELECT COUNT(*) as c FROM services').get().c);
    console.log('Sample:', JSON.stringify(services, null, 2));

    const users = db.prepare('SELECT * FROM users LIMIT 5').all();
    console.log('\n--- Users Check ---');
    console.log('Count:', db.prepare('SELECT COUNT(*) as c FROM users').get().c);
    
    const settings = db.prepare('SELECT * FROM settings').all();
    console.log('\n--- Settings Check ---');
    console.log(JSON.stringify(settings, null, 2));

} catch (e) {
    console.error('Database Error:', e.message);
}
