// --- Configuration ---
const API_BASE = 'https://api.lusufer.eu.cc'; // Make sure this matches your local server and ports
const CURRENT_VERSION = chrome.runtime?.getManifest?.()?.version || '1.6.0'; // Must match manifest.json version

// --- State ---
let currentUser = null;
let currentSettings = { premiumSystemEnabled: true };
let allServices = [];
let currentGroup = null; // null for main list, string name for drilled-in view
let currentCategory = 'free'; // 'free' | 'premium'

// --- API Helper Function ---
async function apiFetch(endpoint, options = {}) {
    options.headers = options.headers || {};
    if (!options.headers['Content-Type'] && options.method && options.method !== 'GET') {
        options.headers['Content-Type'] = 'application/json';
    }
    if (currentUser && currentUser.token) {
        options.headers['Authorization'] = 'Bearer ' + currentUser.token;
    }
    return fetch(API_BASE + endpoint, options);
}

// --- Initialize ---
function getDeviceId() {
    let id = localStorage.getItem('cookies-device-id');
    if (!id) {
        id = 'dev-' + Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
        localStorage.setItem('cookies-device-id', id);
    }
    return id;
}

document.addEventListener('DOMContentLoaded', () => {
    const savedUser = localStorage.getItem('cookies-user');
    if (savedUser) {
        currentUser = JSON.parse(savedUser);
        initApp();
    }
});

async function initApp() {
    document.getElementById('login-section').classList.add('hidden');
    document.getElementById('user-info').classList.remove('hidden');

    document.getElementById('role-badge').innerText = currentUser.role;
    document.getElementById('dropdown-username').innerText = currentUser.username;

    // Dynamically display the correct extension version in the user profile dropdown
    const versionEl = document.getElementById('dropdown-version');
    if (versionEl) {
        versionEl.innerText = 'v' + CURRENT_VERSION;
    }

    // Feature 1: Premium Expiry Display
    const tierBadge = document.getElementById('dropdown-tier');
    const expiryText = document.getElementById('dropdown-expiry');
    tierBadge.innerText = currentUser.isPremium ? 'Premium' : 'Free';

    if (currentUser.isPremium) {
        tierBadge.style.background = 'var(--gradient-secondary)';
        tierBadge.style.color = '#ffffff';
        tierBadge.style.boxShadow = '0 2px 6px rgba(236, 72, 153, 0.2)';
        if (currentUser.premiumExpiry > 0) {
            const daysLeft = Math.ceil((currentUser.premiumExpiry - Date.now()) / (1000 * 60 * 60 * 24));
            expiryText.innerText = daysLeft > 0 ? `Expires in ${daysLeft} days` : 'Expires today';
            expiryText.classList.remove('hidden');
        } else {
            expiryText.classList.add('hidden');
        }
    } else {
        tierBadge.style.background = 'rgba(139, 92, 246, 0.08)';
        tierBadge.style.color = 'var(--neon-purple)';
        tierBadge.style.boxShadow = 'none';
        expiryText.classList.add('hidden');
    }

    if (currentUser.role === 'admin') {
        document.querySelectorAll('.admin-only').forEach(el => el.classList.remove('hidden'));
    }

    // Ensure chrome.storage.local has the token and api_base so background worker can connect WebSocket & check updates
    if (currentUser && currentUser.token && typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ cookies_token: currentUser.token, api_base: API_BASE });
    }

    // Load Settings First
    await fetchSettings();
    showView('main');

    // Check for pending updates (set by background alarm or WS push)
    checkForUpdatesOnOpen();

    // Start session watcher - checks every 15s if session is still valid
    startSessionHeartbeat();
}

// --- Session Heartbeat ---
let sessionHeartbeatTimer = null;
function startSessionHeartbeat() {
    if (sessionHeartbeatTimer) clearInterval(sessionHeartbeatTimer);
    sessionHeartbeatTimer = setInterval(async () => {
        if (!currentUser) { clearInterval(sessionHeartbeatTimer); return; }

        // Skip session heartbeat checks for admin to ensure admin never logs out automatically (case-insensitive)
        const isUserAdmin = (currentUser.username && currentUser.username.toLowerCase() === 'admin') ||
            (currentUser.role && currentUser.role.toLowerCase() === 'admin');
        if (isUserAdmin) return;

        try {
            const res = await apiFetch('/validate-session', {
                method: 'POST',
                body: JSON.stringify({ username: currentUser.username, deviceId: getDeviceId() })
            });

            // Only force logout on explicit authentication failures (401/403) from our server
            if (res.status === 401 || res.status === 403) {
                try {
                    const data = await res.json();
                    if (data && data.success === false) {
                        forceLogout('Your session was reset or expired.');
                        return;
                    }
                } catch (jsonErr) {
                    // Response was not JSON (e.g. transient Cloudflare block/challenge page), bypass logout
                    console.warn("Transient security/gateway block encountered. Bypassing logout.", jsonErr);
                }
                return;
            }

            if (res.ok) {
                const data = await res.json();
                if (data && data.valid === false) {
                    if (data.reason === 'device_mismatch') {
                        forceLogout('Account is bound to another device!');
                    } else {
                        forceLogout('Your session was reset by admin.');
                    }
                }
            }
        } catch (e) {
            console.warn("Heartbeat network error: server might be temporarily down.", e);
        }
    }, 15000); // Check every 15 seconds
}

function forceLogout(reason) {
    clearInterval(sessionHeartbeatTimer);
    localStorage.removeItem('cookies-user');
    chrome.storage.local.remove('cookies_token');
    currentUser = null;
    document.getElementById('user-info').classList.add('hidden');
    document.getElementById('dropdown-menu').classList.add('hidden');
    document.querySelectorAll('.view-panel:not(#login-section)').forEach(v => v.classList.add('hidden'));
    document.getElementById('login-section').classList.remove('hidden');
    document.getElementById('system-alert').classList.add('hidden');
    setStatus(reason || 'Logged out', 'error');
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
        if (msg.action === 'FORCE_LOGOUT') {
            forceLogout('🔴 Access Revoked by Admin!');
        }
    });
}

// --- Status Helper ---
function setStatus(msg, type = 'info') {
    const statusText = document.getElementById('status');
    statusText.innerText = msg;
    statusText.style.color = type === 'error' ? 'var(--error-color)' : (type === 'success' ? 'var(--success-color)' : 'var(--neon-cyan)');
    setTimeout(() => {
        statusText.innerText = 'Ready to serve cookies! 🍪';
        statusText.style.color = '#64748b';
    }, 3000);
}

// --- Set View ---
function showView(viewName) {
    // Clear logs polling interval if we navigate away
    if (logsPollInterval) {
        clearInterval(logsPollInterval);
        logsPollInterval = null;
    }

    document.querySelectorAll('.view-panel').forEach(v => v.classList.add('hidden'));
    if (viewName === 'main') {
        document.getElementById('main-view').classList.remove('hidden');
        currentGroup = null;
        document.getElementById('service-back-container').classList.add('hidden');
        loadServices();
    } else if (viewName === 'settings') {
        document.getElementById('settings-view').classList.remove('hidden');
        document.getElementById('setting-premium-toggle').checked = currentSettings.premiumSystemEnabled;
        // Populate OTA settings fields if admin
        if (currentUser && currentUser.role === 'admin') {
            const extVersionEl = document.getElementById('setting-ext-version');
            const extChangelogEl = document.getElementById('setting-ext-changelog');
            const extDownloadUrlEl = document.getElementById('setting-ext-download-url');
            if (extVersionEl && currentSettings.extVersion) extVersionEl.value = currentSettings.extVersion;
            if (extChangelogEl && currentSettings.extChangelog) extChangelogEl.value = currentSettings.extChangelog;
            if (extDownloadUrlEl && currentSettings.extDownloadUrl) extDownloadUrlEl.value = currentSettings.extDownloadUrl;
        }
        // Check auto-update folder access status (works for all users)
        checkAutoUpdateStatus();

    } else if (viewName === 'users') {
        document.getElementById('users-view').classList.remove('hidden');
        loadUsersTable();
    } else if (viewName === 'logs') {
        const logsView = document.getElementById('logs-view');
        if (logsView) {
            logsView.classList.remove('hidden');
            loadLogsTable();
            // Start live update polling every 3 seconds silently
            logsPollInterval = setInterval(() => {
                loadLogsTable(true);
            }, 3000);
        }
    } else if (viewName === 'security') {
        const secView = document.getElementById('security-view');
        if (secView) secView.classList.remove('hidden');
    } else if (viewName === 'success') {
        document.getElementById('success-view').classList.remove('hidden');
    }
    // Hide dropdown
    document.getElementById('dropdown-menu').classList.add('hidden');
}

// --- Menu Interaction ---
document.getElementById('user-dropdown-btn')?.addEventListener('click', () => {
    document.getElementById('dropdown-menu').classList.toggle('hidden');
});
document.getElementById('nav-home')?.addEventListener('click', () => showView('main'));
document.getElementById('nav-users')?.addEventListener('click', () => showView('users'));
document.getElementById('nav-logs')?.addEventListener('click', () => showView('logs'));
document.getElementById('nav-security')?.addEventListener('click', () => showView('security'));
document.getElementById('nav-settings')?.addEventListener('click', () => showView('settings'));

