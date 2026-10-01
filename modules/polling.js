// Task polling loop + webRequest token capture.

// =========================================================
// TASK PROCESSOR (chay song song, mutex trong extension serializes UI)
// =========================================================
async function processTask(task) {
    // ★ Extract projectName from task body for project lock
    let lockProjectName = null;
    try {
        const _body = typeof task.body === 'string' ? JSON.parse(task.body) : (task.body || {});
        lockProjectName = _body.projectName || null;
    } catch(e) {}

    // Acquire project lock — waits if a different project is active with running tasks
    await acquireProjectLock(lockProjectName);

    let result;
    try {
        if (task.endpoint === 'RELOAD_EXTENSION') {
            result = await handleReloadExtensionTask();
        } else if (task.endpoint === 'EVAL_BACKGROUND') {
            result = await handleEvalBackground(task);
        } else if (task.endpoint === 'DUMP_POPOVER') {
            result = await handleDumpPopover(task);
        } else if (task.endpoint === 'GET_SYSTEM_VOICES') {
            result = await handleGetSystemVoices(task);
        } else if (task.endpoint === 'REFRESH_TOKEN') {
            result = await handleRefreshToken(task, lockProjectName);
        } else if (task.endpoint === 'PREPARE_PROJECT') {
            result = await handlePrepareProject(task);
        } else if (task.endpoint === 'RENAME_PROJECT') {
            result = await handleRenameProject(task);
        } else if (task.endpoint === 'UPLOAD_IMAGE') {
            result = await handleUploadImage(task, lockProjectName);
        } else if (task.endpoint === 'UPLOAD_VIDEO') {
            result = await handleUploadVideo(task);
        } else if (task.endpoint.includes('batchAsyncGenerateVideoText') || 
                   task.endpoint.includes('batchAsyncGenerateVideoEditVideo') ||
                   task.endpoint.includes('batchAsyncGenerateVideoReferenceImages')) {
            result = await handleVideoGeneration(task, lockProjectName);
        } else if (task.endpoint.includes('batchAsyncGenerateVideoStartImage') ||
                   task.endpoint.includes('batchAsyncGenerateVideoEndImage') ||
                   task.endpoint.includes('batchAsyncGenerateVideoStartAndEndImage')) {
            result = await handleI2VGeneration(task);
        } else if (task.endpoint === 'chatgptGenerateImage') {
            result = await handleChatGPTGenerateImage(task);
        } else if (task.endpoint === 'grokSubmitVideo') {
            result = await handleGrokSubmitVideo(task);
        } else if (task.endpoint === 'grokGenerateVideo') {
            result = await handleGrokGenerateVideo(task);
        } else if (task.endpoint.includes('batchGenerateImages')) {
            result = await handleBatchGenerateImages(task, lockProjectName);
        } else if (task.endpoint === 'TEST_JEV_IMAGE_FLOW') {
            result = await handleTestJevImageFlow(task);
        } else if (task.endpoint === 'TEST_JEV_VIDEO_FLOW') {
            result = await handleTestJevVideoFlow(task);
        } else if (task.endpoint === 'DEBUG_SNAPSHOT') {
            const tab = await findFlowTab();
            if (!tab) throw new Error('No flow tab found');
            const tabId = tab.id;
            try { await chrome.debugger.detach({ tabId }).catch(() => {}); } catch(_) {}
            await chrome.debugger.attach({ tabId }, '1.3');
            const send = (m, p) => new Promise((res, rej) => chrome.debugger.sendCommand({ tabId }, m, p || {}, r => chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res(r)));
            try {
                const snap = await send('Runtime.evaluate', { expression: self.JEV_SNAPSHOT_SCRIPT || JEV_SNAPSHOT_SCRIPT, returnByValue: true });
                result = { ok: true, tabUrl: tab.url, actions: snap?.result?.value?.actions || [] };
            } finally {
                await chrome.debugger.detach({ tabId }).catch(() => {});
            }
        } else if (task.endpoint === 'LIST_CHROME_TABS') {
            const tabs = await chrome.tabs.query({});
            result = {
                ok: true,
                tabs: tabs.map(t => ({ id: t.id, title: t.title, url: t.url, active: t.active })),
                sessionProjectId: sessionData?.projectId,
                storage: await new Promise(r => chrome.storage.local.get(null, r))
            };
        } else if (task.endpoint === 'DOWNLOAD_MEDIA_BLOB') {
            result = await handleDownloadMediaBlob(task);
        } else {
            result = await handleFallbackStatusCheck(task);
        }
    } catch (e) {
        const errMsg = e.message || String(e);
        console.error('[Komfy] Task error:', errMsg);
        fetch('http://127.0.0.1:3120/debug/log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msg: '[Extension Error] ' + errMsg }),
        }).catch(() => {});
        result = { ok: false, status: 0, error: errMsg };
    } finally {
        // ★ Release project lock — allows queued tasks for other projects to proceed
        releaseProjectLock(lockProjectName);
        activeTaskIds.delete(task.requestId);
    }

    // Gui ket qua ve FlowBroker (retry 3 lan neu fail)
    const respondBody = JSON.stringify({ requestId: task.requestId, clientId: sessionData.clientId, result });
    for (let retry = 0; retry < 3; retry++) {
        try {
            const resp = await fetch(PROXY_EXECUTE_URL + '/respond', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: respondBody,
            });
            if (resp.ok) {
                console.log('[Komfy] ✅ Respond sent:', task.endpoint, '| requestId:', task.requestId?.substring(0, 12));
                break;
            }
            console.warn('[Komfy] Respond HTTP', resp.status, '| retry', retry + 1);
        } catch (respondErr) {
            console.warn('[Komfy] Respond failed (retry', retry + 1 + '):', respondErr.message?.substring(0, 60));
            if (retry < 2) await new Promise(r => setTimeout(r, 500 * (retry + 1)));
        }
    }
}

