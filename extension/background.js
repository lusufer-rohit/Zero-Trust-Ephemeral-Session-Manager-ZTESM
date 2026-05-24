// Background Service Worker for Cookies Extension
// OTA Update System: version 1.3.0

const CURRENT_VERSION = chrome.runtime.getManifest().version;
let socket = null;
let keepAliveInterval = null;

// --- WebSocket Connection ---
async function connectWebSocket() {
    const data = await chrome.storage.local.get(['cookies_token', 'api_base']);
    if (!data.cookies_token || !data.api_base) return;

    if (socket) socket.close();

    const wsUrl = data.api_base.replace(/^http/, 'ws') + '?token=' + data.cookies_token;
    socket = new WebSocket(wsUrl);

    socket.onopen = () => {
        console.log("WebSocket connected for Kill Switch & OTA Updates");
        if (keepAliveInterval) clearInterval(keepAliveInterval);
        keepAliveInterval = setInterval(() => {
            if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "ping" }));
        }, 20000);
    };

    socket.onmessage = async (event) => {
        try {
            const msg = JSON.parse(event.data);

            if (msg.action === 'REVOKE') {
                console.log("🔴 KILL SWITCH ACTIVATED 🔴 Wiping all cookies!");
                await wipeAllCookies();
                chrome.storage.local.remove('cookies_token');
                chrome.runtime.sendMessage({ action: 'FORCE_LOGOUT' });
            }

            // OTA: Server pushed update available
            if (msg.action === 'UPDATE_AVAILABLE') {
                console.log(`🔄 OTA Update Available: v${msg.version}`);
                await chrome.storage.local.set({
                    pendingUpdate: {
                        version: msg.version,
                        changelog: msg.changelog || '',
                        downloadUrl: msg.downloadUrl || '',
                        detectedAt: Date.now()
                    }
                });
                // Set red badge on extension icon
                chrome.action.setBadgeText({ text: 'NEW' });
                chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
                // Notify popup if it's open
                try {
                    chrome.runtime.sendMessage({ action: 'UPDATE_AVAILABLE', version: msg.version, changelog: msg.changelog, downloadUrl: msg.downloadUrl });
                } catch (e) { }
            }
        } catch (e) { }
    };

    socket.onclose = () => {
        if (keepAliveInterval) clearInterval(keepAliveInterval);
        setTimeout(connectWebSocket, 5000);
    };
}

// --- Alarms ---
chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name.startsWith("destroy_")) {
        const domain = alarm.name.replace("destroy_", "");
        console.log(`⏳ JIT Auto-Destruct triggered for ${domain}`);
        await wipeAllCookiesForDomain(domain);
    }

    if (alarm.name === 'CHECK_UPDATE') {
        await checkForUpdates();
    }
});

// --- OTA Update Check ---
async function checkForUpdates() {
    try {
        const data = await chrome.storage.local.get(['api_base']);
        if (!data.api_base) return;

        const res = await fetch(data.api_base + '/version');
        if (!res.ok) return;
        const info = await res.json();
        if (!info.success) return;

        const serverVersion = info.version;
        if (isNewerVersion(serverVersion, CURRENT_VERSION)) {
            console.log(`🔄 OTA: New version available: v${serverVersion} (current: v${CURRENT_VERSION})`);
            await chrome.storage.local.set({
                pendingUpdate: {
                    version: serverVersion,
                    changelog: info.changelog || '',
                    downloadUrl: info.downloadUrl || '',
                    detectedAt: Date.now()
                }
            });
            chrome.action.setBadgeText({ text: 'NEW' });
            chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
            // Notify popup if it's open
            try {
                chrome.runtime.sendMessage({ action: 'UPDATE_AVAILABLE', version: serverVersion, changelog: info.changelog, downloadUrl: info.downloadUrl });
            } catch (e) { }
        } else {
            console.log(`✅ OTA: Extension is up to date (v${CURRENT_VERSION})`);
        }
    } catch (e) {
        console.warn('OTA check failed:', e);
    }
}

// Compare semver strings: returns true if a > b
function isNewerVersion(a, b) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) > (pb[i] || 0)) return true;
        if ((pa[i] || 0) < (pb[i] || 0)) return false;
    }
    return false;
}

// --- Cookie Utilities ---
async function wipeAllCookies() {
    const cookies = await chrome.cookies.getAll({});
    for (let c of cookies) {
        const url = "http" + (c.secure ? "s" : "") + "://" + c.domain + c.path;
        await chrome.cookies.remove({ url: url, name: c.name });
    }
}

async function wipeAllCookiesForDomain(domain) {
    const cookies = await chrome.cookies.getAll({ domain: domain });
    for (let c of cookies) {
        const url = "http" + (c.secure ? "s" : "") + "://" + c.domain + c.path;
        await chrome.cookies.remove({ url: url, name: c.name });
    }
}

// --- Storage Listener ---
chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && changes.cookies_token) {
        if (changes.cookies_token.newValue) {
            connectWebSocket();
            // Create recurring update check alarm (every 30 minutes)
            chrome.alarms.create('CHECK_UPDATE', { delayInMinutes: 1, periodInMinutes: 30 });
        } else {
            if (socket) socket.close();
            chrome.alarms.clear('CHECK_UPDATE');
        }
    }
});

// --- Message Listener ---
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'START_JIT_TIMER') {
        chrome.alarms.create("destroy_" + request.domain, { delayInMinutes: 30 });
        sendResponse({ success: true });
    }
    if (request.action === 'DISMISS_UPDATE') {
        chrome.action.setBadgeText({ text: '' });
        sendResponse({ success: true });
    }
    if (request.action === 'CHECK_UPDATE_NOW') {
        checkForUpdates().then(() => sendResponse({ success: true }));
        return true; // keep async channel open
    }
    if (request.action === 'GET_CURRENT_VERSION') {
        sendResponse({ version: CURRENT_VERSION });
    }
});

// --- Init ---
connectWebSocket();
// Set up update alarm on startup if we have a token
chrome.storage.local.get(['cookies_token'], (data) => {
    if (data.cookies_token) {
        chrome.alarms.create('CHECK_UPDATE', { delayInMinutes: 2, periodInMinutes: 30 });
    }
});