// --- Success View Actions ---
document.getElementById('success-open-btn')?.addEventListener('click', async (e) => {
    const url = e.target.dataset.url;
    if (url) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab && tab.url) {
            try {
                const activeClean = new URL(tab.url).hostname.toLowerCase().replace('www.', '');
                const targetClean = new URL(url).hostname.toLowerCase().replace('www.', '');
                if (activeClean === targetClean || activeClean.endsWith('.' + targetClean) || targetClean.endsWith('.' + activeClean)) {
                    chrome.tabs.reload(tab.id);
                    window.close();
                    return;
                }
            } catch (err) {}
        }
        chrome.tabs.create({ url: url });
    } else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab) chrome.tabs.reload(tab.id);
    }
});

document.getElementById('success-back-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    showView('main');
});

document.getElementById('logout-btn').addEventListener('click', () => {
    if (logsPollInterval) {
        clearInterval(logsPollInterval);
        logsPollInterval = null;
    }
    localStorage.removeItem('cookies-user');
    chrome.storage.local.remove('cookies_token');
    currentUser = null;
    document.getElementById('user-info').classList.add('hidden');
    document.getElementById('dropdown-menu').classList.add('hidden');
    document.getElementById('login-section').classList.remove('hidden');
    document.querySelectorAll('.view-panel:not(#login-section)').forEach(v => v.classList.add('hidden'));
    document.getElementById('system-alert').classList.add('hidden');
});

// --- Auth UI Toggle Logic (3 States: Login, Signup, Reset Device) ---
let currentAuthState = 'login'; // 'login' | 'signup' | 'reset'
function switchAuthState(state) {
    currentAuthState = state;
    const titleEl = document.getElementById('auth-title');
    const passInput = document.getElementById('password');
    const loginBtn = document.getElementById('login-btn');
    const signupBtn = document.getElementById('signup-btn');
    const resetBtn = document.getElementById('reset-device-btn');
    const toggleText = document.getElementById('auth-toggle-text');
    const resetText = document.getElementById('auth-reset-text');

    // Hide all buttons first
    loginBtn?.classList.add('hidden');
    signupBtn?.classList.add('hidden');
    resetBtn?.classList.add('hidden');

    if (state === 'login') {
        if (titleEl) titleEl.innerText = 'Welcome Back';
        if (passInput) passInput.classList.remove('hidden');
        loginBtn?.classList.remove('hidden');
        if (toggleText) toggleText.innerHTML = `Don't have an account? <a href="#" id="auth-switch-link">Sign up</a>`;
        if (resetText) resetText.classList.remove('hidden');
    } else if (state === 'signup') {
        if (titleEl) titleEl.innerText = 'Create Account';
        if (passInput) passInput.classList.remove('hidden');
        signupBtn?.classList.remove('hidden');
        if (toggleText) toggleText.innerHTML = `Already have an account? <a href="#" id="auth-switch-link">Log in</a>`;
        if (resetText) resetText.classList.add('hidden');
    } else if (state === 'reset') {
        if (titleEl) titleEl.innerText = 'Reset Device';
        if (passInput) passInput.classList.add('hidden'); // Hide password input
        resetBtn?.classList.remove('hidden');
        if (toggleText) toggleText.innerHTML = `Changed your mind? <a href="#" id="auth-switch-link">Back to Log in</a>`;
        if (resetText) resetText.classList.add('hidden');
    }

    // Rebind the dynamic switch link listener
    document.getElementById('auth-switch-link')?.addEventListener('click', (e) => {
        e.preventDefault();
        if (state === 'login') {
            switchAuthState('signup');
        } else {
            switchAuthState('login');
        }
    });
}

// Initial Listeners for switching auth states
document.getElementById('auth-switch-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    if (currentAuthState === 'login') {
        switchAuthState('signup');
    } else {
        switchAuthState('login');
    }
});

document.getElementById('auth-reset-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    switchAuthState('reset');
});

// Reset Device Button click handler
document.getElementById('reset-device-btn')?.addEventListener('click', async () => {
    const u = cleanUsername(document.getElementById('username').value);
    if (!u) return setStatus('Enter username to reset', 'error');

    try {
        const res = await apiFetch('/public/reset-device', {
            method: 'POST',
            body: JSON.stringify({ username: u })
        });
        const data = await res.json();

        if (data.success) {
            setStatus('Device binding reset!', 'success');
            alert('✅ Reset successful! You can now log in with your new device.');
            switchAuthState('login');
        } else {
            setStatus(data.message || 'Reset failed', 'error');
        }
    } catch (e) {
        setStatus('Server unreachable', 'error');
    }
});

// Helper: strip @ prefix if user typed it
function cleanUsername(raw) {
    return raw.replace(/^@+/, '').trim().toLowerCase();
}

// --- Login Logic ---
document.getElementById('login-btn').addEventListener('click', async () => {
    const u = cleanUsername(document.getElementById('username').value);
    const p = document.getElementById('password').value.trim();
    if (!u || !p) return setStatus('Enter user and pass', 'error');

    try {
        const res = await apiFetch('/login', {
            method: 'POST',
            body: JSON.stringify({ username: u, password: p, deviceId: getDeviceId() })
        });
        const data = await res.json();

        if (data.success) {
            currentUser = {
                username: u,
                role: data.role,
                isPremium: data.isPremium || false,
                premiumExpiry: data.premiumExpiry || 0,
                token: data.token
            };
            localStorage.setItem('cookies-user', JSON.stringify(currentUser));
            chrome.storage.local.set({ cookies_token: data.token, api_base: API_BASE });
            setStatus(`Welcome @${u}!`, 'success');
            initApp();
        } else {
            setStatus(data.message || 'Invalid Credentials', 'error');
        }
    } catch (e) {
        setStatus('Server unreachable', 'error');
    }
});

// --- Signup Logic ---
document.getElementById('signup-btn')?.addEventListener('click', async () => {
    const u = cleanUsername(document.getElementById('username').value);
    const p = document.getElementById('password').value.trim();
    if (!u || !p) return setStatus('Enter user and pass', 'error');
    if (u.length < 3) return setStatus('Username must be at least 3 chars', 'error');
    if (!/^[a-z0-9_]+$/.test(u)) return setStatus('Only letters, numbers and _ allowed', 'error');

    try {
        const res = await apiFetch('/signup', {
            method: 'POST',
            body: JSON.stringify({ username: u, password: p, deviceId: getDeviceId() })
        });
        const data = await res.json();

        if (data.success) {
            setStatus('Account created! Logging in...', 'success');
            setTimeout(() => { document.getElementById('login-btn').click(); }, 1500);
        } else {
            setStatus(data.message || 'Signup failed', 'error');
        }
    } catch (e) {
        setStatus('Server unreachable', 'error');
    }
});

// --- API: Settings ---
async function fetchSettings() {
    try {
        const res = await apiFetch('/settings');
        if (!res.ok) throw new Error('Settings fetch failed');
        const data = await res.json();
        if (data.success && data.settings) {
            currentSettings = data.settings;
            console.log("Settings loaded:", currentSettings);
        }
    } catch (e) {
        console.error("Error fetching settings", e);
        return;
    }

    const alertDiv = document.getElementById('system-alert');
    if (!alertDiv) return;

    if (currentSettings.broadcastMsg && currentSettings.broadcastMsg.trim() !== '') {
        alertDiv.innerHTML = `<i class="fas fa-bullhorn"></i> ${currentSettings.broadcastMsg}`;
        alertDiv.classList.remove('hidden');
        alertDiv.style.background = 'rgba(139, 92, 246, 0.08)'; // beautiful neon purple
        alertDiv.style.color = 'var(--neon-purple)';
        alertDiv.style.borderColor = 'rgba(139, 92, 246, 0.2)';
        alertDiv.style.display = 'flex'; // Ensure it aligns nicely
    } else if (!currentSettings.premiumSystemEnabled) {
        alertDiv.innerHTML = `<i class="fas fa-info-circle"></i> Premium System is currently OFF. All services unlocked.`;
        alertDiv.classList.remove('hidden');
        alertDiv.style.background = 'rgba(236, 72, 153, 0.08)'; // beautiful neon pink
        alertDiv.style.color = 'var(--neon-pink)';
        alertDiv.style.borderColor = 'rgba(236, 72, 153, 0.2)';
        alertDiv.style.display = 'flex';
    } else {
        alertDiv.classList.add('hidden');
        alertDiv.style.display = 'none';
    }
}

document.getElementById('setting-premium-toggle')?.addEventListener('change', async (e) => {
    const isEnabled = e.target.checked;
    try {
        await apiFetch('/settings', {
            method: 'POST',
            body: JSON.stringify({ settings: { premiumSystemEnabled: isEnabled } })
        });
        currentSettings.premiumSystemEnabled = isEnabled;
        setStatus('Settings updated!', 'success');
        fetchSettings(); // Refresh UI
    } catch (e) {
        setStatus('Failed to update setting', 'error');
        e.target.checked = !isEnabled; // revert
    }
});

