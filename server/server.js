const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;
const DATA_DIR = __dirname;
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const COOKIES_FILE = path.join(DATA_DIR, 'cookies.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const JWT_SECRET_FILE = path.join(DATA_DIR, 'jwt_secret.txt');
// OTA: folder containing latest extension files (admin puts files here)
const EXT_UPDATE_DIR = path.join(DATA_DIR, 'ext_update');
if (!fs.existsSync(EXT_UPDATE_DIR)) {
    fs.mkdirSync(EXT_UPDATE_DIR, { recursive: true });
    console.log('📁 Created ext_update/ directory for OTA updates');
}

app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, path) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
}));

// --- JWT Secret Initialization ---
let JWT_SECRET = '';
if (!fs.existsSync(JWT_SECRET_FILE)) {
    JWT_SECRET = require('crypto').randomBytes(32).toString('hex');
    fs.writeFileSync(JWT_SECRET_FILE, JWT_SECRET);
} else {
    JWT_SECRET = fs.readFileSync(JWT_SECRET_FILE, 'utf8').trim();
}

// --- Crypto Initialization (AES-256-GCM) ---
const ENCRYPTION_KEY_FILE = path.join(DATA_DIR, 'encryption_key.txt');
let ENCRYPTION_KEY = Buffer.alloc(32);
if (!fs.existsSync(ENCRYPTION_KEY_FILE)) {
    ENCRYPTION_KEY = crypto.randomBytes(32);
    fs.writeFileSync(ENCRYPTION_KEY_FILE, ENCRYPTION_KEY.toString('hex'));
} else {
    ENCRYPTION_KEY = Buffer.from(fs.readFileSync(ENCRYPTION_KEY_FILE, 'utf8').trim(), 'hex');
}
const ALGORITHM = 'aes-256-gcm';

function encrypt(text) {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv(ALGORITHM, ENCRYPTION_KEY, iv);
    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');
    return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

function decrypt(text) {
    if (!text || !text.includes(':')) return text; // Legacy unencrypted format
    try {
        const parts = text.split(':');
        if (parts.length !== 3) return text;
        const iv = Buffer.from(parts[0], 'hex');
        const authTag = Buffer.from(parts[1], 'hex');
        const encryptedText = parts[2];
        const decipher = crypto.createDecipheriv(ALGORITHM, ENCRYPTION_KEY, iv);
        decipher.setAuthTag(authTag);
        let decrypted = decipher.update(encryptedText, 'hex', 'utf8');
        decrypted += decipher.final('utf8');
        return decrypted;
    } catch (e) {
        return text; // Fallback if decryption fails
    }
}

// --- WebSocket Setup ---
const wsClients = new Map();
wss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token');
    if (!token) return ws.close();

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return ws.close();
        ws.user = user;
        wsClients.set(user.username, ws);
        
        ws.on('close', () => {
            if (wsClients.get(user.username) === ws) {
                wsClients.delete(user.username);
            }
        });
    });
});

// --- Database Initialization ---
const db = new Database(path.join(DATA_DIR, 'database.sqlite'));

db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        username TEXT PRIMARY KEY,
        password TEXT,
        role TEXT,
        isPremium INTEGER,
        deviceId TEXT,
        forceLogout INTEGER,
        premiumExpiry INTEGER
    );
    CREATE TABLE IF NOT EXISTS services (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_name TEXT,
        account_name TEXT,
        cookies TEXT,
        isPremium INTEGER
    );
    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
    );
    CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT,
        service_id INTEGER,
        action TEXT,
        timestamp INTEGER
    );
