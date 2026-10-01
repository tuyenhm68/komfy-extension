document.addEventListener('DOMContentLoaded', () => {
    // UI Elements
    const dotStudio    = document.getElementById('dot-studio');
    const studioStatus = document.getElementById('studio-status');
    const dotToken     = document.getElementById('dot-token');
    const tokenStatus  = document.getElementById('token-status');
    const projectNameEl = document.getElementById('project-name');
    const projectIdEl  = document.getElementById('project-id');
    const lastSyncEl   = document.getElementById('last-sync');
    
    // Accordions
    const accGoogle = document.getElementById('acc-google');
    const accChatGpt = document.getElementById('acc-chatgpt');
    const accGrok = document.getElementById('acc-grok');

    document.getElementById('header-google').addEventListener('click', () => {
        const isExpanding = !accGoogle.classList.contains('expanded');
        if (isExpanding) { accChatGpt.classList.remove('expanded'); accGrok.classList.remove('expanded'); }
        accGoogle.classList.toggle('expanded');
    });
    
    document.getElementById('header-chatgpt').addEventListener('click', () => {
        const isExpanding = !accChatGpt.classList.contains('expanded');
        if (isExpanding) { accGoogle.classList.remove('expanded'); accGrok.classList.remove('expanded'); }
        accChatGpt.classList.toggle('expanded');
    });

    document.getElementById('header-grok').addEventListener('click', () => {
        const isExpanding = !accGrok.classList.contains('expanded');
        if (isExpanding) { accGoogle.classList.remove('expanded'); accChatGpt.classList.remove('expanded'); }
        accGrok.classList.toggle('expanded');
    });

    // Nut Reload thu cong - luon hoat dong sau khi update code
    const btnReloadManual = document.getElementById('btn-reload-manual');
    if (btnReloadManual) {
        btnReloadManual.addEventListener('click', () => {
            btnReloadManual.textContent = '⏳ Reloading...';
            btnReloadManual.disabled = true;
            chrome.runtime.reload();
        });
    }

    function timeAgo(ms) {
        const s = Math.floor((Date.now() - ms) / 1000);
        if (s < 60)  return s + 's ago';
        if (s < 3600) return Math.floor(s / 60) + 'm ago';
        return Math.floor(s / 3600) + 'h ago';
    }

    function updateUI(data) {
        // Google Session token
        if (data.bearerToken) {
            dotToken.className = 'dot green';
            tokenStatus.textContent = 'Active';
        } else {
            dotToken.className = 'dot red';
            tokenStatus.textContent = 'No token';
        }

        // Project name + ID
        projectNameEl.textContent = data.projectName || '—';
        projectIdEl.textContent = data.projectId
            ? data.projectId.substring(0, 24) + (data.projectId.length > 24 ? '...' : '')
            : '—';

        // Last sync / Studio connection
        if (data.lastSync) {
            const ago = Math.floor((Date.now() - data.lastSync) / 1000);
            dotStudio.className = ago < 30 ? 'dot green' : ago < 60 ? 'dot yellow' : 'dot red';
            studioStatus.textContent = ago < 30 ? 'Connected' : timeAgo(data.lastSync);
            lastSyncEl.textContent = timeAgo(data.lastSync);
            if (data.syncError) {
                dotStudio.className = 'dot red';
                studioStatus.textContent = 'Disconnected';
            }
        } else if (data.syncError) {
            dotStudio.className = 'dot red';
            studioStatus.textContent = 'Disconnected';
            lastSyncEl.textContent = '—';
        } else {
            dotStudio.className = 'dot yellow';
            studioStatus.textContent = 'Waiting...';
            lastSyncEl.textContent = '—';
        }
        
        // ChatGPT Tab Status (Mockup for now, since chatgpt-isolated.js is not injected yet)
        const chatGptStatusEl = document.getElementById('chatgpt-status');
        const chatGptTabStatusEl = document.getElementById('chatgpt-tab-status');
        const dotChatGpt = document.getElementById('dot-chatgpt');
        
        if (data.chatgptSession && data.chatgptSession.tabId) {
            dotChatGpt.className = 'dot green';
            chatGptStatusEl.textContent = 'Active';
            chatGptTabStatusEl.textContent = `Tab #${data.chatgptSession.tabId}`;
            chatGptTabStatusEl.style.color = '#a5b4fc';
        } else {
            dotChatGpt.className = 'dot gray';
            chatGptStatusEl.textContent = 'Inactive';
            chatGptTabStatusEl.textContent = 'Not connected';
            chatGptTabStatusEl.style.color = '#8b909a';
        }

        // Grok Session Status
        const grokStatusEl = document.getElementById('grok-status');
        const grokTabStatusEl = document.getElementById('grok-tab-status');
        const dotGrok = document.getElementById('dot-grok');

        if (data.grokSession && data.grokSession.tabId) {
            dotGrok.className = 'dot green';
            grokStatusEl.textContent = 'Active';
            grokTabStatusEl.textContent = `Tab #${data.grokSession.tabId}`;
            grokTabStatusEl.style.color = '#a78bfa';
        } else {
            dotGrok.className = 'dot gray';
            grokStatusEl.textContent = 'Inactive';
            grokTabStatusEl.textContent = 'Not connected';
            grokTabStatusEl.style.color = '#8b909a';
        }
    }

    // Load initial state
    chrome.runtime.sendMessage({ action: 'GET_STATE' }, (response) => {
        if (response) updateUI(response);
    });

    // Double-click to clear project cache
    projectIdEl.addEventListener('dblclick', () => {
        if (confirm('Clear cached Project ID? This will force Komfy Studio to create a new project.')) {
            chrome.runtime.sendMessage({ action: 'CLEAR_PROJECT_CACHE' }, (response) => {
                projectIdEl.textContent = 'Cleared! Syncing...';
                setTimeout(() => {
                    chrome.runtime.sendMessage({ action: 'FORCE_SYNC' }, (res) => {
                        if (res) updateUI(res);
                    });
                }, 1000);
            });
        }
    });

    // Clear Cache Button
    const btnClear = document.getElementById('btn-clear');
    if (btnClear) {
        btnClear.addEventListener('click', () => {
            if (confirm('Clear cached Project ID? This will force Komfy Studio to create a new project.')) {
                btnClear.textContent = '...';
                btnClear.disabled = true;
                chrome.runtime.sendMessage({ action: 'CLEAR_PROJECT_CACHE' }, (response) => {
                    btnClear.textContent = '✓';
                    projectIdEl.textContent = 'Cleared! Syncing...';
                    setTimeout(() => {
                        chrome.runtime.sendMessage({ action: 'FORCE_SYNC' }, (res) => {
                            if (res) updateUI(res);
                        });
                        btnClear.textContent = '🗑️ Clear';
                        btnClear.disabled = false;
                    }, 1000);
                });
            }
        });
    }

    // Use Current Project button (Google Flow)
    const btnUseProject = document.getElementById('btn-use-project');
    if (btnUseProject) {
        btnUseProject.addEventListener('click', () => {
            btnUseProject.textContent = '⏳ Fetching...';
            btnUseProject.disabled = true;
            btnUseProject.classList.remove('success', 'error');

            chrome.runtime.sendMessage({ action: 'USE_CURRENT_PROJECT' }, (response) => {
                if (response?.ok) {
                    updateUI(response);
                    btnUseProject.classList.add('success');
                    btnUseProject.textContent = '✓ Applied';
                } else {
                    btnUseProject.classList.add('error');
                    const errMsg = response?.error || 'Komfy Studio not running';
                    btnUseProject.textContent = '✗ Failed';
                    btnUseProject.title = errMsg;
                    console.warn('[Popup] USE_CURRENT_PROJECT error:', errMsg);
                }
                setTimeout(() => {
                    btnUseProject.textContent = '📌 Pin Current Tab';
                    btnUseProject.disabled = false;
                    btnUseProject.classList.remove('success', 'error');
                    btnUseProject.title = 'Use the project currently open in Komfy Studio';
                }, 2500);
            });
        });
    }
    
    // Use Current ChatGPT Tab button
    const btnPinChatGpt = document.getElementById('btn-pin-chatgpt');
    if (btnPinChatGpt) {
        btnPinChatGpt.addEventListener('click', () => {
            btnPinChatGpt.textContent = '⏳ Connecting...';
            btnPinChatGpt.disabled = true;
            btnPinChatGpt.classList.remove('success', 'error');

            chrome.runtime.sendMessage({ action: 'PIN_CHATGPT_TAB' }, (response) => {
                if (response?.ok) {
                    document.getElementById('dot-chatgpt').className = 'dot green';
                    document.getElementById('chatgpt-status').textContent = 'Active';
                    const s = document.getElementById('chatgpt-tab-status');
                    s.textContent = `Tab #${response.tabId}`;
                    s.style.color = '#a5b4fc';
                    
                    btnPinChatGpt.classList.add('success');
                    btnPinChatGpt.textContent = '✓ Connected';
                } else {
                    btnPinChatGpt.classList.add('error');
                    const errMsg = response?.error || 'Failed to connect/open tab';
                    btnPinChatGpt.textContent = '✗ Failed';
                    btnPinChatGpt.title = errMsg;
                }
                setTimeout(() => {
                    btnPinChatGpt.textContent = '🔗 Connect / Open ChatGPT';
                    btnPinChatGpt.disabled = false;
                    btnPinChatGpt.classList.remove('success', 'error');
                    btnPinChatGpt.title = 'Tự động tìm tab ChatGPT đang mở, hoặc mở tab mới';
                }, 2500);
            });
        });
    }

    // Use Current Grok Tab button
    const btnPinGrok = document.getElementById('btn-pin-grok');
    if (btnPinGrok) {
        btnPinGrok.addEventListener('click', () => {
            btnPinGrok.textContent = '⏳ Connecting...';
            btnPinGrok.disabled = true;
            btnPinGrok.classList.remove('success', 'error');

            chrome.runtime.sendMessage({ action: 'PIN_GROK_TAB' }, (response) => {
                if (response?.ok) {
                    document.getElementById('dot-grok').className = 'dot green';
                    document.getElementById('grok-status').textContent = 'Active';
                    const s = document.getElementById('grok-tab-status');
                    s.textContent = `Tab #${response.tabId}`;
                    s.style.color = '#a78bfa';
                    
                    btnPinGrok.classList.add('success');
                    btnPinGrok.textContent = '✓ Connected';
                } else {
                    btnPinGrok.classList.add('error');
                    const errMsg = response?.error || 'Failed to connect/open tab';
                    btnPinGrok.textContent = '✗ Failed';
                    btnPinGrok.title = errMsg;
                }
                setTimeout(() => {
                    btnPinGrok.textContent = '🔗 Connect / Open Grok';
                    btnPinGrok.disabled = false;
                    btnPinGrok.classList.remove('success', 'error');
                    btnPinGrok.title = 'Tự động tìm tab grok.com đang mở, hoặc mở tab mới';
                }, 2500);
            });
        });
    }
});