document.getElementById('save-broadcast-btn')?.addEventListener('click', async () => {
    const msg = document.getElementById('setting-broadcast-input').value;
    try {
        await apiFetch('/settings', {
            method: 'POST',
            body: JSON.stringify({ settings: { broadcastMsg: msg } })
        });
        setStatus('Broadcast updated!', 'success');
        fetchSettings();
    } catch (e) { setStatus('Failed to update alert', 'error'); }
});

// Fill broadcast message input from templates
document.querySelectorAll('.broadcast-tmpl').forEach(badge => {
    badge.addEventListener('click', () => {
        const input = document.getElementById('setting-broadcast-input');
        if (input) {
            input.value = badge.getAttribute('data-text') || '';
        }
    });
});

// --- OTA: Save OTA Settings ---
document.getElementById('save-ota-settings-btn')?.addEventListener('click', async () => {
    const version = document.getElementById('setting-ext-version')?.value.trim();
    const changelog = document.getElementById('setting-ext-changelog')?.value.trim();
    const downloadUrl = document.getElementById('setting-ext-download-url')?.value.trim();
    if (!version) return showOtaStatus('Enter a version number', 'error');
    try {
        const res = await apiFetch('/settings', {
            method: 'POST',
            body: JSON.stringify({ settings: { extVersion: version, extChangelog: changelog, extDownloadUrl: downloadUrl } })
        });
        const data = await res.json();
        if (data.success) {
            showOtaStatus(`✅ Saved! Version v${version} ready to push.`, 'success');
            currentSettings.extVersion = version;
            currentSettings.extChangelog = changelog;
            currentSettings.extDownloadUrl = downloadUrl;
        } else {
            showOtaStatus('❌ Save failed: ' + (data.message || 'Unknown error'), 'error');
        }
    } catch (e) { showOtaStatus('❌ Server error', 'error'); }
});

// --- OTA: Push Update to All Users via WebSocket ---
document.getElementById('push-update-btn')?.addEventListener('click', async () => {
    const version = document.getElementById('setting-ext-version')?.value.trim() || currentSettings.extVersion;
    if (!version) return showOtaStatus('Save OTA settings first!', 'error');
    try {
        const res = await apiFetch('/admin/push-update', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            showOtaStatus(`🚀 ${data.message}`, 'success');
        } else {
            showOtaStatus('❌ Push failed: ' + (data.message || 'Error'), 'error');
        }
    } catch (e) { showOtaStatus('❌ Network error', 'error'); }
});

function showOtaStatus(msg, type) {
    const el = document.getElementById('ota-status-msg');
    if (!el) return;
    el.textContent = msg;
    el.className = 'ota-status-msg ' + type;
    el.classList.remove('hidden');
    setTimeout(() => el.classList.add('hidden'), 5000);
}

// --- Tabs Logic ---
document.getElementById('tab-free')?.addEventListener('click', (e) => {
    switchTab('free', e.target);
});
document.getElementById('tab-premium')?.addEventListener('click', (e) => {
    switchTab('premium', e.target);
});

function switchTab(tabName, btnElement) {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    btnElement.classList.add('active');
    currentCategory = tabName;
    renderServices();
}

// --- LOAD SERVICES ---
async function loadServices() {
    const listDiv = document.getElementById('dynamic-services-list');
    listDiv.innerHTML = '<p class="loading-text">Loading...</p>';
    currentGroup = null;
    document.getElementById('service-back-container').classList.add('hidden');

    try {
        const res = await apiFetch('/services');
        const data = await res.json();
        if (data.success) {
            allServices = data.services || [];
            renderServices();
        } else {
            listDiv.innerHTML = '<p class="loading-text" style="color:#ef4444">Failed</p>';
        }
    } catch (e) {
        listDiv.innerHTML = '<p class="loading-text" style="color:#ef4444">Server Error</p>';
    }
}

async function loadGroupAccounts(groupName) {
    const listDiv = document.getElementById('dynamic-services-list');
    listDiv.innerHTML = '<p class="loading-text">Loading Accounts...</p>';
    currentGroup = groupName;

    document.getElementById('current-group-title').innerText = groupName.toUpperCase() + " Accounts";
    document.getElementById('service-back-container').classList.remove('hidden');

    try {
        const res = await apiFetch(`/services/group/${groupName}`);
        const data = await res.json();
        if (data.success) {
            renderAccounts(data.accounts || []);
        } else {
            listDiv.innerHTML = '<p class="loading-text" style="color:#ef4444">Failed</p>';
        }
    } catch (e) {
        listDiv.innerHTML = '<p class="loading-text" style="color:#ef4444">Server Error</p>';
    }
}

document.getElementById('service-back-btn')?.addEventListener('click', () => {
    loadServices();
});

function renderServices() {
    const listDiv = document.getElementById('dynamic-services-list');
    listDiv.innerHTML = '';

    // Feature 2: Auto-Fill Detection (Active URL matching)
    chrome.tabs?.query({ active: true, currentWindow: true }, (tabs) => {
        const activeTab = tabs[0];
        let matchedService = '';
        if (activeTab && activeTab.url) {
            try {
                const hostname = new URL(activeTab.url).hostname.toLowerCase();
                matchedService = allServices.find(s => hostname.includes(s.name.toLowerCase()))?.name || '';
            } catch (e) { /* silent on special urls */ }
        }

        let filtered = allServices;
        const upgradeWall = document.getElementById('upgrade-wall');

        if (currentSettings.premiumSystemEnabled) {
            document.querySelector('.tab-container').classList.remove('hidden');
            const isFreeUser = !currentUser.isPremium && currentUser.role !== 'admin';
            if (currentCategory === 'premium' && isFreeUser) {
                listDiv.classList.add('hidden');
                upgradeWall.classList.remove('hidden');
                setupUpgradeButtons();
                return;
            }
            listDiv.classList.remove('hidden');
            upgradeWall.classList.add('hidden');
            filtered = allServices.filter(s => s.isPremium === (currentCategory === 'premium'));
        } else {
            document.querySelector('.tab-container').classList.add('hidden');
            upgradeWall.classList.add('hidden');
            listDiv.classList.remove('hidden');
        }

        if (filtered.length === 0) {
            listDiv.innerHTML = `<p class="loading-text">No ${currentCategory} services found.</p>`;
            return;
        }

        filtered.forEach(service => {
            const isMatched = service.name === matchedService;
            const displayName = service.name.toUpperCase();
            const itemDiv = document.createElement('div');
            itemDiv.className = 'service-item is-group';
            if (isMatched) itemDiv.style.borderColor = '#10b981'; // green border for match

            itemDiv.onclick = () => loadGroupAccounts(service.name);

            const titleContainer = document.createElement('div');
            titleContainer.className = 'service-title-container';
            const span = document.createElement('span');
            span.className = 'service-title';
            span.innerText = displayName;
            titleContainer.appendChild(span);

            if (isMatched) {
                const badge = document.createElement('span');
                badge.className = 'recommended-badge';
                badge.innerText = 'MATCH';
                titleContainer.appendChild(badge);
            }

            if (service.isPremium) {
                const premIcon = document.createElement('i');
                premIcon.className = 'fas fa-crown premium-icon';
                titleContainer.appendChild(premIcon);
            }

            const arrowGroup = document.createElement('div');
            arrowGroup.className = 'btn-group';
            arrowGroup.innerHTML = '<i class="fas fa-chevron-right group-chevron"></i>';

            itemDiv.appendChild(titleContainer);
            itemDiv.appendChild(arrowGroup);

            if (isMatched) listDiv.prepend(itemDiv);
            else listDiv.appendChild(itemDiv);
        });
    });
}

function renderAccounts(accounts) {
    const listDiv = document.getElementById('dynamic-services-list');
    listDiv.innerHTML = '';

    if (accounts.length === 0) {
        listDiv.innerHTML = `<p class="loading-text">No accounts for this service.</p>`;
        return;
    }

    accounts.forEach(acc => {
        const itemDiv = document.createElement('div');
        itemDiv.className = 'service-item';

        const titleContainer = document.createElement('div');
        titleContainer.className = 'service-title-container';

        const statusDot = document.createElement('div');
        statusDot.className = 'status-dot';

        const span = document.createElement('span');
        span.className = 'service-title';
        span.innerText = acc.name; // This is the Account Name

        titleContainer.appendChild(statusDot);
        titleContainer.appendChild(span);

        if (acc.isPremium) {
            const premIcon = document.createElement('i');
            premIcon.className = 'fas fa-crown premium-icon';
            titleContainer.appendChild(premIcon);
        }

        const btnGroup = document.createElement('div');
        btnGroup.className = 'btn-group';

        // Admin Tools
        if (currentUser.role === 'admin') {
            const delBtn = document.createElement('button');
            delBtn.className = 'service-btn delete-service-btn';
            delBtn.innerHTML = '<i class="fas fa-trash"></i>';
            delBtn.onclick = async (e) => {
                e.stopPropagation();
                if (confirm('Delete this account entry?')) {
                    await apiFetch(`/cookies/id/${acc.id}`, { method: 'DELETE' });
                    loadGroupAccounts(currentGroup);
                }
            };

            const updBtn = document.createElement('button');
            updBtn.className = 'service-btn update-btn save-session';
            updBtn.innerText = '↺';
            updBtn.title = 'Refresh cookies from current tab';
            updBtn.onclick = (e) => {
                e.stopPropagation();
                updateOnServer(currentGroup, acc.isPremium, acc.name);
            };

            btnGroup.appendChild(delBtn);
            btnGroup.appendChild(updBtn);
        }

        const getBtn = document.createElement('button');
        getBtn.className = 'service-btn get-btn';
        getBtn.innerText = 'Log in';

        if (currentSettings.premiumSystemEnabled && acc.isPremium && !currentUser.isPremium && currentUser.role !== 'admin') {
            getBtn.style.background = '#94a3b8';
            getBtn.innerText = 'Locked 👑';
            getBtn.onclick = () => setStatus('Premium account required!', 'error');
        } else {
            getBtn.onclick = () => fetchFromServer(acc.id, acc.name);
        }

        btnGroup.appendChild(getBtn);
        itemDiv.appendChild(titleContainer);
        itemDiv.appendChild(btnGroup);
        listDiv.appendChild(itemDiv);
    });
}