`);

// --- Database Migration for Existing Tables ---
try {
    db.prepare('ALTER TABLE users ADD COLUMN premiumExpiry INTEGER DEFAULT 0').run();
    console.log('Migration: Added premiumExpiry to users table');
} catch (e) {}
try {
    db.prepare('ALTER TABLE users ADD COLUMN boundIp TEXT').run();
    console.log('Migration: Added boundIp to users table');
} catch (e) {}
try {
    db.prepare('UPDATE users SET boundIp = NULL').run();
    console.log('Migration: Cleared all old IP bindings');
} catch (e) {}

// --- Default Settings Init ---
const getSetting = (key) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : null;
};
const setSetting = (key, val) => {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, val);
};

if (getSetting('premiumSystemEnabled') === null) setSetting('premiumSystemEnabled', '1');
if (getSetting('telegramBotToken') === null) setSetting('telegramBotToken', '');
if (getSetting('telegramChatId') === null) setSetting('telegramChatId', '');
// OTA Update System defaults
if (getSetting('ext_version') === null) setSetting('ext_version', '1.3.0');
if (getSetting('ext_changelog') === null) setSetting('ext_changelog', 'Initial OTA update system added.');
if (getSetting('ext_download_url') === null) setSetting('ext_download_url', '');

async function sendTelegramAlert(message) {
    const token = getSetting('telegramBotToken');
    const chatId = getSetting('telegramChatId');
    if (!token || !chatId) return;
    try {
        const url = `https://api.telegram.org/bot${token}/sendMessage`;
        await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML' })
        });
    } catch (e) {
        console.error('Telegram alert failed:', e);
    }
}

// Ensure default admin exists if DB is completely fresh and no JSON exists
const adminCheck = db.prepare('SELECT * FROM users WHERE username = ?').get('admin');
if (!adminCheck && !fs.existsSync(USERS_FILE)) {
    db.prepare('INSERT INTO users (username, password, role, isPremium, deviceId, forceLogout, premiumExpiry) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('admin', bcrypt.hashSync('8585', 10), 'admin', 1, null, 0, 0);
}
// Heal admin forceLogout state on startup
try {
    db.prepare("UPDATE users SET forceLogout = 0 WHERE username = 'admin'").run();
} catch (e) {
    console.error("Heal admin state error:", e);
}

// --- Data Migration ---
function migrateData() {
    // Check if we need to migrate the services table from old 'name' PK to new structure
    try {
        const check = db.prepare("PRAGMA table_info(services)").all();
        const hasGroupName = check.some(c => c.name === 'group_name');
        if (!hasGroupName) {
            console.log('Upgrading services table schema...');
            // Backup old data
            const oldData = db.prepare("SELECT * FROM services").all();
            db.exec("DROP TABLE services");
            db.exec(`
                CREATE TABLE services (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    group_name TEXT,
                    account_name TEXT,
                    cookies TEXT,
                    isPremium INTEGER
                )
            `);
            const insert = db.prepare("INSERT INTO services (group_name, account_name, cookies, isPremium) VALUES (?, ?, ?, ?)");
            db.transaction(() => {
                for (const row of oldData) {
                    insert.run(row.name, 'Account 1', row.cookies, row.isPremium);
                }
            })();
        }
    } catch(e) { console.error('Migration error (schema):', e); }

    if (fs.existsSync(USERS_FILE)) {
        console.log('Migrating users.json to database...');
        try {
            const oldUsers = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
            const insertUser = db.prepare('INSERT OR IGNORE INTO users (username, password, role, isPremium, deviceId, forceLogout, premiumExpiry) VALUES (?, ?, ?, ?, ?, ?, ?)');
            db.transaction(() => {
                for (const u of oldUsers) {
                    const hashed = bcrypt.hashSync(u.password, 10);
                    insertUser.run(u.username, hashed, u.role, u.isPremium ? 1 : 0, u.deviceId || null, u.forceLogout ? 1 : 0, 0);
                }
            })();
            fs.renameSync(USERS_FILE, USERS_FILE + '.backup');
        } catch(e) { console.error('Error migrating users:', e); }
    }
    
    if (fs.existsSync(COOKIES_FILE)) {
        console.log('Migrating cookies.json to database...');
        try {
            const oldCookies = JSON.parse(fs.readFileSync(COOKIES_FILE, 'utf8'));
            const insertSvc = db.prepare('INSERT INTO services (group_name, account_name, cookies, isPremium) VALUES (?, ?, ?, ?)');
            db.transaction(() => {
                for (const svc in oldCookies) {
                    let entry = oldCookies[svc];
                    if (typeof entry === 'string') {
                        insertSvc.run(svc, 'Account 1', entry, 0);
                    } else if (entry && entry.cookies) {
                        const cookieData = typeof entry.cookies === 'string' ? entry.cookies : JSON.stringify(entry.cookies);
                        insertSvc.run(svc, 'Account 1', cookieData, entry.isPremium ? 1 : 0);
                    }
                }
            })();
            fs.renameSync(COOKIES_FILE, COOKIES_FILE + '.backup');
        } catch(e) { console.error('Error migrating cookies:', e); }
    }

    if (fs.existsSync(SETTINGS_FILE)) {
        console.log('Migrating settings.json to database...');
        try {
            const oldSetting = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
            if (oldSetting.premiumSystemEnabled !== undefined) {
                setSetting('premiumSystemEnabled', oldSetting.premiumSystemEnabled ? '1' : '0');
            }
            if (oldSetting.broadcast_msg) {
                setSetting('broadcast_msg', oldSetting.broadcast_msg);
            }
            fs.renameSync(SETTINGS_FILE, SETTINGS_FILE + '.backup');
        } catch(e) { console.error('Error migrating settings:', e); }
    }
}
migrateData();

// --- Auth Middleware ---
function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'Authentication required' });
    
    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.status(403).json({ success: false, message: 'Invalid or expired token' });
        req.user = user;
        next();
    });
}

