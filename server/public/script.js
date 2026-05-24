const API_URL = window.location.origin;

let state = {
    token: localStorage.getItem('hub12_admin_token'),
    user: null,
    users: [],
    services: [],
    logs: [],
    settings: {}
};

const els = {
    loginScreen: document.getElementById('login-screen'),
    dashScreen: document.getElementById('dashboard-screen'),
    loginForm: document.getElementById('login-form'),
    logoutBtn: document.getElementById('logout-btn'),
    navItems: document.querySelectorAll('.nav-item'),
    views: document.querySelectorAll('.view'),
    viewTitle: document.getElementById('view-title'),
    toast: document.getElementById('toast'),
    
    statUsers: document.getElementById('stat-users'),
    statServices: document.getElementById('stat-services'),
    statPremium: document.getElementById('stat-premium'),
    
    usersTableBody: document.querySelector('#users-table tbody'),
    servicesGrid: document.getElementById('services-grid'),
    logsTableBody: document.querySelector('#logs-table tbody'),
    
    togglePremium: document.getElementById('toggle-premium'),
    broadcastMsg: document.getElementById('broadcast-msg'),
    saveBroadcastBtn: document.getElementById('save-broadcast-btn'),
    
    panicBtn: document.getElementById('panic-btn'),
    tgBotToken: document.getElementById('tg-bot-token'),
    tgChatId: document.getElementById('tg-chat-id'),
    saveTgBtn: document.getElementById('save-tg-btn'),
    
    userModal: document.getElementById('user-modal'),
    closeModalBtn: document.querySelector('.close-modal'),
    userForm: document.getElementById('user-form'),
    addUserBtn: document.getElementById('add-user-btn'),
    
    accountsModal: document.getElementById('accounts-modal'),
    accountsCloseBtn: document.querySelector('.accounts-close'),
    accountsTableBody: document.querySelector('#accounts-table tbody'),
    accountForm: document.getElementById('account-form'),
    extVersion: document.getElementById('ext-version'),
    extChangelog: document.getElementById('ext-changelog'),
    extDownloadUrl: document.getElementById('ext-download-url'),
    saveOtaBtn: document.getElementById('save-ota-btn'),
    pushUpdateBtn: document.getElementById('push-update-btn')
};

async function api(endpoint, options = {}) {
    options.headers = options.headers || {};
    if (!options.headers['Content-Type'] && (!options.method || options.method !== 'GET')) {
        options.headers['Content-Type'] = 'application/json';
    }
    if (state.token) {
        options.headers['Authorization'] = `Bearer ${state.token}`;
    }
    const res = await fetch(`${API_URL}${endpoint}`, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `HTTP Error ${res.status}`);
    return data;
}

function showToast(msg, isError = false) {
    els.toast.innerText = msg;
    els.toast.style.background = isError ? 'var(--danger)' : 'var(--success)';
    els.toast.classList.remove('hidden');
    setTimeout(() => els.toast.classList.add('hidden'), 3000);
}

async function init() {
    if (state.token) {
        try {
            await loadSettings();
            showDash();
            setInterval(loadLogs, 60000); // Fetch logs every 60 seconds
        } catch (e) {
            logout();
        }
    }
}

els.navItems.forEach(btn => {
    btn.addEventListener('click', () => {
        els.navItems.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const view = btn.getAttribute('data-view');
        els.views.forEach(v => v.classList.add('hidden'));
        document.getElementById(`view-${view}`).classList.remove('hidden');
        els.viewTitle.innerText = btn.innerText.trim();
        
        if (view === 'overview') updateStats();
        if (view === 'users') loadUsers();
        if (view === 'services') loadServices();
        if (view === 'settings') loadSettings();
        if (view === 'logs') loadLogs();
    });
});

els.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const u = document.getElementById('username').value;
    const p = document.getElementById('password').value;
    
    try {
        const data = await api('/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) });
        if (data.role !== 'admin') throw new Error('Dashboard requires Admin access');
        state.token = data.token;
        state.user = { username: u };
        localStorage.setItem('hub12_admin_token', state.token);
        els.loginForm.reset();
        document.getElementById('login-error').classList.add('hidden');
        showDash();
    } catch (e) {
        const errEl = document.getElementById('login-error');
        errEl.innerText = e.message;
        errEl.classList.remove('hidden');
    }
});

