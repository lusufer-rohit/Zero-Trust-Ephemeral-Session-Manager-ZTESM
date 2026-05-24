const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'database.sqlite'));

try {
    const users = db.prepare('SELECT username, role, isPremium, deviceId, forceLogout, boundIp FROM users').all();
    console.log('--- ALL USERS ---');
    console.log(JSON.stringify(users, null, 2));
} catch (e) {
    console.error('Error reading users:', e);
}