// =========================================================
// LONG-POLL: Nhan lenh tu server
// Poll loop khong bi block boi task — moi task chay song song
// UI Mutex (trong image-gen.js/video-gen.js) serialize viec tuong tac UI
// =========================================================
const activeTaskIds = new Set();

async function pollForApiRequests() {
    while (true) {
        try {
            if (!sessionData.clientId) { await new Promise(r => setTimeout(r, 1000)); continue; }
            const res = await fetch(PROXY_EXECUTE_URL + '/poll?clientId=' + sessionData.clientId, {
                method: 'GET',
                signal: AbortSignal.timeout(8000), // Khop voi POLL_TIMEOUT_MS=5s + buffer
            });

            if (res.ok) {
                const task = await res.json();
                if (task && task.requestId) {
                    if (activeTaskIds.has(task.requestId)) {
                        continue; // Bo qua task bi gui lap lai (thuong do Proxy Server resend vi task chay qua trau)
                    }
                    activeTaskIds.add(task.requestId);
                    
                    console.log('[Komfy] Task received:', task.endpoint, '| requestId:', task.requestId?.substring(0, 12));
                    // ★ FIRE AND FORGET: Khong await processTask
                    // Poll loop NGAY LAP TUC co the nhan task tiep theo
                    // Extension se xu ly song song, serialize UI qua mutex
                    // Human-like stagger: random delay before starting task (avoid burst pattern)
                    const taskDelay = 500 + Math.random() * 1500;
                    setTimeout(() => {
                        processTask(task).catch(e => console.error('[Komfy] processTask unhandled:', e.message));
                    }, taskDelay);
                }
            }
        } catch (e) {
            if (!e.message || !e.message.includes('aborted')) console.warn('[Komfy Poll]', e.message);
            await new Promise(r => setTimeout(r, 300 + Math.random() * 700)); // Jitter 300-1000ms
        }
    }
}

// pollForApiRequests() is called from background.js entry point