function logout() {
    state.token = null; state.user = null;
    localStorage.removeItem('hub12_admin_token');
    els.dashScreen.classList.add('hidden');
    els.loginScreen.classList.remove('hidden');
}
els.logoutBtn.addEventListener('click', logout);

function showDash() {
    els.loginScreen.classList.add('hidden');
    els.dashScreen.classList.remove('hidden');
    els.navItems[0].click(); 
}

async function loadUsers() {
    try {
        const data = await api('/users'); state.users = data.users || [];
        renderUsers(); updateStats();
    } catch (e) { showToast(e.message, true); }
}

async function loadServices() {
    try {
        const data = await api('/services'); state.services = data.services || [];
        renderServices(); updateStats();
    } catch (e) { showToast(e.message, true); }
}

async function loadSettings() {
    try {
        const data = await api('/settings'); state.settings = data.settings || {};
        els.togglePremium.checked = state.settings.premiumSystemEnabled;
        els.broadcastMsg.value = state.settings.broadcastMsg || '';
        els.tgBotToken.value = state.settings.telegramBotToken || '';
        els.tgChatId.value = state.settings.telegramChatId || '';
        els.extVersion.value = state.settings.extVersion || '1.3.0';
        els.extChangelog.value = state.settings.extChangelog || '';
        els.extDownloadUrl.value = state.settings.extDownloadUrl || '';
        updateStats();
    } catch (e) { showToast(e.message, true); }
}

async function loadLogs() {
    try {
        const data = await api('/admin/logs'); state.logs = data.logs || [];
        renderLogs();
    } catch (e) { showToast(e.message, true); }
}

function updateStats() {
    els.statUsers.innerText = state.users.length;
    els.statServices.innerText = state.services.length;
    els.statPremium.innerText = state.settings.premiumSystemEnabled ? 'Enabled' : 'Disabled';
}