function requireAdmin(req, res, next) {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ success: false, message: 'Admin privileges required' });
    }
    next();
}

// --- Standard Endpoints ---

// 1. Auth / Login
app.post('/login', (req, res) => {
    const { username, password, deviceId } = req.body;
    
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user) return res.status(401).json({ success: false, message: 'Invalid Credentials' });
    
    const validPassword = bcrypt.compareSync(password, user.password);
    if (!validPassword) {
        sendTelegramAlert(`⚠️ <b>Failed Login</b>\nUser: @${username}\nReason: Invalid Password`);
        return res.status(401).json({ success: false, message: 'Invalid Credentials' });
    }
    
    // Check Premium Expiry
    let isPrem = Boolean(user.isPremium);
    if (isPrem && user.role !== 'admin' && user.premiumExpiry > 0 && user.premiumExpiry < Date.now()) {
        db.prepare('UPDATE users SET isPremium = 0 WHERE username = ?').run(username);
        isPrem = false;
        sendTelegramAlert(`⏳ <b>Premium Expired</b>\nUser: @${username}`);
    }

    // Device Binding Enforcement (Legacy Device ID) - Skipped for admin
    if (deviceId && user.role !== 'admin') {
        if (!user.deviceId) {
            db.prepare('UPDATE users SET deviceId = ? WHERE username = ?').run(deviceId, username);
            sendTelegramAlert(`✅ <b>New Device Bound</b>\nUser: @${user.username}\nDevice ID: ${deviceId}`);
        } else if (user.deviceId !== deviceId) {
            return res.status(401).json({ success: false, message: 'Account is bound to another device!' });
        }
    }

    // Clear forceLogout
    if (user.forceLogout === 1) {
        db.prepare('UPDATE users SET forceLogout = 0 WHERE username = ?').run(username);
    }

    // Generate JWT
    const token = jwt.sign({ 
        username: user.username, 
        role: user.role, 
        isPremium: isPrem 
    }, JWT_SECRET, { expiresIn: '7d' });

    res.json({
        success: true,
        token,
        role: user.role,
        isPremium: isPrem,
        premiumExpiry: user.premiumExpiry || 0,
        message: `Logged in as ${user.role}`
    });
});

// Validate session heartbeat
app.post('/validate-session', authenticateToken, (req, res) => {
    // 1. Immediate bulletproof return for admin to ensure admin never logs out
    if (req.user && (req.user.username === 'admin' || req.user.role === 'admin')) {
        return res.json({ valid: true });
    }

    const { deviceId } = req.body;
    try {
        const user = db.prepare('SELECT * FROM users WHERE username = ?').get(req.user.username);
        if (!user) return res.json({ valid: false, reason: 'User not found' });
        
        // 2. Extra safety: Bypass checks if user is admin role in the DB
        if (user.role === 'admin' || user.username === 'admin') {
            return res.json({ valid: true });
        }
        
        if (user.forceLogout === 1) return res.json({ valid: false, reason: 'forced_logout' });
        if (user.deviceId && user.deviceId !== deviceId) return res.json({ valid: false, reason: 'device_mismatch' });
        
        res.json({ valid: true });
    } catch (e) {
        console.error('Session validation error (SQLite locked/busy):', e);
        // Fail-safe: Return valid: true on database locks to prevent accidental logouts of standard users
        res.json({ valid: true, error: 'transient_db_error' });
    }
});