// Bat headers de cap nhat credentials
// Chi lang nghe cac domain can thiet (Google APIs + labs.google)
// Tranh bat toan bo moi request cua Chrome (YouTube, Gmail, ...)
const TOKEN_CAPTURE_URLS = [
    '*://labs.google/*',
    '*://aisandbox-pa.googleapis.com/*',
    '*://generativeai-pa.googleapis.com/*',
    '*://firebasevertexai.googleapis.com/*',
    '*://chatgpt.com/*',
    '*://grok.com/*',
];

chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
        let needsSync = false;

        const auth = details.requestHeaders.find(h => h.name.toLowerCase() === 'authorization');
        if (auth && auth.value && auth.value.startsWith('Bearer ') && sessionData.bearerToken !== auth.value) {
            sessionData.bearerToken = auth.value;
            needsSync = true;
        }
        const xbv = details.requestHeaders.find(h => h.name.toLowerCase() === 'x-browser-validation');
        if (xbv && sessionData.xbv !== xbv.value) {
            sessionData.xbv = xbv.value;
            needsSync = true;
        }
        // Also capture reCAPTCHA and metadata headers necessary for Google APIs
        const xClientData = details.requestHeaders.find(h => h.name.toLowerCase() === 'x-client-data');
        if (xClientData && sessionData.xClientData !== xClientData.value) {
            sessionData.xClientData = xClientData.value;
            needsSync = true;
        }

        const extHeader = details.requestHeaders.find(h => h.name.toLowerCase().startsWith('x-goog-ext-'));
        if (extHeader) {
            if (!sessionData.googExts) sessionData.googExts = {};
            const key = extHeader.name.toLowerCase();
            if (sessionData.googExts[key] !== extHeader.value) {
                sessionData.googExts[key] = extHeader.value;
                needsSync = true;
            }
        }

        const match = details.url.match(/projects\/([^\/]+)\/locations/);
        if (match && sessionData.projectId !== match[1]) {
            sessionData.projectId = match[1];
            needsSync = true;
            console.log('[Komfy] ProjectId captured:', match[1].substring(0, 16) + '...');
        }

        // Capture ChatGPT headers
        if (details.url.includes('chatgpt.com/backend-api')) {
            if (!sessionData.chatgptHeaders) sessionData.chatgptHeaders = {};
            const gptHeaderNames = [
                'authorization', 'chatgpt-account-id', 'oai-client-build-number', 
                'oai-client-version', 'oai-device-id', 'oai-language', 'oai-session-id', 
                'openai-sentinel-chat-requirements-token', 'openai-sentinel-proof-token', 
                'openai-sentinel-turnstile-token', 'cookie'
            ];
            
            for (const header of details.requestHeaders) {
                const name = header.name.toLowerCase();
                if (gptHeaderNames.includes(name) && sessionData.chatgptHeaders[name] !== header.value) {
                    sessionData.chatgptHeaders[name] = header.value;
                    needsSync = true;
                }
            }
        }

        // Capture Grok headers
        if (details.url.includes('grok.com/rest/')) {
            if (!sessionData.grokHeaders) sessionData.grokHeaders = {};
            const grokHeaderNames = [
                'baggage', 'sentry-trace', 'x-csrf-token', 'x-userid', 'trpc-accept', 'x-xai-userid'
            ];
            
            for (const header of details.requestHeaders) {
                const name = header.name.toLowerCase();
                if (grokHeaderNames.includes(name) && sessionData.grokHeaders[name] !== header.value) {
                    sessionData.grokHeaders[name] = header.value;
                    needsSync = true;
                }
            }
        }

        // Chi goi sendToProxy 1 lan neu co thay doi (tranh spam nhieu call trong 1 request)
        if (needsSync) {
            persistToken(); // Luu token vao session storage
            sendToProxy().catch(() => {});
        }

        return { requestHeaders: details.requestHeaders };
    },
    { urls: TOKEN_CAPTURE_URLS },
    ['requestHeaders', 'extraHeaders']
);