function renderUsers() {
    els.usersTableBody.innerHTML = '';
    state.users.forEach(u => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>@${u.username}</td>
            <td><span class="badge ${u.role === 'admin' ? 'admin' : 'user'}">${u.role.toUpperCase()}</span></td>
            <td>${u.isPremium ? '<span class="badge premium">PREMIUM</span>' : '-'}</td>
            <td>${u.deviceId ? '<span class="badge bound">BOUND</span>' : '<span class="badge unbound">UNBOUND</span>'}</td>
            <td class="action-btns">
                <button class="btn-sm" onclick="editUser('${u.username}')"><i class="fas fa-edit"></i></button>
                <button class="btn-sm" onclick="resetDevice('${u.username}')" title="Reset Device"><i class="fas fa-mobile-alt"></i></button>
                <button class="btn-sm" onclick="removeIpBinding('${u.username}')" title="Remove IP Binding"><i class="fas fa-network-wired"></i></button>
                <button class="btn-sm" onclick="killUser('${u.username}')" title="Kill Switch (Revoke)" style="color:var(--danger); border-color:var(--danger);"><i class="fas fa-skull"></i></button>
                ${u.username !== 'admin' ? `<button class="btn-sm delete" onclick="deleteUser('${u.username}')"><i class="fas fa-trash"></i></button>` : ''}
            </td>
        `;
        els.usersTableBody.appendChild(tr);
    });
}

function renderServices() {
    els.servicesGrid.innerHTML = '';
    if(state.services.length === 0) {
        els.servicesGrid.innerHTML = '<p style="color:var(--text-muted)">No services found.</p>';
        return;
    }
    state.services.forEach(s => {
        const card = document.createElement('div'); card.className = 'service-card glass-panel';
        card.innerHTML = `
            <div class="sc-header">
                <h3>${s.name}</h3>
                ${s.isPremium ? '<i class="fas fa-crown text-gold"></i>' : ''}
            </div>
            <div class="action-btns mt-4" style="display:flex; gap:0.5rem;">
                <button class="btn-sm" style="flex:1;" onclick="viewAccounts('${s.name}')">View Accounts</button>
                <button class="btn-sm delete" style="flex:1; background:var(--danger); color:white;" onclick="bulkDeleteService('${s.name}')"><i class="fas fa-trash"></i> Bulk Delete</button>
            </div>
        `;
        els.servicesGrid.appendChild(card);
    });
}

function renderLogs() {
    els.logsTableBody.innerHTML = '';
    state.logs.forEach(l => {
        const date = new Date(l.timestamp).toLocaleString();
        const tr = document.createElement('tr');
        const serviceName = l.group_name ? `${l.group_name} (${l.account_name})` : `Deleted Service (ID: ${l.service_id})`;
        tr.innerHTML = `<td>${date}</td><td>@${l.username}</td><td>${l.action}</td><td>${serviceName}</td>`;
        els.logsTableBody.appendChild(tr);
    });
}

window.editUser = (username) => {
    const u = state.users.find(x => x.username === username); if (!u) return;
    document.getElementById('user-modal-title').innerText = 'Edit User';
    document.getElementById('mu-username').value = u.username; document.getElementById('mu-username').disabled = true;
    document.getElementById('mu-password').value = '';
    document.getElementById('mu-is-admin').checked = u.role === 'admin';
    document.getElementById('mu-is-premium').checked = u.isPremium;
    els.userModal.classList.remove('hidden');
};

els.addUserBtn.addEventListener('click', () => {
    document.getElementById('user-modal-title').innerText = 'Add New User';
    els.userForm.reset(); document.getElementById('mu-username').disabled = false;
    els.userModal.classList.remove('hidden');
});

els.closeModalBtn.addEventListener('click', () => { els.userModal.classList.add('hidden'); });
document.getElementById('mu-is-premium').addEventListener('change', (e) => { document.getElementById('mu-expiry-group').style.display = e.target.checked ? 'block' : 'none'; });

els.userForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const u = document.getElementById('mu-username').value;
    const p = document.getElementById('mu-password').value;
    const isAdmin = document.getElementById('mu-is-admin').checked;
    const isPrem = document.getElementById('mu-is-premium').checked;
    const expDays = document.getElementById('mu-expiry-days').value;
    
    try {
        await api('/users', {
            method: 'POST',
            body: JSON.stringify({ username: u, password: p || 'KEEP_SAME', targetRole: isAdmin ? 'admin' : 'user', isPremium: isPrem, premiumExpiryDays: expDays })
        });
        showToast('User saved successfully'); els.userModal.classList.add('hidden'); loadUsers();
    } catch (e) { showToast(e.message, true); }
});

window.deleteUser = async (username) => {
    if (!confirm(`Are you sure you want to delete @${username}?`)) return;
    try { await api(`/users/${username}`, { method: 'DELETE' }); showToast('User deleted'); loadUsers(); } catch (e) { showToast(e.message, true); }
};

window.resetDevice = async (username) => {
    if (!confirm(`Reset device binding for @${username}?`)) return;
    try { await api(`/users/${username}/reset`, { method: 'POST' }); showToast('Device reset successfully'); loadUsers(); } catch (e) { showToast(e.message, true); }
};

// Admin remove IP binding function
window.removeIpBinding = async (username) => {
    if (!confirm(`Remove IP binding for @${username}?`)) return;
    try {
        await api(`/users/${username}/remove-ip`, { method: 'POST' });
        showToast('IP binding removed successfully');
        loadUsers();
    } catch (e) { showToast(e.message, true); }
};

window.killUser = async (username) => {
    if (!confirm(`REVOKE access and wipe cookies for @${username}?`)) return;
    try { 
        const res = await api(`/admin/kill/${username}`, { method: 'POST' }); 
        showToast(res.message); 
        loadUsers(); 
    } catch (e) { showToast(e.message, true); }
};

window.viewAccounts = async (groupName) => {
    try {
        const data = await api(`/services/group/${groupName}`);
        const accounts = data.accounts || []; 
        document.getElementById('accounts-modal-title').innerText = `Manage ${groupName.toUpperCase()}`;
        document.getElementById('ac-group-name').value = groupName;
        els.accountsTableBody.innerHTML = '';
        
        if (accounts.length === 0) {
            els.accountsTableBody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--text-muted)">No accounts found.</td></tr>';
        } else {
            accounts.forEach(a => {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td>${a.name}</td>
                    <td>${a.isPremium ? '<span class="badge paid">PAID</span>' : '<span class="badge free">FREE</span>'}</td>
                    <td class="action-btns">
                        <button class="btn-sm delete" onclick="deleteAccount('${a.id}', '${groupName}')"><i class="fas fa-trash"></i></button>
                    </td>
                `;
                els.accountsTableBody.appendChild(tr);
            });
        }
        els.accountsModal.classList.remove('hidden');
    } catch (e) { showToast(e.message, true); }
};