// Signup
app.post('/signup', (req, res) => {
    const { username, password, deviceId } = req.body;
    if (!username || !password) return res.status(400).json({ success: false, message: 'Username and password required' });

    const existing = db.prepare('SELECT username FROM users WHERE username = ?').get(username);
    if (existing) return res.status(400).json({ success: false, message: 'Username already exists' });
    
    const hashed = bcrypt.hashSync(password, 10);
    db.prepare('INSERT INTO users (username, password, role, isPremium, deviceId, forceLogout, premiumExpiry) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, hashed, 'user', 0, deviceId || null, 0, 0);
      
    res.json({ success: true, message: 'Account created successfully!' });
});

// Public Device Reset
app.post('/public/reset-device', (req, res) => {
    const { username } = req.body;
    if (!username) return res.status(400).json({ success: false, message: 'Username is required' });

    const cleanUser = username.replace(/^@+/, '').trim().toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(cleanUser);
    if (!user) {
        return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (cleanUser === 'admin') {
        return res.status(403).json({ success: false, message: 'Default admin cannot be reset via public API' });
    }

    db.prepare('UPDATE users SET deviceId = null, boundIp = null, forceLogout = 1 WHERE username = ?')
      .run(cleanUser);

    sendTelegramAlert(`🔄 <b>Self Device Reset</b>\nUser: @${cleanUser}\nReset via login screen`);

    res.json({ success: true, message: 'Device binding reset successfully! You can now log in from your new device.' });
});

// 2. Settings Endpoints
// --- OTA: Public version check endpoint ---
app.get('/version', (req, res) => {
    try {
        const version = getSetting('ext_version') || '1.3.0';
        const changelog = getSetting('ext_changelog') || '';
        const downloadUrl = getSetting('ext_download_url') || '';
        res.json({ success: true, version, changelog, downloadUrl });
    } catch (e) {
        res.status(500).json({ success: false, message: 'Version fetch error' });
    }
});

// --- OTA: Bundle endpoint — returns all updated extension file contents as JSON ---
app.get('/update/bundle', (req, res) => {
    const updatableFiles = ['popup.js', 'popup.css', 'popup.html', 'background.js', 'manifest.json'];
    const bundle = {};
    let foundAny = false;
    const version = getSetting('ext_version') || '1.3.0';
    const changelog = getSetting('ext_changelog') || '';

    for (const file of updatableFiles) {
        const filePath = path.join(EXT_UPDATE_DIR, file);
        if (fs.existsSync(filePath)) {
            let content = fs.readFileSync(filePath, 'utf8');
            if (file === 'manifest.json') {
                try {
                    const parsed = JSON.parse(content);
                    parsed.version = version;
                    content = JSON.stringify(parsed, null, 2);
                } catch (e) {
                    console.error("Failed to inject version into manifest.json:", e);
                }
            }
            bundle[file] = content;
            foundAny = true;
        }
    }

    if (!foundAny) {
        return res.status(404).json({
            success: false,
            message: 'No update files found. Admin: put new extension files in server/ext_update/ folder.'
        });
    }

    res.json({ success: true, bundle, version, changelog, fileCount: Object.keys(bundle).length });
});

// --- OTA: Download latest extension ZIP ---
app.get('/update/download', (req, res) => {
    // 1. If local 'update.zip' exists in the server directory, serve it directly
    const localFilePath = path.join(__dirname, 'update.zip');
    if (fs.existsSync(localFilePath)) {
        return res.download(localFilePath, 'extension-update.zip');
    }

    // 2. Fallback to settings
    const downloadUrl = getSetting('ext_download_url') || '';
    if (!downloadUrl) {
        return res.status(404).json({ success: false, message: 'No update file configured' });
    }
    // If it's a local file path, serve it; if it's a URL, redirect
    if (downloadUrl.startsWith('http')) {
        return res.redirect(downloadUrl);
    }
    const filePath = path.join(__dirname, downloadUrl);
    if (fs.existsSync(filePath)) {
        res.download(filePath, 'extension-update.zip');
    } else {
        res.status(404).json({ success: false, message: 'Update file not found on server' });
    }
});

app.get('/settings', (req, res) => {
    try {
        const isPremiumActive = getSetting('premiumSystemEnabled') === '1';
        const broadcastMsg = getSetting('broadcast_msg') || '';
        const telegramBotToken = getSetting('telegramBotToken') || '';
        const telegramChatId = getSetting('telegramChatId') || '';
        const extVersion = getSetting('ext_version') || '1.3.0';
        const extChangelog = getSetting('ext_changelog') || '';
        const extDownloadUrl = getSetting('ext_download_url') || '';
        res.json({ success: true, settings: { premiumSystemEnabled: isPremiumActive, broadcastMsg, telegramBotToken, telegramChatId, extVersion, extChangelog, extDownloadUrl } });
    } catch (e) {
        res.status(500).json({ success: false, message: 'Settings fetch error' });
    }
});

app.post('/settings', authenticateToken, requireAdmin, (req, res) => {
    const { settings: newSettings } = req.body;
    if (newSettings.premiumSystemEnabled !== undefined) setSetting('premiumSystemEnabled', newSettings.premiumSystemEnabled ? '1' : '0');
    if (newSettings.broadcastMsg !== undefined) setSetting('broadcast_msg', newSettings.broadcastMsg);
    if (newSettings.telegramBotToken !== undefined) setSetting('telegramBotToken', newSettings.telegramBotToken);
    if (newSettings.telegramChatId !== undefined) setSetting('telegramChatId', newSettings.telegramChatId);
    if (newSettings.extVersion !== undefined) setSetting('ext_version', newSettings.extVersion);
    if (newSettings.extChangelog !== undefined) setSetting('ext_changelog', newSettings.extChangelog);
    if (newSettings.extDownloadUrl !== undefined) setSetting('ext_download_url', newSettings.extDownloadUrl);
    
    res.json({ success: true, message: 'Settings saved' });
});

// --- OTA: Admin Force Push Update to all connected clients ---
app.post('/admin/push-update', authenticateToken, requireAdmin, (req, res) => {
    const version = getSetting('ext_version') || '1.3.0';
    const changelog = getSetting('ext_changelog') || '';
    const downloadUrl = getSetting('ext_download_url') || '';
    let sent = 0;
    wsClients.forEach((ws, username) => {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ 
                action: 'UPDATE_AVAILABLE', 
                version, 
                changelog, 
                downloadUrl 
            }));
            sent++;
        }
    });
    sendTelegramAlert(`🔄 <b>OTA Update Pushed!</b>\nVersion: <b>${version}</b>\nClients notified: ${sent}`);
    res.json({ success: true, message: `Update v${version} pushed to ${sent} connected client(s)` });
});