// --- COOKIE API CALLS ---
async function fetchFromServer(id, name) {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const activeUrl = tab ? tab.url : '';
        const isValidActiveUrl = activeUrl && (activeUrl.startsWith('http://') || activeUrl.startsWith('https://'));

        const res = await apiFetch(`/cookies/${id}`);
        if (!res.ok) {
            setStatus(`Server error: ${res.status}`, 'error');
            return;
        }
        const data = await res.json();
        if (!data.success) {
            setStatus(data.message || 'Not found on server', 'error');
            return;
        }

        // --- Try to detect structured payload (netflix_nftoken type) ---
        let structured = null;
        if (typeof data.cookies === 'string') {
            try {
                const parsed = JSON.parse(data.cookies);
                if (parsed && parsed.type === 'netflix_nftoken') {
                    structured = parsed;
                }
            } catch (e) { /* not JSON object, fall through */ }
        } else if (data.cookies && typeof data.cookies === 'object' && data.cookies.type === 'netflix_nftoken') {
            structured = data.cookies;
        }

        // --- Handle Netflix nftoken URL login ---
        if (structured && structured.type === 'netflix_nftoken') {
            const loginUrl = structured.pcLoginUrl || structured.phoneLoginUrl || '';

            if (loginUrl && loginUrl.startsWith('https://')) {
                // Open nftoken URL directly — Netflix will set all cookies automatically
                chrome.tabs.create({ url: loginUrl });
                setStatus(`${name}: Opening login URL...`, 'success');

                const displayName = currentGroup ? `${currentGroup.toUpperCase()} (${name})` : name;
                document.getElementById('success-service-name-text').innerText = displayName;
                document.getElementById('success-service-name').innerText = displayName;
                document.getElementById('success-cookie-count').innerText = '✓';
                document.getElementById('success-open-btn').dataset.url = loginUrl;

                const statusEl = document.getElementById('success-session-status');
                const dotEl = document.querySelector('.status-pulse-green');
                if (statusEl) { statusEl.innerText = 'Active'; statusEl.style.color = '#0f172a'; }
                if (dotEl) dotEl.style.display = 'inline-block';

                showView('success');
                return;
            }

            // nftoken URL not available — apply cookie string and open Netflix
            if (structured.cookieString) {
                data.cookies = structured.cookieString;
                // Will fall through to standard cookie apply, then open netflix.com
                structured._openNetflix = true;
            }
        }

        // --- Standard cookie apply flow ---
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
        const serviceKey = (currentGroup || name || '').toLowerCase();
        const guessedDomain = domainMap[serviceKey] || ('.' + serviceKey + '.com');

        let cookies;
        try {
            cookies = typeof data.cookies === 'string'
                ? sanitizeAndParseJSON(data.cookies, guessedDomain)
                : data.cookies;
        } catch (parseErr) {
            console.error('Cookie parse error:', parseErr, 'Raw data:', data.cookies);
            setStatus('Invalid cookies data', 'error');
            return;
        }

        if (!Array.isArray(cookies) || cookies.length === 0) {
            setStatus('No cookies found', 'error');
            return;
        }

        const appliedCount = await applyCookies(cookies, guessedDomain, activeUrl);

        let targetUrl = '';
        if (cookies.length > 0) {
            const domainStr = cookies[0].domain || guessedDomain || '';
            const cleanDomain = domainStr.startsWith('.') ? domainStr.substring(1) : domainStr;
            if (cleanDomain) targetUrl = `https://${cleanDomain}`;
        }

        let shouldReloadActiveTab = false;
        if (isValidActiveUrl && tab) {
            try {
                const activeHostname = new URL(activeUrl).hostname.toLowerCase();
                const targetHostname = targetUrl ? new URL(targetUrl).hostname.toLowerCase() : '';
                
                const activeClean = activeHostname.replace('www.', '');
                const targetClean = targetHostname.replace('www.', '');
                
                if (activeClean === targetClean || activeClean.endsWith('.' + targetClean) || targetClean.endsWith('.' + activeClean)) {
                    shouldReloadActiveTab = true;
                } else {
                    const isCommonNonServiceSite = ['google.com', 'bing.com', 'yahoo.com', 'baidu.com', 'duckduckgo.com', 'facebook.com', 'twitter.com', 'instagram.com', 'github.com'].some(d => activeClean === d || activeClean.endsWith('.' + d));
                    if (!isCommonNonServiceSite) {
                        shouldReloadActiveTab = true;
                        targetUrl = activeUrl;
                    }
                }
            } catch (e) {
                console.error('Error checking active/target hostname match:', e);
            }
        }

        // If nftoken fallback with no URL — open Netflix directly
        if (structured && structured._openNetflix) {
            targetUrl = 'https://www.netflix.com/browse';
            chrome.tabs.create({ url: targetUrl });
        }

        if (targetUrl && !(structured && structured._openNetflix)) {
            try {
                const domain = new URL(targetUrl).hostname;
                chrome.runtime.sendMessage({ action: 'START_JIT_TIMER', domain: domain });
            } catch (e) { /* ignore invalid URL */ }
        }

        const isNetflixFallback = structured && structured._openNetflix;
        setStatus(isNetflixFallback ? `${name}: Opening Netflix...` : `${name} applied (JIT Active)!`, 'success');

        const displayName = currentGroup ? `${currentGroup.toUpperCase()} (${name})` : name;
        document.getElementById('success-service-name-text').innerText = displayName;
        document.getElementById('success-service-name').innerText = displayName;
        document.getElementById('success-cookie-count').innerText = isNetflixFallback ? appliedCount + ' + URL' : appliedCount;
        document.getElementById('success-open-btn').dataset.url = targetUrl;

        const statusEl = document.getElementById('success-session-status');
        const dotEl = document.querySelector('.status-pulse-green');
        // Show Active if cookies applied OR if we opened via URL
        const isActive = appliedCount > 0 || isNetflixFallback;
        if (statusEl) {
            statusEl.innerText = isActive ? 'Active' : 'Invalid';
            statusEl.style.color = isActive ? '#0f172a' : '#ef4444';
        }
        if (dotEl) {
            dotEl.style.display = isActive ? 'inline-block' : 'none';
        }

        if (shouldReloadActiveTab && tab) {
            chrome.tabs.reload(tab.id);
        }

        showView('success');

    } catch (e) {
        console.error('fetchFromServer error:', e);
        setStatus('Connection error: ' + (e.message || 'Unknown'), 'error');
    }
}


async function updateOnServer(group, isPremiumOverride = false, accountName = 'Default Account') {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.url) return setStatus('No active tab', 'error');

        const cookies = await chrome.cookies.getAll({ url: tab.url });
        if (!cookies.length) return setStatus('No cookies to save', 'error');

        const res = await apiFetch(`/cookies/${group}`, {
            method: 'POST',
            body: JSON.stringify({ cookies: cookies, isPremium: isPremiumOverride, accountName: accountName })
        });
        const data = await res.json();
        if (data.success) {
            setStatus('Cookies updated!', 'success');
        } else {
            setStatus('Update failed', 'error');
        }
    } catch (e) { setStatus('Server error', 'error') }
}

// Add Custom Service
document.getElementById('floating-add-btn')?.addEventListener('click', () => {
    document.getElementById('custom-add-container').classList.toggle('hidden');
});

document.getElementById('add-custom-service-btn')?.addEventListener('click', async () => {
    let sName = document.getElementById('custom-service-name').value.trim();
    let accName = document.getElementById('custom-account-name').value.trim() || 'Account 1';
    let isPrem = document.getElementById('add-is-premium').checked;

    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || tab.url.startsWith('chrome://')) return setStatus('Use on real website', 'error');

        if (!sName) {
            const parts = new URL(tab.url).hostname.split('.');
            sName = parts.length > 2 ? parts[parts.length - 2] : parts[0];
        }
        sName = sName.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!sName) return setStatus('Invalid Name', 'error');

        const cookies = await chrome.cookies.getAll({ url: tab.url });
        if (!cookies.length) return setStatus('No cookies', 'error');

        const res = await apiFetch(`/cookies/${sName}`, {
            method: 'POST',
            body: JSON.stringify({ cookies: cookies, isPremium: isPrem, accountName: accName })
        });

        const data = await res.json();
        if (data.success) {
            document.getElementById('custom-add-container').classList.add('hidden');
            document.getElementById('custom-service-name').value = '';
            document.getElementById('custom-account-name').value = '';
            document.getElementById('add-is-premium').checked = false;
            setStatus('Created!', 'success');
            loadServices();
        }
    } catch (e) { setStatus('Error saving', 'error'); }
});