window.deleteAccount = async (id, groupName) => {
    if (!confirm('Are you sure you want to delete this account?')) return;
    try {
        await api(`/cookies/id/${id}`, { method: 'DELETE' });
        showToast('Account deleted');
        window.viewAccounts(groupName); // Refresh the modal
        loadServices(); // Refresh main dashboard grid if needed
    } catch (e) { showToast(e.message, true); }
};

window.bulkDeleteService = async (groupName) => {
    if (!confirm(`Are you sure you want to delete ALL accounts under the service ${groupName}? This action cannot be undone.`)) return;
    try {
        const res = await api(`/cookies/bulk/${groupName}`, { method: 'DELETE' });
        showToast(res.message || `Deleted all accounts for ${groupName}`);
        
        // Also close the modal if it's currently showing this group
        if (!els.accountsModal.classList.contains('hidden') && document.getElementById('ac-group-name').value === groupName) {
            els.accountsModal.classList.add('hidden');
        }
        
        loadServices(); // Refresh main dashboard grid
    } catch (e) { showToast(e.message, true); }
};

els.accountsCloseBtn.addEventListener('click', () => {
    els.accountsModal.classList.add('hidden');
    els.accountForm.reset();
});

els.accountForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const groupName = document.getElementById('ac-group-name').value;
    const accName = document.getElementById('ac-name').value;
    const cookiesRaw = document.getElementById('ac-cookies').value;
    const isPrem = document.getElementById('ac-is-premium').checked;
    
    try {
        await api(`/cookies/${groupName}`, {
            method: 'POST',
            body: JSON.stringify({ cookies: cookiesRaw, isPremium: isPrem, accountName: accName })
        });
        showToast('Account saved successfully');
        els.accountForm.reset();
        window.viewAccounts(groupName); // Refresh table
        loadServices(); // Refresh main dashboard grid
    } catch (err) { showToast(err.message, true); }
});

els.togglePremium.addEventListener('change', async (e) => {
    try {
        await api('/settings', { method: 'POST', body: JSON.stringify({ settings: { premiumSystemEnabled: e.target.checked } }) });
        showToast('Premium system setting updated');
    } catch (err) { e.target.checked = !e.target.checked; showToast(err.message, true); }
});

els.saveBroadcastBtn.addEventListener('click', async () => {
    try {
        await api('/settings', { method: 'POST', body: JSON.stringify({ settings: { broadcastMsg: els.broadcastMsg.value } }) });
        showToast('Broadcast message updated');
    } catch (err) { showToast(err.message, true); }
});

// Fill broadcast message from templates in web panel
document.querySelectorAll('.broadcast-tmpl').forEach(badge => {
    badge.addEventListener('click', () => {
        if (els.broadcastMsg) {
            els.broadcastMsg.value = badge.getAttribute('data-text') || '';
        }
    });
});

els.saveTgBtn.addEventListener('click', async () => {
    try {
        await api('/settings', {
            method: 'POST',
            body: JSON.stringify({ settings: { telegramBotToken: els.tgBotToken.value, telegramChatId: els.tgChatId.value } })
        });
        showToast('Telegram settings updated');
    } catch (err) { showToast(err.message, true); }
});

if (els.panicBtn) {
    els.panicBtn.addEventListener('click', async () => {
        if (!confirm('🔥 GLOBAL PANIC: Revoke access for ALL users and wipe all cookies?')) return;
        try {
            const res = await api('/admin/killall', { method: 'POST' });
            showToast(res.message);
        } catch (e) { showToast(e.message, true); }
    });
}

els.saveOtaBtn.addEventListener('click', async () => {
    try {
        const version = els.extVersion.value.trim();
        const changelog = els.extChangelog.value.trim();
        const downloadUrl = els.extDownloadUrl.value.trim();
        if (!version) return showToast('Extension version is required', true);
        
        await api('/settings', {
            method: 'POST',
            body: JSON.stringify({ settings: { extVersion: version, extChangelog: changelog, extDownloadUrl: downloadUrl } })
        });
        showToast('OTA update settings saved');
    } catch (err) { showToast(err.message, true); }
});

els.pushUpdateBtn.addEventListener('click', async () => {
    try {
        const res = await api('/admin/push-update', { method: 'POST' });
        showToast(res.message || 'OTA update pushed successfully');
    } catch (err) { showToast(err.message, true); }
});

init();