// 3. User Management (Admin)
app.get('/users', authenticateToken, requireAdmin, (req, res) => {
    try {
        const users = db.prepare('SELECT username, role, isPremium, deviceId, premiumExpiry FROM users').all();
        const formatted = users.map(u => ({
            ...u,
            isPremium: Boolean(u.isPremium),
            premiumExpiry: u.premiumExpiry || 0,
            deviceId: u.deviceId,
            isOnline: wsClients.has(u.username)
        }));
        res.json({ success: true, users: formatted });
    } catch (e) {
        console.error("Users Fetch Error:", e);
        res.status(500).json({ success: false, message: 'Database error: possibly missing columns.' });
    }
});

app.post('/users', authenticateToken, requireAdmin, (req, res) => {
    const { username, password, targetRole, isPremium, premiumExpiryDays } = req.body;
    if (!username) return res.status(400).json({ success: false, message: 'Username required' });
    
    const existing = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    const safeRole = targetRole || 'user';
    const safePrem = isPremium ? 1 : 0;
    
    // Process Expiry Days
    let targetExpiry = 0;
    if (safePrem && premiumExpiryDays) {
        targetExpiry = Date.now() + (parseInt(premiumExpiryDays) * 24 * 60 * 60 * 1000);
    }

    if (existing) {
        if (password && password !== 'KEEP_SAME') {
            const hashed = bcrypt.hashSync(password, 10);
            db.prepare('UPDATE users SET password = ?, role = ?, isPremium = ?, premiumExpiry = ? WHERE username = ?')
              .run(hashed, safeRole, safePrem, targetExpiry, username);
        } else {
            db.prepare('UPDATE users SET role = ?, isPremium = ?, premiumExpiry = ? WHERE username = ?')
              .run(safeRole, safePrem, targetExpiry, username);
        }
    } else {
        const hashedP = bcrypt.hashSync(password || '123', 10);
        db.prepare('INSERT INTO users (username, password, role, isPremium, deviceId, forceLogout, premiumExpiry) VALUES (?, ?, ?, ?, null, 0, ?)')
          .run(username, hashedP, safeRole, safePrem, targetExpiry);
    }

    res.json({ success: true, message: `User ${username} saved` });
});