// --- ADMIN: USERS TABLE LOGIC ---
let allUsersCache = [];

async function loadUsersTable() {
    const listDiv = document.getElementById('admin-users-list');
    if (!listDiv) return;
    listDiv.innerHTML = '<p class="loading-text">Loading users...</p>';

    try {
        // Fetch services in parallel to update services counter
        let servicesCount = 0;
        try {
            const sRes = await apiFetch('/services');
            const sData = await sRes.json();
            if (sData.success) {
                servicesCount = sData.services ? sData.services.length : 0;
            }
        } catch (err) {
            console.error("Error fetching services count:", err);
        }
        document.getElementById('admin-services-count').innerText = servicesCount;

        const res = await apiFetch('/users');
        if (!res.ok) throw new Error(`HTTP Error: ${res.status}`);
        const data = await res.json();
        if (data.success) {
            allUsersCache = data.users || [];

            // Update online count
            const onlineCount = allUsersCache.filter(u => u.isOnline).length;
            document.getElementById('admin-online-count').innerText = onlineCount;

            renderUsersTable();
        } else {
            throw new Error(data.message || 'Server error');
        }
    } catch (e) {
        console.error("Users Table Error:", e);
        listDiv.innerHTML = `<p style="color:#ef4444; text-align:center; font-size:0.75rem; padding: 1rem 0;">Error Loading Users: ${e.message}</p>`;
    }
}

function renderUsersTable() {
    const listDiv = document.getElementById('admin-users-list');
    if (!listDiv) return;
    listDiv.innerHTML = '';

    if (allUsersCache.length === 0) {
        listDiv.innerHTML = '<p class="loading-text">No users found.</p>';
        return;
    }

    allUsersCache.forEach(u => {
        const row = document.createElement('div');
        row.className = 'admin-user-row';

        // Left Section: Username + Role Badge
        const infoDiv = document.createElement('div');
        infoDiv.className = 'user-row-info';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'user-row-username';
        nameSpan.innerText = '@' + u.username;
        nameSpan.title = '@' + u.username;

        const roleSpan = document.createElement('span');
        roleSpan.className = 'user-row-role';
        roleSpan.innerText = u.role === 'admin' ? 'Admin' : 'User';
        if (u.role === 'admin') roleSpan.classList.add('role-admin');

        infoDiv.appendChild(nameSpan);
        infoDiv.appendChild(roleSpan);
        row.appendChild(infoDiv);

        // Middle Section: Status Badge
        const statusDiv = document.createElement('div');
        statusDiv.className = 'user-row-status';

        const statusSpan = document.createElement('span');
        if (u.isPremium || u.role === 'admin') {
            statusSpan.className = 'status-badge-premium';
            statusSpan.innerText = 'Premium';
        } else if (u.isOnline) {
            statusSpan.className = 'status-badge-active';
            statusSpan.innerText = 'Active';
        } else {
            statusSpan.className = 'status-badge-offline';
            statusSpan.innerText = 'Offline';
        }
        statusDiv.appendChild(statusSpan);
        row.appendChild(statusDiv);

        // Right Section: Action Buttons
        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'user-row-actions';

        const killBtn = document.createElement('button');
        killBtn.className = 'admin-row-btn btn-kill';
        killBtn.innerHTML = '<i class="fas fa-power-off"></i>';
        killBtn.title = `Kill active sessions for @${u.username}`;
        killBtn.onclick = async () => {
            if (confirm(`Kill session for @${u.username}?`)) {
                try {
                    const res = await apiFetch('/admin/kill/' + u.username, { method: 'POST' });
                    const resData = await res.json();
                    if (resData.success) {
                        setStatus(`Revoked @${u.username}`, 'success');
                    } else {
                        setStatus(resData.message || 'Failed to revoke', 'error');
                    }
                    loadUsersTable();
                } catch (e) {
                    setStatus('Network error', 'error');
                }
            }
        };
        actionsDiv.appendChild(killBtn);

        if (u.username !== 'admin') {
            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'admin-row-btn btn-delete';
            deleteBtn.innerHTML = '<i class="fas fa-trash-alt"></i>';
            deleteBtn.title = `Delete @${u.username}`;
            deleteBtn.onclick = async () => {
                if (confirm(`Delete @${u.username}?`)) {
                    try {
                        const res = await apiFetch('/users/' + u.username, { method: 'DELETE' });
                        const resData = await res.json();
                        if (resData.success) {
                            setStatus(`Deleted @${u.username}`, 'success');
                        } else {
                            setStatus(resData.message || 'Failed to delete', 'error');
                        }
                        loadUsersTable();
                    } catch (e) {
                        setStatus('Network error', 'error');
                    }
                }
            };
            actionsDiv.appendChild(deleteBtn);
        }

        row.appendChild(actionsDiv);
        listDiv.appendChild(row);
    });
}

// Save User Form
document.getElementById('admin-save-user-btn')?.addEventListener('click', async () => {
    const u = cleanUsername(document.getElementById('admin-add-username').value);
    const p = document.getElementById('admin-add-password').value.trim();

    if (!u) return setStatus('Need username', 'error');
    if (!p) return setStatus('Need password', 'error');

    try {
        const res = await apiFetch('/users', {
            method: 'POST',
            body: JSON.stringify({
                username: u,
                password: p,
                targetRole: 'user',
                isPremium: false,
                premiumExpiryDays: 0
            })
        });
        const resData = await res.json();
        if (resData.success) {
            setStatus('User Saved', 'success');
            document.getElementById('admin-add-username').value = '';
            document.getElementById('admin-add-password').value = '';
            loadUsersTable();
        } else {
            setStatus(resData.message || 'Failed to save', 'error');
        }
    } catch (e) {
        setStatus('Error saving user', 'error');
    }
});

// Kill All Sessions
document.getElementById('admin-killall-btn')?.addEventListener('click', async () => {
    if (confirm('🔥 Are you absolutely sure you want to REVOKE all active user sessions? This will force-logout EVERYONE!')) {
        try {
            const res = await apiFetch('/admin/killall', { method: 'POST' });
            const resData = await res.json();
            if (resData.success) {
                setStatus('All sessions revoked!', 'success');
                loadUsersTable();
            } else {
                setStatus(resData.message || 'Failed to revoke all', 'error');
            }
        } catch (e) {
            setStatus('Error revoking sessions', 'error');
        }
    }
});

// --- PREMIUM UPGRADE LOGIC ---
function setupUpgradeButtons() {
    const buyBtns = document.querySelectorAll('.buy-plan-btn');
    buyBtns.forEach(btn => {
        // Remove old listener if any and add new
        btn.onclick = (e) => {
            const plan = e.target.getAttribute('data-plan');
            const username = currentUser ? currentUser.username : 'unknown';
            const whatsappNumber = "+919610890124"; // USER: Change this to your actual number
            const message = `Hello, I want to buy the Premium ${plan} for my account @${username}. Please guide me on how to pay.`;
            const encodedMsg = encodeURIComponent(message);
            const waUrl = `https://wa.me/${whatsappNumber}?text=${encodedMsg}`;
            window.open(waUrl, '_blank');
        };
    });
}

// --- LOGS LOGIC ---
let logsPollInterval = null;

function formatLogDate(timestamp) {
    const d = new Date(timestamp);
    let hours = d.getHours();
    const minutes = String(d.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12; // the hour '0' should be '12'
    const timeStr = `${hours}:${minutes} ${ampm}`;

    const day = d.getDate();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthStr = months[d.getMonth()];

    return `${timeStr}, ${day} ${monthStr}`;
}

async function loadLogsTable(silent = false) {
    const list = document.getElementById('logs-table-list');
    if (!list) return;
    if (!silent) {
        list.innerHTML = '<p class="loading-text">Loading logs...</p>';
    }
    try {
        const res = await apiFetch('/admin/logs');
        if (!res.ok) throw new Error(`HTTP Error: ${res.status}`);
        const data = await res.json();
        if (data.success) {
            renderLogsTable(data.logs);
        } else {
            throw new Error(data.message || 'Server error');
        }
    } catch (e) {
        console.error("Logs Error:", e);
        if (!silent) {
            list.innerHTML = `<p style="color:#ef4444; font-size: 0.7rem; text-align:center;">Error Loading Logs: ${e.message}</p>`;
        }
    }
}

function renderLogsTable(logs) {
    const list = document.getElementById('logs-table-list');
    if (!list) return;
    list.innerHTML = '';
    if (logs.length === 0) {
        list.innerHTML = '<p class="loading-text">No activity yet.</p>';
        return;
    }
    logs.forEach(log => {
        const row = document.createElement('div');

        // Parse threat levels from log action text
        const actionLower = log.action.toLowerCase();
        let level = 'normal';
        let userPrefix = '';

        if (actionLower.includes('mismatch') || actionLower.includes('blocked') || actionLower.includes('fail') || actionLower.includes('invalid') || actionLower.includes('error') || actionLower.includes('unauthorized') || actionLower.includes('bypass')) {
            level = 'warning';
            userPrefix = '<i class="fas fa-exclamation-triangle" style="margin-right:4px; font-size:0.75rem;"></i> ';
        } else if (actionLower.includes('kill') || actionLower.includes('remove') || actionLower.includes('panic') || actionLower.includes('delete') || actionLower.includes('destroy') || actionLower.includes('force logout')) {
            level = 'danger';
        }

        row.className = `log-row log-${level}`;
        const dateStr = formatLogDate(log.timestamp);

        row.innerHTML = `
            <div class="log-top-row">
                <span class="log-user">${userPrefix}@${log.username}</span>
                <span class="log-time">${dateStr}</span>
            </div>
            <span class="log-desc">${log.action}</span>
        `;
        list.appendChild(row);
    });
}

// --- SECURITY: PASSWORD CHANGE ---
document.getElementById('update-password-btn')?.addEventListener('click', async () => {
    const newPass = document.getElementById('new-password-input').value;
    if (!newPass) return setStatus('Enter new password', 'error');
    try {
        const res = await apiFetch('/users/change-password', {
            method: 'POST',
            body: JSON.stringify({ newPassword: newPass })
        });
        const data = await res.json();
        if (data.success) {
            setStatus('Password updated!', 'success');
            document.getElementById('new-password-input').value = '';
            showView('main');
        } else {
            setStatus(data.message, 'error');
        }
    } catch (e) { setStatus('Error updating password', 'error'); }
});


// --- COPY / DELETE / APPLY LOGIC (Same as before) ---
document.getElementById('copy-btn')?.addEventListener('click', async () => {
    // Basic copy to match old logic
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    const cookies = await chrome.cookies.getAll({ url: tab.url });
    const str = JSON.stringify(cookies, null, 2);
    document.getElementById('manual-cookie-text').value = str;
    document.getElementById('manual-io-container').classList.remove('hidden');
    setStatus('Copied to box!', 'success');
});

document.getElementById('paste-btn')?.addEventListener('click', async () => {
    try {
        let text = await navigator.clipboard.readText();
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const activeUrl = tab ? tab.url : '';
        const cookies = sanitizeAndParseJSON(text, '');
        await applyCookies(cookies, '', activeUrl);
        if (tab) chrome.tabs.reload(tab.id);
        setStatus('Cookies Applied!', 'success');
    } catch (e) {
        document.getElementById('manual-io-container').classList.remove('hidden');
        document.getElementById('manual-cookie-text').focus();
        setStatus('Paste manually', 'error');
    }
});

document.getElementById('delete-btn')?.addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    const cookies = await chrome.cookies.getAll({ url: tab.url });
    for (const c of cookies) {
        let domainStr = c.domain;
        if (domainStr.startsWith('.')) domainStr = domainStr.substring(1);
        await chrome.cookies.remove({ url: "http" + (c.secure ? "s" : "") + "://" + domainStr + c.path, name: c.name });
    }
    chrome.tabs.reload();
});

document.getElementById('apply-manual-btn')?.addEventListener('click', async () => {
    const text = document.getElementById('manual-cookie-text').value;
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const activeUrl = tab ? tab.url : '';
        const cookies = sanitizeAndParseJSON(text, '');
        await applyCookies(cookies, '', activeUrl);
        if (tab) chrome.tabs.reload(tab.id);
        setStatus('Manual Apply Success', 'success');
    } catch (e) { setStatus('Invalid JSON', 'error'); }
});

document.getElementById('close-manual-btn')?.addEventListener('click', () => {
    document.getElementById('manual-io-container').classList.add('hidden');
    document.getElementById('manual-cookie-text').value = '';
});