app.delete('/users/:username', authenticateToken, requireAdmin, (req, res) => {
    const username = req.params.username;
    if (username === 'admin') return res.status(400).json({ success: false, message: 'Cannot delete default admin' });

    const info = db.prepare('DELETE FROM users WHERE username = ?').run(username);
    if (info.changes > 0) {
        res.json({ success: true, message: `User ${username} deleted` });
    } else {
        res.status(404).json({ success: false, message: 'User not found' });
    }
});

app.post('/users/:username/reset', authenticateToken, requireAdmin, (req, res) => {
    const info = db.prepare('UPDATE users SET deviceId = null, boundIp = null, forceLogout = 1 WHERE username = ?')
                   .run(req.params.username);
    if (info.changes > 0) {
        sendTelegramAlert(`🔄 <b>Device Reset</b>\nAdmin reset binding for @${req.params.username}`);
        res.json({ success: true, message: `Device reset for ${req.params.username}` });
    } else {
        res.status(404).json({ success: false, message: 'User not found' });
    }
});

// Admin remove IP binding endpoint
app.post('/users/:username/remove-ip', authenticateToken, requireAdmin, (req, res) => {
    const info = db.prepare('UPDATE users SET boundIp = null WHERE username = ?').run(req.params.username);
    if (info.changes > 0) {
        sendTelegramAlert(`🔧 <b>IP Binding Removed</b>\\nAdmin cleared IP for @${req.params.username}`);
        res.json({ success: true, message: `IP binding removed for ${req.params.username}` });
    } else {
        res.status(404).json({ success: false, message: 'User not found' });
    }
});

// --- Kill Switch API ---
app.post('/admin/kill/:username', authenticateToken, requireAdmin, (req, res) => {
    const target = req.params.username;
    const ws = wsClients.get(target);
    db.prepare('UPDATE users SET forceLogout = 1 WHERE username = ?').run(target);
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ action: 'REVOKE' }));
        sendTelegramAlert(`🔴 <b>Kill Switch Used</b>\nAdmin revoked access for @${target}`);
        res.json({ success: true, message: `Kill signal sent to ${target}` });
    } else {
        res.json({ success: true, message: `${target} is offline but flagged for logout.` });
    }
});

app.post('/admin/killall', authenticateToken, requireAdmin, (req, res) => {
    wsClients.forEach((ws, username) => {
        // Skip sending REVOKE to admin ws to prevent admin being logged out by their own action
        if (username !== 'admin' && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ action: 'REVOKE' }));
        }
    });
    // Wipe sessions only for non-admin users to prevent admin force logouts
    db.prepare("UPDATE users SET forceLogout = 1 WHERE role != 'admin'").run();
    sendTelegramAlert(`🔥 <b>GLOBAL PANIC BUTTON PRESSED</b>\nAll users revoked and wiped!`);
    res.json({ success: true, message: 'Panic mode activated.' });
});

// 3.5 Logs Endpoint
app.get('/admin/logs', authenticateToken, requireAdmin, (req, res) => {
    try {
        const logs = db.prepare(`
            SELECT l.*, s.group_name, s.account_name 
            FROM logs l 
            LEFT JOIN services s ON l.service_id = s.id 
            ORDER BY l.timestamp DESC LIMIT 100
        `).all();
        res.json({ success: true, logs });
    } catch (e) {
        console.error("Logs Fetch Error:", e);
        res.status(500).json({ success: false, message: 'Database error: logs table may be missing' });
    }
});

// 3.6 Password Change (Self)
app.post('/users/change-password', authenticateToken, (req, res) => {
    const { newPassword } = req.body;
    if (!newPassword || newPassword.length < 4) {
        return res.status(400).json({ success: false, message: 'Password too weak' });
    }
    const hashed = bcrypt.hashSync(newPassword, 10);
    db.prepare('UPDATE users SET password = ? WHERE username = ?').run(hashed, req.user.username);
    res.json({ success: true, message: 'Password updated' });
});

// 4. Services / Cookies
app.get('/services', (req, res) => {
    // Get unique groups
    const groups = db.prepare(`
        SELECT group_name, MAX(isPremium) as isPremium 
        FROM services 
        GROUP BY group_name
    `).all();
    
    const formatted = groups.map(g => ({
        name: g.group_name,
        isPremium: Boolean(g.isPremium)
    }));
    res.json({ success: true, services: formatted });
});