function sanitizeAndParseJSON(input, fallbackDomain = '') {
    let t = input.trim();
    if (t.startsWith('"') && t.endsWith('"')) t = t.substring(1, t.length - 1);
    t = t.replace(/\\"/g, '"').replace(/\\\\ /g, '\\');

    let cookiesArray = [];

    // 1. JSON Array / Object Check
    if (t.startsWith('[') || t.startsWith('{')) {
        try {
            const jsonParsed = JSON.parse(t);
            const items = Array.isArray(jsonParsed) ? jsonParsed : [jsonParsed];
            items.forEach(c => {
                const name = c.name || c.key || '';
                const value = c.value || '';
                const domain = c.domain || fallbackDomain || '';
                const path = c.path || '/';
                if (name) {
                    cookiesArray.push({
                        name,
                        value,
                        domain,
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
    const lines = t.split(/\r?\n/);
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
                        domain: domain,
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
                            domain: domain,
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
    const matches = [...t.matchAll(/([^=;\s]+)\s*=\s*([^;]*)/g)];
    matches.forEach(m => {
        const name = m[1].trim();
        const value = m[2].trim();
        if (name && !['path', 'domain', 'expires', 'secure', 'httponly', 'samesite'].includes(name.toLowerCase())) {
            cookiesArray.push({
                name,
                value,
                domain: fallbackDomain,
                path: '/',
                secure: true,
                httpOnly: false
            });
        }
    });

    return cookiesArray;
}

async function applyCookies(cookies, fallbackDomain = '', activeUrl = '') {
    let successCount = 0;

    let activeHostname = '';
    if (activeUrl && (activeUrl.startsWith('http://') || activeUrl.startsWith('https://'))) {
        try {
            activeHostname = new URL(activeUrl).hostname.toLowerCase();
        } catch (e) {
            console.error('Invalid activeUrl:', activeUrl);
        }
    }

    for (const c of cookies) {
        let rawDomain = c.domain || fallbackDomain || '';
        let domainStr = rawDomain.startsWith('.') ? rawDomain.substring(1) : rawDomain;

        if (!domainStr && !activeHostname) {
            console.warn('Skipping cookie with no domain and no activeUrl:', c.name);
            continue;
        }

        // Decode URL-encoded values (e.g. Netflix cookies have ct%3D...)
        let cookieValue = c.value || '';
        try {
            // Only decode if it looks URL-encoded and not already a plain string
            if (cookieValue.includes('%')) {
                cookieValue = decodeURIComponent(cookieValue);
            }
        } catch (e) { /* keep original if decode fails */ }

        const isSecure = c.secure !== false;
        const basePath = c.path || '/';

        // Build base opts
        const baseOpts = {
            name: c.name,
            value: cookieValue,
            path: basePath,
            secure: isSecure,
            httpOnly: c.httpOnly || false
        };
        if (c.expirationDate && c.expirationDate > Date.now() / 1000) {
            baseOpts.expirationDate = c.expirationDate;
        }

        let setOnIntended = false;

        if (domainStr) {
            const baseUrl = (isSecure ? 'https' : 'http') + '://' + domainStr + basePath;
            const opts = { ...baseOpts, url: baseUrl };

            // Strategy 1: with domain (domain-wide, includes subdomains)
            try {
                const dotDomain = domainStr.startsWith('.') ? domainStr : '.' + domainStr;
                await chrome.cookies.set({ ...opts, domain: dotDomain });
                successCount++;
                setOnIntended = true;
            } catch (e1) {
                // Strategy 2: without domain field (hostOnly)
                try {
                    const opts2 = { ...opts };
                    delete opts2.domain;
                    await chrome.cookies.set(opts2);
                    successCount++;
                    setOnIntended = true;
                } catch (e2) {
                    // Strategy 3: try with www. prefix in URL
                    try {
                        const wwwUrl = (isSecure ? 'https' : 'http') + '://www.' + domainStr + basePath;
                        await chrome.cookies.set({ ...opts, url: wwwUrl });
                        successCount++;
                        setOnIntended = true;
                    } catch (e3) {
                        console.warn(`Cookie set failed for ${c.name} @ ${domainStr}:`, e3.message);
                    }
                }
            }
        }

        // Strategy 4: write to activeHostname if available and different
        if (activeHostname && activeHostname !== domainStr && activeHostname !== 'www.' + domainStr && domainStr !== 'www.' + activeHostname) {
            const baseUrl = (isSecure ? 'https' : 'http') + '://' + activeHostname + basePath;
            const opts = { ...baseOpts, url: baseUrl };

            try {
                const activeDomainStr = activeHostname.startsWith('.') ? activeHostname : '.' + activeHostname;
                await chrome.cookies.set({ ...opts, domain: activeDomainStr });
                if (!setOnIntended) successCount++;
            } catch (ea1) {
                try {
                    const opts2 = { ...opts };
                    delete opts2.domain;
                    await chrome.cookies.set(opts2);
                    if (!setOnIntended) successCount++;
                } catch (ea2) {
                    console.warn(`Cookie set failed for ${c.name} on active URL @ ${activeHostname}:`, ea2.message);
                }
            }
        }
    }

    return successCount;
}


// =============================================================================
// OTA UPDATE SYSTEM — Popup Logic
// =============================================================================

// Called on popup open: reads pending update from chrome.storage (set by background)
async function checkForUpdatesOnOpen() {
    try {
        // First check if we already have a pending update stored
        const data = await chrome.storage.local.get(['pendingUpdate']);
        if (data.pendingUpdate) {
            const { version, changelog, downloadUrl } = data.pendingUpdate;
            if (isNewerVersionPopup(version, CURRENT_VERSION)) {
                showUpdateBanner(version, changelog, downloadUrl);
            }
        }

        // Always trigger an immediate check now in background service worker
        chrome.runtime.sendMessage({ action: 'CHECK_UPDATE_NOW' });
    } catch (e) {
        console.warn('OTA check on open failed:', e);
    }
}

// Compare semver: returns true if serverVer > localVer
function isNewerVersionPopup(serverVer, localVer) {
    const a = (serverVer || '0.0.0').split('.').map(Number);
    const b = (localVer || '0.0.0').split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if ((a[i] || 0) > (b[i] || 0)) return true;
        if ((a[i] || 0) < (b[i] || 0)) return false;
    }
    return false;
}

// Show the animated update banner
function showUpdateBanner(version, changelog, downloadUrl) {
    const banner = document.getElementById('update-banner');
    const bannerVersionEl = document.getElementById('update-banner-version');
    if (!banner) return;
    if (bannerVersionEl) bannerVersionEl.textContent = `v${version} is ready`;
    banner.classList.remove('hidden');

    // Store on banner for modal to access
    banner.dataset.version = version;
    banner.dataset.changelog = changelog || '';
    banner.dataset.downloadUrl = downloadUrl || '';
}

// Open the full changelog modal
async function openUpdateModal(version, changelog, downloadUrl) {
    const modal = document.getElementById('update-modal');
    if (!modal) return;

    // Populate version pills
    const currEl = document.getElementById('modal-current-version');
    const newEl = document.getElementById('modal-new-version');
    if (currEl) currEl.textContent = CURRENT_VERSION;
    if (newEl) newEl.textContent = version;

    // Render changelog
    const changelogEl = document.getElementById('modal-changelog-content');
    if (changelogEl) {
        if (changelog && changelog.trim()) {
            const lines = changelog.split('\n').filter(l => l.trim());
            changelogEl.innerHTML = lines.map(line =>
                `<div class="changelog-item">${line.trim()}</div>`
            ).join('');
        } else {
            changelogEl.innerHTML = '<div class="changelog-item">Bug fixes and performance improvements.</div>';
        }
    }

    // Store download URL for the download button (always use absolute server endpoint)
    const downloadBtn = document.getElementById('download-update-btn');
    if (downloadBtn) {
        let apiBase = API_BASE;
        try {
            const data = await chrome.storage.local.get(['api_base']);
            if (data.api_base) apiBase = data.api_base;
        } catch (e) {}
        downloadBtn.dataset.url = apiBase + '/update/download';
    }

    // Reset install steps visibility
    document.getElementById('install-steps')?.classList.add('hidden');
    const stepsBtn = document.getElementById('show-steps-btn');
    if (stepsBtn) stepsBtn.innerHTML = '<i class="fas fa-question-circle"></i> How to Install?';

    // Reset to default state
    _setModalState('default');

    // Check if auto-update is configured
    const configured = await hasConfiguredAutoUpdate();
    const applyBtn = document.getElementById('apply-update-btn');
    const setupApplyBtn = document.getElementById('setup-and-apply-btn');
    const fallback = document.getElementById('update-actions-fallback');
    const hint = document.getElementById('update-setup-hint');

    // Hide all actions first
    applyBtn?.classList.add('hidden');
    setupApplyBtn?.classList.add('hidden');
    fallback?.classList.add('hidden');
    hint?.classList.add('hidden');

    const isFileSystemAccessSupported = typeof window.showDirectoryPicker === 'function';
    const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

    if (isMobile || !isFileSystemAccessSupported) {
        // Mobile / unsupported browsers: Force manual zip download option
        fallback?.classList.remove('hidden');

        // Append mobile warning to changelog display
        if (changelogEl && !document.getElementById('mobile-ota-warning')) {
            const warningEl = document.createElement('div');
            warningEl.id = 'mobile-ota-warning';
            warningEl.className = 'changelog-item';
            warningEl.style.color = '#f59e0b';
            warningEl.style.marginTop = '8px';
            warningEl.style.fontWeight = '500';
            warningEl.innerHTML = '⚠️ Note: Mobile browsers (Lemur/Kiwi) do not support 1-Click Auto-Update due to Android sandbox limits. Please use the Download ZIP method below.';
            changelogEl.appendChild(warningEl);
        }
    } else {
        if (configured) {
            // Folder configured: show 1-click apply button
            applyBtn?.classList.remove('hidden');
        } else {
            // Folder not configured: show setup-and-apply button
            setupApplyBtn?.classList.remove('hidden');

            // Show fallback zip download option ONLY if download URL is provided by admin
            if (downloadUrl && downloadUrl.trim()) {
                fallback?.classList.remove('hidden');
                hint?.classList.remove('hidden');
            }
        }
    }

    // Store data for apply buttons to use
    if (applyBtn) {
        applyBtn.dataset.version = version;
        applyBtn.dataset.downloadUrl = downloadUrl || '';
    }
    if (setupApplyBtn) {
        setupApplyBtn.dataset.version = version;
        setupApplyBtn.dataset.downloadUrl = downloadUrl || '';
    }

    modal.classList.remove('hidden');
}

// --- Update Banner Buttons ---
document.getElementById('update-banner-btn')?.addEventListener('click', () => {
    const banner = document.getElementById('update-banner');
    if (!banner) return;
    openUpdateModal(
        banner.dataset.version || '',
        banner.dataset.changelog || '',
        banner.dataset.downloadUrl || ''
    );
});

document.getElementById('update-banner-dismiss')?.addEventListener('click', () => {
    document.getElementById('update-banner')?.classList.add('hidden');
    // Clear badge via background
    try { chrome.runtime.sendMessage({ action: 'DISMISS_UPDATE' }); } catch (e) { }
    // Clear stored pending update
    chrome.storage.local.remove('pendingUpdate');
});

// --- Modal Buttons ---
document.getElementById('modal-close-btn')?.addEventListener('click', () => {
    document.getElementById('update-modal')?.classList.add('hidden');
});

document.getElementById('update-modal')?.addEventListener('click', (e) => {
    // Close on backdrop click
    if (e.target === document.getElementById('update-modal')) {
        document.getElementById('update-modal').classList.add('hidden');
    }
});

document.getElementById('download-update-btn')?.addEventListener('click', () => {
    const btn = document.getElementById('download-update-btn');
    const url = btn?.dataset.url;
    if (url) {
        window.open(url, '_blank');
        // Show install steps after clicking download
        document.getElementById('install-steps')?.classList.remove('hidden');
        const stepsBtn = document.getElementById('show-steps-btn');
        if (stepsBtn) stepsBtn.innerHTML = '<i class="fas fa-check-circle"></i> Steps Shown Below';
    } else {
        // No URL configured — show steps anyway
        document.getElementById('install-steps')?.classList.remove('hidden');
        setStatus('No download URL set by admin yet', 'error');
    }
});

document.getElementById('show-steps-btn')?.addEventListener('click', () => {
    const steps = document.getElementById('install-steps');
    const btn = document.getElementById('show-steps-btn');
    if (!steps) return;
    const isHidden = steps.classList.toggle('hidden');
    if (btn) {
        btn.innerHTML = isHidden
            ? '<i class="fas fa-question-circle"></i> How to Install?'
            : '<i class="fas fa-chevron-up"></i> Hide Steps';
    }
});

// --- Listen for real-time UPDATE_AVAILABLE from background WS push ---
if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
        if (msg.action === 'FORCE_LOGOUT') {
            forceLogout('🔴 Access Revoked by Admin!');
        }
        if (msg.action === 'UPDATE_AVAILABLE') {
            showUpdateBanner(msg.version, msg.changelog, msg.downloadUrl);
            setStatus(`🔄 Update v${msg.version} available!`, 'success');
        }
    });
}

// =============================================================================
// AUTO-UPDATE ENGINE — File System Access API (True 1-Click Silent Updates)
// =============================================================================

// --- IndexedDB: Persist FileSystemDirectoryHandle across extension reloads ---
function _openHandleDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('ota_fs_db', 1);
        req.onupgradeneeded = (e) => {
            e.target.result.createObjectStore('handles');
        };
        req.onsuccess = (e) => resolve(e.target.result);
        req.onerror = () => reject(req.error);
    });
}

async function _saveExtDirHandle(handle) {
    const db = await _openHandleDb();
    await new Promise((resolve, reject) => {
        const tx = db.transaction('handles', 'readwrite');
        tx.objectStore('handles').put(handle, 'ext_dir');
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
    });
    db.close();
}

async function _loadExtDirHandle() {
    const db = await _openHandleDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('handles', 'readonly');
        const req = tx.objectStore('handles').get('ext_dir');
        req.onsuccess = () => { db.close(); resolve(req.result || null); };
        req.onerror = () => { db.close(); reject(req.error); };
    });
}

// --- Permission Management ---
async function _ensureWritePermission(handle, requestIfNeeded = false) {
    if (!handle) return false;
    try {
        const opts = { mode: 'readwrite' };
        const current = await handle.queryPermission(opts);
        if (current === 'granted') return true;
        if (requestIfNeeded) {
            // This requires a user gesture — must be called from a button click handler
            const result = await handle.requestPermission(opts);
            return result === 'granted';
        }
        return false;
    } catch (e) {
        return false;
    }
}

// Check if auto-update is configured and permission is granted
async function isAutoUpdateReady() {
    try {
        const handle = await _loadExtDirHandle();
        return await _ensureWritePermission(handle, false);
    } catch (e) {
        return false;
    }
}

// --- Modal State Machine ---
function _setModalState(state) {
    // state: 'default' | 'progress' | 'success' | 'error'
    const sections = {
        default: document.getElementById('update-actions-default'),
        progress: document.getElementById('update-progress-section'),
        success: document.getElementById('update-success-section'),
        error: document.getElementById('update-error-section'),
    };
    // Also hide install steps when switching state
    if (state !== 'default') {
        document.getElementById('install-steps')?.classList.add('hidden');
    }
    Object.entries(sections).forEach(([key, el]) => {
        if (!el) return;
        el.classList.toggle('hidden', key !== state);
    });
}

function _setProgressText(text) {
    const el = document.getElementById('update-progress-text');
    if (el) el.textContent = text;
}

// --- Setup Auto-Update (called on button click — needs user gesture) ---
async function setupAutoUpdate() {
    const statusEl = document.getElementById('setup-update-status');
    const grantBtn = document.getElementById('grant-folder-btn');

    const showSetupStatus = (msg, type) => {
        if (!statusEl) return;
        statusEl.textContent = msg;
        statusEl.className = `setup-update-status ${type}`;
        statusEl.classList.remove('hidden');
    };

    try {
        const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
        if (isMobile) {
            showSetupStatus('⚠️ Mobile browsers (Lemur/Kiwi) do not support Folder Access. Please use the ZIP download fallback instead.', 'error');
            return;
        }

        let handle = await _loadExtDirHandle();

        if (handle) {
            // Try requesting permission on existing handle first
            const granted = await _ensureWritePermission(handle, true);
            if (!granted) {
                // If denied, prompt picker
                handle = null;
            }
        }

        if (!handle) {
            // Open folder picker with user gesture
            handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        }

        // Validate: must contain popup.js or manifest.json
        let valid = false;
        for (const check of ['popup.js', 'manifest.json', 'background.js']) {
            try { await handle.getFileHandle(check); valid = true; break; } catch (e) { }
        }

        if (!valid) {
            showSetupStatus('⚠️ Wrong folder! Select the extension folder (contains popup.js)', 'error');
            return;
        }

        // Store handle
        await _saveExtDirHandle(handle);

        // Update status dot
        _updateSetupStatusDot(true);
        showSetupStatus('✅ Auto-Update enabled! Future updates will be silent & instant.', 'success');
        if (grantBtn) {
            grantBtn.innerHTML = '<i class="fas fa-check-circle"></i> Folder Access Granted!';
            grantBtn.disabled = true;
        }

        // Also update the modal button if it's open
        const applyBtn = document.getElementById('apply-update-btn');
        const setupApplyBtn = document.getElementById('setup-and-apply-btn');
        const fallback = document.getElementById('update-actions-fallback');
        const hint = document.getElementById('update-setup-hint');
        if (applyBtn) applyBtn.classList.remove('hidden');
        if (setupApplyBtn) setupApplyBtn.classList.add('hidden');
        if (fallback) fallback.classList.add('hidden');
        if (hint) hint.classList.add('hidden');

    } catch (e) {
        if (e.name === 'AbortError') return; // User cancelled picker
        showSetupStatus('❌ Access denied. Please try again and grant folder access.', 'error');
    }
}

// Update the status dot in settings
function _updateSetupStatusDot(ready, needsPermission = false) {
    const dot = document.getElementById('auto-update-status-dot');
    const text = document.getElementById('auto-update-status-text');
    if (!dot || !text) return;

    dot.className = 'auto-update-dot';
    if (ready) {
        dot.classList.add('ready');
        text.textContent = '✅ Auto-Update active — updates apply with 1 click!';
        text.style.color = 'var(--success-color)';
    } else if (needsPermission) {
        dot.classList.add('needs-permission');
        text.textContent = '⚠️ Folder configured but permission needed — click Grant to re-enable';
        text.style.color = '#f59e0b';
    } else {
        dot.classList.add('not-ready');
        text.textContent = 'Not configured — grant folder access once to enable';
        text.style.color = '#64748b';
    }
}

// Called from showView('settings') to reflect current status
async function checkAutoUpdateStatus() {
    const grantBtn = document.getElementById('grant-folder-btn');
    try {
        const handle = await _loadExtDirHandle();
        if (!handle) {
            _updateSetupStatusDot(false);
            return;
        }
        const canWrite = await _ensureWritePermission(handle, false);
        if (canWrite) {
            _updateSetupStatusDot(true);
            if (grantBtn) {
                grantBtn.innerHTML = '<i class="fas fa-check-circle"></i> Folder Access Granted!';
                grantBtn.disabled = true;
            }
        } else {
            _updateSetupStatusDot(false, true); // Needs permission re-grant
        }
    } catch (e) {
        _updateSetupStatusDot(false);
    }
}

// Check if folder configuration is present in IndexedDB
async function hasConfiguredAutoUpdate() {
    try {
        const handle = await _loadExtDirHandle();
        return handle !== null;
    } catch (e) {
        return false;
    }
}

// Folder setup & apply logic directly inside the update modal
async function setupAndApplyUpdate() {
    try {
        const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
        if (isMobile) {
            alert('⚠️ Mobile browsers (Lemur/Kiwi) do not support Folder Access due to Android constraints. Please use the Download ZIP option.');
            return;
        }

        const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        let valid = false;
        for (const check of ['popup.js', 'manifest.json', 'background.js']) {
            try { await handle.getFileHandle(check); valid = true; break; } catch (e) { }
        }

        if (!valid) {
            alert('⚠️ Wrong folder! Select the extension folder (contains popup.js and manifest.json)');
            return;
        }

        await _saveExtDirHandle(handle);
        _updateSetupStatusDot(true);

        // Immediately apply
        await applyUpdateAutomatic();
    } catch (e) {
        if (e.name === 'AbortError') return;
        alert('❌ Folder access is required to apply the update.');
    }
}

// --- Apply Update Automatically (1-Click) ---
async function applyUpdateAutomatic() {
    _setModalState('progress');
    _setProgressText('Connecting to server...');

    try {
        // 1. Load stored directory handle
        const dirHandle = await _loadExtDirHandle();
        if (!dirHandle) {
            throw new Error('No folder access configured. Go to Settings → Auto-Update Setup → Grant Folder Access.');
        }

        // 2. Request write permission (user gesture available from button click)
        _setProgressText('Requesting file system permission...');
        const canWrite = await _ensureWritePermission(dirHandle, true);
        if (!canWrite) {
            throw new Error('File system permission denied. Please re-grant access in Settings → Auto-Update Setup.');
        }

        // 3. Fetch the update bundle from server
        _setProgressText('Downloading update files from server...');
        const apiBase = (await chrome.storage.local.get('api_base')).api_base || API_BASE;
        const token = (await chrome.storage.local.get('cookies_token')).cookies_token;

        const res = await fetch(apiBase + '/update/bundle', {
            headers: token ? { 'Authorization': 'Bearer ' + token } : {}
        });

        if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.message || `Server error ${res.status}. Admin: put new files in server/ext_update/ folder.`);
        }

        const data = await res.json();
        if (!data.success) throw new Error(data.message || 'Bundle fetch failed');

        const files = Object.entries(data.bundle);
        if (files.length === 0) throw new Error('No files in update bundle');

        // 4. Write each file to the extension folder
        let written = 0;
        for (const [filename, content] of files) {
            _setProgressText(`Writing ${filename} (${written + 1}/${files.length})...`);
            const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(content);
            await writable.close();
            written++;
        }

        // 5. Clear badge and storage
        await chrome.storage.local.remove('pendingUpdate');
        try { chrome.runtime.sendMessage({ action: 'DISMISS_UPDATE' }); } catch (e) { }

        // 6. Show success state
        _setProgressText(`✅ ${written} file(s) written successfully!`);
        await new Promise(r => setTimeout(r, 400));
        _setModalState('success');

        // 7. Reload extension after a moment to show success animation
        setTimeout(() => {
            chrome.runtime.reload();
        }, 2000);

    } catch (e) {
        console.error('OTA auto-apply failed:', e);
        _setModalState('error');
        const errMsg = document.getElementById('update-error-msg');
        if (errMsg) errMsg.textContent = e.message || 'Update failed. Please try again.';
    }
}

// --- Modify openUpdateModal to check auto-update readiness ---

// --- Event Listeners ---
document.getElementById('apply-update-btn')?.addEventListener('click', applyUpdateAutomatic);

document.getElementById('setup-and-apply-btn')?.addEventListener('click', setupAndApplyUpdate);

document.getElementById('grant-folder-btn')?.addEventListener('click', setupAutoUpdate);

document.getElementById('retry-update-btn')?.addEventListener('click', () => {
    _setModalState('default');
});

document.getElementById('setup-link-in-modal')?.addEventListener('click', (e) => {
    e.preventDefault();
    document.getElementById('update-modal')?.classList.add('hidden');
    showView('settings');
    // Scroll settings to bottom where setup card is
    setTimeout(() => {
        const settingsView = document.getElementById('settings-view');
        if (settingsView) settingsView.scrollTop = settingsView.scrollHeight;
    }, 100);
});