// Get accounts for a specific group
app.get('/services/group/:name', (req, res) => {
    const groupName = req.params.name;
    const accounts = db.prepare('SELECT id, account_name, isPremium FROM services WHERE group_name = ?').all(groupName);
    const formatted = accounts.map(a => ({
        id: a.id,
        name: a.account_name,
        isPremium: Boolean(a.isPremium)
    }));
    res.json({ success: true, accounts: formatted });
});

app.get('/cookies/:id', (req, res) => {
    const id = req.params.id;
    const entry = db.prepare('SELECT cookies, isPremium FROM services WHERE id = ?').get(id);

    if (!entry) return res.status(404).json({ success: false, message: 'Account not found' });

    // Audit Log Access
    db.prepare('INSERT INTO logs (username, service_id, action, timestamp) VALUES (?, ?, ?, ?)')
      .run(req.user ? req.user.username : 'anonymous', id, 'Applied Content', Date.now());

    res.json({
        success: true,
        isPremium: Boolean(entry.isPremium),
        cookies: decrypt(entry.cookies)
    });
});

app.post('/cookies/:service', authenticateToken, requireAdmin, (req, res) => {
    const groupName = req.params.service.toLowerCase();
    const { cookies, isPremium, accountName } = req.body;
    
    const accName = accountName || 'Default Account';
    
    if (!cookies) return res.status(400).json({ success: false, message: 'Empty cookies' });
    
    let cookiesStr = typeof cookies === 'string' ? cookies.trim() : JSON.stringify(cookies);
    
    // --- ROBUST SERVER-SIDE COOKIE PARSING ---
    // This handles any input format: JSON, Netscape, or Raw String
    function cleanDomain(d) {
        let cd = d.trim().toLowerCase();
        if (cd.startsWith('.')) cd = cd.substring(1);
        return cd;
    }
    
    function parseToStandardJson(text, service) {
        if (!text) return [];
        let rawText = text.trim();
        if (rawText.startsWith('"') && rawText.endsWith('"')) {
            rawText = rawText.substring(1, rawText.length - 1).replace(/\\"/g, '"').replace(/\\\\ /g, '\\');
        }
        
        let cookiesArray = [];
        const domainMap = {
            'netflix': '.netflix.com',
            'hotstar': '.hotstar.com',
            'spotify': '.spotify.com',
            'youtube': '.youtube.com',
            'primevideo': '.primevideo.com',
            'amazon': '.amazon.in',
            'chatgpt': '.chatgpt.com',
            'openai': '.openai.com',
            'disney': '.disneyplus.com',
            'zee5': '.zee5.com',
            'sonyliv': '.sonyliv.com'
        };
        const defaultDomain = domainMap[service.toLowerCase()] || ('.' + service.toLowerCase() + '.com');
        
        // 1. JSON Array / Object Check
        if (rawText.startsWith('[') || rawText.startsWith('{')) {
            try {
                const jsonParsed = JSON.parse(rawText);
                const items = Array.isArray(jsonParsed) ? jsonParsed : [jsonParsed];
                items.forEach(c => {
                    const name = c.name || c.key || '';
                    const value = c.value || '';
                    const domain = c.domain || defaultDomain;
                    const path = c.path || '/';
                    if (name) {
                        cookiesArray.push({
                            name,
                            value,
                            domain: domain.startsWith('.') ? domain : '.' + domain,
                            path,
                            secure: c.secure !== false,
                            httpOnly: c.httpOnly || false
                        });
                    }
                });
                if (cookiesArray.length > 0) return cookiesArray;
            } catch (e) {}
        }
        
        // 2. Netscape Tab Check
        const lines = rawText.split(/\r?\n/);
        let isNetscape = false;
        const netscapeRegex = /^\s*(\S+)\s+(TRUE|FALSE)\s+(\S+)\s+(TRUE|FALSE)\s+(\d+)\s+(\S+)\s*(.*)$/i;
        lines.forEach(line => {
            const trimLine = line.trim();
            if (trimLine && !trimLine.startsWith('#') && (trimLine.split('\t').length >= 6 || netscapeRegex.test(trimLine))) {
                isNetscape = true;
            }
        });
        
        if (isNetscape) {
            lines.forEach(line => {
                const trimLine = line.trim();
                if (!trimLine || trimLine.startsWith('#')) return;
                
                if (trimLine.includes('\t') && trimLine.split('\t').length >= 6) {
                    const parts = trimLine.split('\t');
                    const domain = parts[0];
                    const path = parts[2];
                    const name = parts[5];
                    const value = parts[6] || '';
                    if (name) {
                        cookiesArray.push({
                            name,
                            value,
                            domain: domain.startsWith('.') ? domain : '.' + domain,
                            path,
                            secure: true,
                            httpOnly: false
                        });
                    }
                } else {
                    const match = trimLine.match(netscapeRegex);
                    if (match) {
                        const domain = match[1];
                        const path = match[3];
                        const name = match[6];
                        const value = match[7] ? match[7].trim() : '';
                        if (name) {
                            cookiesArray.push({
                                name,
                                value,
                                domain: domain.startsWith('.') ? domain : '.' + domain,
                                path,
                                secure: true,
                                httpOnly: false
                            });
                        }
                    }
                }
            });
            if (cookiesArray.length > 0) return cookiesArray;
        }
        
        // 3. Raw Cookie string Name=Value; Name2=Value2
        const matches = [...rawText.matchAll(/([^=;\s]+)\s*=\s*([^;]*)/g)];
        matches.forEach(m => {
            const name = m[1].trim();
            const value = m[2].trim();
            if (name && !['path', 'domain', 'expires', 'secure', 'httponly', 'samesite'].includes(name.toLowerCase())) {
                cookiesArray.push({
                    name,
                    value,
                    domain: defaultDomain,
                    path: '/',
                    secure: true,
                    httpOnly: false
                });
            }
        });
        
        return cookiesArray;
    }
    
    const parsedCookies = parseToStandardJson(cookiesStr, groupName);
    
    if (!parsedCookies || parsedCookies.length === 0) {
        return res.status(400).json({ success: false, message: 'Invalid cookie format. Provide JSON, Netscape, or key=value string.' });
    }
    
    const finalSerializedCookies = JSON.stringify(parsedCookies);
    const encryptedCookies = encrypt(finalSerializedCookies);
    
    // Check if this specific account exists in this group
    const existing = db.prepare('SELECT id FROM services WHERE group_name = ? AND account_name = ?').get(groupName, accName);
    
    if (existing) {
        db.prepare('UPDATE services SET cookies = ?, isPremium = ? WHERE id = ?')
          .run(encryptedCookies, isPremium ? 1 : 0, existing.id);
    } else {
        db.prepare('INSERT INTO services (group_name, account_name, cookies, isPremium) VALUES (?, ?, ?, ?)')
          .run(groupName, accName, encryptedCookies, isPremium ? 1 : 0);
    }
      
    res.json({ success: true, message: `Cookies saved for ${groupName} (${accName})` });
});

app.delete('/cookies/id/:id', authenticateToken, requireAdmin, (req, res) => {
    const id = req.params.id;
    const info = db.prepare('DELETE FROM services WHERE id = ?').run(id);
    
    if (info.changes > 0) {
        res.json({ success: true, message: 'Deleted account entry' });
    } else {
        res.status(404).json({ success: false, message: 'Account not found' });
    }
});

app.delete('/cookies/bulk/:service', authenticateToken, requireAdmin, (req, res) => {
    const groupName = req.params.service.toLowerCase();
    const info = db.prepare('DELETE FROM services WHERE group_name = ?').run(groupName);
    
    if (info.changes > 0) {
        res.json({ success: true, message: `Deleted all ${info.changes} accounts in ${groupName}` });
    } else {
        res.status(404).json({ success: false, message: `No accounts found for service ${groupName}` });
    }
});

server.listen(PORT, '0.0.0.0', async () => {
    console.log(`✅ Encrypted Session Manager running on port ${PORT}`);
    console.log(`🔒 Security: SQLite, BCrypt, JWT, WebSockets, AES-256-GCM Encryption Active`);
    console.log(`🌐 Panel URL: https://api.lusufer.eu.cc`);
    
    sendTelegramAlert(`🚀 <b>Server Started!</b>\n\n🌐 <b>Web Panel:</b> https://api.lusufer.eu.cc\n🏠 <b>Local:</b> http://localhost:${PORT}\n\n🔒 <i>AES-256-GCM | JWT | WebSockets Active</i>`);
});
