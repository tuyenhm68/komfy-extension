// Media download (blob via CDP) and direct API calls.

/**
 * Download video blob.
 * Strategy 1: chrome.scripting.executeScript (KHONG dung debugger, khong conflict CDP mutex)
 *   → Lay signed GCS URL truc tiep tu DOM (video da render san trong Flow tab)
 *   → Signed URL khong can auth header → download truc tiep
 * Strategy 2: Service Worker fetch voi Bearer token (fallback)
 */
async function downloadBlobViaCDP(mediaId) {
    console.log('[Komfy] Download blob:', mediaId, '| bearer:', sessionData.bearerToken ? 'YES' : 'NO');

    // Strip prefix
    const rawId = mediaId.startsWith('MEDIA:') ? mediaId.slice(6)
                : mediaId.startsWith('DIRECT:') ? null
                : mediaId;

    // === Strategy 0: DIRECT URL (generationId la URL san) ===
    if (mediaId.startsWith('DIRECT:')) {
        const directUrl = mediaId.slice(7);
        try {
            console.log('[Komfy] DIRECT URL download:', directUrl.substring(0, 100));
            const r = await fetch(directUrl, { redirect: 'follow' });
            if (r.ok) {
                const buf = await r.arrayBuffer();
                const u8 = new Uint8Array(buf);
                let b = ''; const C = 8192;
                for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                console.log('[Komfy] DIRECT download OK:', (buf.byteLength / 1024 / 1024).toFixed(2), 'MB');
                return { ok: true, status: 200, body: JSON.stringify({ base64: btoa(b), mimeType: 'video/mp4', size: buf.byteLength }) };
            }
            console.warn('[Komfy] DIRECT URL failed:', r.status, '→ trying proxy fallback');
        } catch (e) {
            console.warn('[Komfy] DIRECT error:', e.message, '→ trying proxy fallback');
        }

        // Fallback: download direct GCS URL via Electron Proxy (bypasses CORS)
        try {
            console.log('[Komfy] DIRECT proxy fallback download:', directUrl.substring(0, 100));
            const proxyRes = await fetch('http://127.0.0.1:3120/proxy/media/' + encodeURIComponent(directUrl));
            if (proxyRes.ok) {
                const buf = await proxyRes.arrayBuffer();
                const u8 = new Uint8Array(buf);
                let b = ''; const C = 8192;
                for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                const ct = proxyRes.headers.get('content-type') || 'video/mp4';
                console.log('[Komfy] ✅ DIRECT proxy download OK:', (buf.byteLength / 1024 / 1024).toFixed(2), 'MB');
                return { ok: true, status: 200, body: JSON.stringify({ base64: btoa(b), mimeType: ct, size: buf.byteLength }) };
            }
            console.warn('[Komfy] DIRECT proxy fallback failed:', proxyRes.status);
        } catch (e) {
            console.warn('[Komfy] DIRECT proxy fallback unavailable:', e.message);
        }
    }

    /* === Strategy 0b: URL da bat duoc bang webRequest ===
     * Day la URL that ma chinh trang Flow vua tai — khong phai endpoint suy
     * doan, nen thu truoc moi thu khac. Chi nhan khi URL chua dung rawId: tha
     * that bai con hon tai nham video cu, dung noi lo da ghi trong Strategy 1. */
    if (rawId) {
        const capturedUrl = findCapturedUrlFor(rawId);
        if (capturedUrl) {
            try {
                console.log('[Komfy] Found captured media URL via webRequest:', capturedUrl.substring(0, 120));
                const vr = await fetch(capturedUrl, { redirect: 'follow' });
                if (vr.ok) {
                    const buf = await vr.arrayBuffer();
                    const u8 = new Uint8Array(buf);
                    let b = ''; const C = 8192;
                    for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                    console.log('[Komfy] ✅ webRequest URL download OK:', (buf.byteLength / 1024 / 1024).toFixed(2), 'MB');
                    return { ok: true, status: 200, body: JSON.stringify({ base64: btoa(b), mimeType: 'video/mp4', size: buf.byteLength }) };
                }
                console.warn('[Komfy] Captured URL fetch failed:', vr.status);
            } catch (e) {
                console.warn('[Komfy] Captured URL error:', e.message);
            }
        } else {
            console.log('[Komfy] No captured media URL matching', rawId, '| da bat duoc', capturedMediaUrls.length, 'URL');
        }
    }

    // === Strategy 1: chrome.scripting.executeScript (Tab Context with browser cookies) ===
    // Tab context has active Google session cookies -> can resolve getMediaUrlRedirect and DOM directly
    const flowTab = await findFlowTab();
    if (flowTab && rawId) {
        try {
            console.log('[Komfy] Trying chrome.scripting to extract video src / resolve via tab context...');
            const results = await chrome.scripting.executeScript({
                target: { tabId: flowTab.id, allFrames: true },
                world: 'MAIN',
                func: async (searchId, projId) => {
                    // 1. Check DOM for matching video src
                    const vids = Array.from(document.querySelectorAll('video, source'));
                    const allSrcs = [];
                    for (const el of vids) {
                        const cands = [el.getAttribute('src'), el.src, el.currentSrc];
                        for (const c of cands) if (c && allSrcs.indexOf(c) === -1) allSrcs.push(c);
                    }

                    for (const s of allSrcs) {
                        if (s.indexOf('blob:') === 0 || s.indexOf('data:') === 0) continue;
                        if (s.includes(searchId)) return { url: s, method: 'dom-exact-id' };
                    }

                    // 2. Direct GET on /fx/api/trpc/media.getMediaUrlRedirect (tab context with session cookies)
                    const endpoints = [
                        `/fx/api/trpc/media.getMediaUrlRedirect?name=${encodeURIComponent(searchId)}`,
                        `/fx/api/trpc/media.getMediaUrlRedirect?name=${encodeURIComponent(searchId)}&projectId=${encodeURIComponent(projId || '')}`,
                        `/fx/api/trpc/media.getMediaUrlRedirect?batch=1&input=${encodeURIComponent(JSON.stringify({ '0': { json: { name: searchId } } }))}`,
                        `/fx/api/trpc/media.getMediaUrlRedirect?batch=1&input=${encodeURIComponent(JSON.stringify({ '0': { json: { name: searchId, projectId: projId } } }))}`,
                        `/fx/api/trpc/media.getMediaUrl?batch=1&input=${encodeURIComponent(JSON.stringify({ '0': { json: { name: searchId, projectId: projId } } }))}`,
                        `/fx/api/trpc/media.get?batch=1&input=${encodeURIComponent(JSON.stringify({ '0': { json: { name: searchId } } }))}`,
                    ];

                    for (const ep of endpoints) {
                        try {
                            const r = await fetch(ep, {
                                method: 'GET',
                                credentials: 'include',
                                redirect: 'follow',
                            });

                            if (r.ok) {
                                const ct = (r.headers.get('content-type') || '').toLowerCase();
                                const isRedirected = r.url && r.url !== ep && !r.url.includes('/fx/api/trpc');

                                // If redirected or media content-type, read binary directly
                                if (ct.includes('video') || ct.includes('octet-stream') || isRedirected) {
                                    const buf = await r.arrayBuffer();
                                    if (buf && buf.byteLength > 1000) {
                                        const u8 = new Uint8Array(buf);
                                        let b = ''; const C = 8192;
                                        for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                                        return { base64: btoa(b), size: buf.byteLength, mimeType: ct || 'video/mp4', method: 'tab-direct-binary: ' + (r.url.substring(0, 60)) };
                                    }
                                }

                                const txt = await r.text();
                                const mediaMatch = txt.match(/"(https:\/\/[^"]*(?:storage\.googleapis\.com|googleusercontent\.com|flow-content\.google|\.google)[^"]*)"/);
                                if (mediaMatch) return { url: mediaMatch[1], method: 'tab-trpc-text-match' };

                                try {
                                    const d = JSON.parse(txt);
                                    const u = d?.[0]?.result?.data?.json?.url || d?.[0]?.result?.data?.json?.redirectUrl
                                        || d?.[0]?.result?.data?.url || d?.[0]?.result?.data?.redirectUrl
                                        || d?.result?.data?.json?.url || d?.url;
                                    if (u) return { url: u, method: 'tab-trpc-json-parsed' };
                                } catch(e) {}
                            }
                        } catch(e) {}
                    }

                    return {
                        url: null,
                        debugSrcs: allSrcs.slice(0, 6).map(s => s.substring(0, 220)),
                        videoCount: document.querySelectorAll('video').length,
                    };
                },
                args: [rawId, sessionData.projectId],
            });

            const frames = (results || []).map(r => r?.result).filter(Boolean);
            const domResult = frames.find(r => r?.url || r?.base64) || frames[0];
            console.log('[Komfy] Tab context result (' + frames.length + ' frame):', JSON.stringify(frames).substring(0, 700));

            if (domResult?.base64) {
                console.log('[Komfy] ✅ Direct tab binary download OK: [' + domResult.method + ']', (domResult.size / 1024 / 1024).toFixed(2), 'MB');
                return { ok: true, status: 200, body: JSON.stringify({ base64: domResult.base64, mimeType: domResult.mimeType || 'video/mp4', size: domResult.size }) };
            }

            if (domResult?.url) {
                const mediaUrl = domResult.url;
                console.log('[Komfy] Found media URL via tab [' + domResult.method + ']:', mediaUrl.substring(0, 100));

                const vr = await fetch(mediaUrl, { redirect: 'follow' });
                if (vr.ok) {
                    const buf = await vr.arrayBuffer();
                    const u8 = new Uint8Array(buf);
                    let b = ''; const C = 8192;
                    for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                    console.log('[Komfy] Tab resolved media download OK:', (buf.byteLength / 1024 / 1024).toFixed(2), 'MB ✅');
                    return { ok: true, status: 200, body: JSON.stringify({ base64: btoa(b), mimeType: 'video/mp4', size: buf.byteLength }) };
                }
                console.warn('[Komfy] Media fetch failed:', vr.status);
            }
        } catch (e) {
            console.warn('[Komfy] chrome.scripting error:', e.message);
        }
    }

    // === Strategy 1b: Electron Proxy download (★ bearer token trong Electron ASAR) ===
    if (rawId) {
        try {
            console.log('[Komfy] Trying Electron proxy download...');
            const proxyRes = await fetch('http://127.0.0.1:3120/proxy/media/' + encodeURIComponent(rawId));
            if (proxyRes.ok) {
                const buf = await proxyRes.arrayBuffer();
                const u8 = new Uint8Array(buf);
                let b = ''; const C = 8192;
                for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                const ct = proxyRes.headers.get('content-type') || 'video/mp4';
                console.log('[Komfy] ✅ Electron proxy download OK:', (buf.byteLength / 1024 / 1024).toFixed(2), 'MB');
                return { ok: true, status: 200, body: JSON.stringify({ base64: btoa(b), mimeType: ct, size: buf.byteLength }) };
            }
            console.warn('[Komfy] Electron proxy download failed:', proxyRes.status, '→ falling back to SW');
        } catch (e) {
            console.warn('[Komfy] Electron proxy not available:', e.message, '→ falling back to SW');
        }
    }

    // === Strategy 1c: aisandbox API via SERVICE WORKER fetch (bypasses CORS) ===
    if (rawId && sessionData.bearerToken) {
        const swHeaders = {
            'authorization': sessionData.bearerToken,
            'content-type': 'application/json',
            'origin': 'https://labs.google',
            'referer': 'https://labs.google/',
        };
        if (sessionData.googExts) {
            for (const k of Object.keys(sessionData.googExts)) swHeaders[k] = sessionData.googExts[k];
        }

        const endpoints = [
            {
                name: 'getMedia',
                url: 'https://aisandbox-pa.googleapis.com/v1/media/' + rawId,
                method: 'GET',
                body: null,
            },
            {
                name: 'getMedia-project',
                url: 'https://aisandbox-pa.googleapis.com/v1/projects/' + sessionData.projectId + '/media/' + rawId,
                method: 'GET',
                body: null,
            },
        ];

        for (const ep of endpoints) {
            try {
                console.log('[Komfy] SW trying', ep.name, '...');
                const ctrl = new AbortController();
                const timeout = setTimeout(() => ctrl.abort(), 20000);
                const fetchOpts = {
                    method: ep.method,
                    headers: swHeaders,
                    signal: ctrl.signal,
                    redirect: 'follow',
                };
                if (ep.body) fetchOpts.body = ep.body;

                const epRes = await fetch(ep.url, fetchOpts);
                clearTimeout(timeout);

                if (epRes.url && epRes.url !== ep.url && (epRes.url.includes('flow-content.google') || epRes.url.includes('storage.googleapis.com') || epRes.url.includes('googleusercontent.com'))) {
                    console.log('[Komfy] ✅', ep.name, 'redirected to:', epRes.url.substring(0, 100));
                    if (epRes.ok) {
                        const buf = await epRes.arrayBuffer();
                        const u8 = new Uint8Array(buf);
                        let b = ''; const C = 8192;
                        for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                        console.log('[Komfy]', ep.name, 'download OK:', (buf.byteLength / 1024 / 1024).toFixed(2), 'MB ✅');
                        return { ok: true, status: 200, body: JSON.stringify({ base64: btoa(b), mimeType: 'video/mp4', size: buf.byteLength }) };
                    }
                }

                if (epRes.ok) {
                    const txt = await epRes.text();
                    try {
                        const d = JSON.parse(txt);
                        const encVideo = d?.video?.encodedVideo || d?.media?.[0]?.video?.encodedVideo;
                        if (encVideo) {
                            const size = Math.round(encVideo.length * 3 / 4);
                            console.log('[Komfy]', ep.name, 'encodedVideo found!', (size / 1024 / 1024).toFixed(2), 'MB ✅');
                            return { ok: true, status: 200, body: JSON.stringify({ base64: encVideo, mimeType: 'video/mp4', size }) };
                        }

                        const imgData = d?.image || d?.media?.[0]?.image;
                        const encImage = imgData?.imageBytes || imgData?.encodedImage || imgData?.bytesBase64Encoded;
                        if (encImage) {
                            const mimeType = imgData?.mimeType || 'image/png';
                            const size = Math.round(encImage.length * 3 / 4);
                            console.log('[Komfy]', ep.name, 'imageBytes found!', (size / 1024).toFixed(0), 'KB ✅');
                            return { ok: true, status: 200, body: JSON.stringify({ base64: encImage, mimeType, size }) };
                        }
                    } catch(e) {}
                }
            } catch (epErr) {}
        }
    }

    // === Strategy 2: Service Worker fetch with Bearer + tRPC GET redirect (★ flow-content.google / GCS) ===
    if (rawId) {
        await humanDelay(300, 800);
        const trpcUrl = `https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=${encodeURIComponent(rawId)}`;
        try {
            console.log('[Komfy] SW tRPC GET fetch:', trpcUrl.substring(0, 100));
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 60000);

            const r1 = await fetch(trpcUrl, {
                method: 'GET',
                credentials: 'include',
                redirect: 'follow',
                signal: ctrl.signal,
                headers: {
                    'authorization': sessionData.bearerToken || '',
                    'x-browser-validation': sessionData.xbv || '',
                    'referer': 'https://labs.google/',
                    'origin': 'https://labs.google',
                },
            });
            clearTimeout(t);
            console.log('[Komfy] tRPC status:', r1.status, 'finalUrl:', r1.url.substring(0, 80));

            if (r1.ok) {
                const ct = (r1.headers.get('content-type') || '').toLowerCase();
                const isRedirectedToMedia = r1.url && r1.url !== trpcUrl && (r1.url.includes('flow-content.google') || r1.url.includes('storage.googleapis.com') || r1.url.includes('googleusercontent.com') || r1.url.includes('http'));

                // Fetch followed redirect and directly received the video buffer!
                if (ct.includes('video') || ct.includes('octet-stream') || isRedirectedToMedia) {
                    const buf = await r1.arrayBuffer();
                    if (buf && buf.byteLength > 1000) {
                        const u8 = new Uint8Array(buf);
                        let b = ''; const C = 8192;
                        for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                        console.log('[Komfy] ✅ SW tRPC direct binary download OK:', (buf.byteLength / 1024 / 1024).toFixed(2), 'MB');
                        return { ok: true, status: 200, body: JSON.stringify({ base64: btoa(b), mimeType: ct || 'video/mp4', size: buf.byteLength }) };
                    }
                }

                // If not binary, try parsing JSON or text for URL
                try {
                    const txt = await r1.text();
                    const d = JSON.parse(txt);
                    const mediaUrl = d?.[0]?.result?.data?.url || d?.[0]?.result?.data?.redirectUrl || d?.url;
                    if (mediaUrl) {
                        const vr = await fetch(mediaUrl, { redirect: 'follow' });
                        if (vr.ok) {
                            const buf = await vr.arrayBuffer();
                            const u8 = new Uint8Array(buf);
                            let b = ''; const C = 8192;
                            for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                            console.log('[Komfy] ✅ SW tRPC parsed URL download OK:', (buf.byteLength / 1024 / 1024).toFixed(2), 'MB');
                            return { ok: true, status: 200, body: JSON.stringify({ base64: btoa(b), mimeType: 'video/mp4', size: buf.byteLength }) };
                        }
                    }
                } catch(e) {}
            }
        } catch (e) {
            console.warn('[Komfy] SW tRPC error:', e.message);
        }
    }

    const ctx = [
        'flowTab=' + (flowTab ? 'YES' : 'NO'),
        'bearerToken=' + (sessionData.bearerToken ? 'YES' : 'NO'),
        'projectId=' + (sessionData.projectId || 'NONE'),
    ].join(' | ');
    throw new Error(
        'Khong download duoc video (da thu het: DOM scrape, Electron proxy, aisandbox API, tRPC). ' +
        'MediaId: ' + mediaId + ' | ' + ctx
    );
}


/**
 * Kiem tra trang thai video truc tiep tu background
 */
async function checkStatusDirect(endpoint, body) {
    const FLOW_API = 'https://aisandbox-pa.googleapis.com/v1';
    const url = FLOW_API + endpoint;
    const bodyStr = typeof body === 'string' ? body : JSON.stringify(body);
    console.log('[Komfy Status] I2V URL:', url);

    // Method 1: Generate fresh reCAPTCHA token before fetch to avoid "Token burnt" 403 error
    const tab = await findFlowTab();
    if (tab) {
        try {
            const results = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                world: 'MAIN',
                func: async () => {
                    if (window.grecaptcha && window.grecaptcha.enterprise) {
                        try {
                            return await window.grecaptcha.enterprise.execute(
                                '6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV',
                                { action: 'video_generation' }
                            );
                        } catch(e) { return null; }
                    }
                    return null;
                }
            });
            const freshXbv = results?.[0]?.result;
            if (freshXbv) {
                sessionData.xbv = freshXbv;
                console.log('[Komfy Status] Grabbed fresh reCAPTCHA token successfully');
            }
        } catch (e) {
            console.warn('[Komfy Status] Failed to grab fresh reCAPTCHA:', e.message);
        }
    }

    // Fetch from service worker (can bypass CORS safely if it has cookies)
    console.log('[Komfy Status] SW sending API request...');
    const swHeaders = {
        'authorization': sessionData.bearerToken || '',
        'x-browser-validation': sessionData.xbv || '',
        'content-type': 'application/json', // Flow uses application/json
        'origin': 'https://labs.google',
        'referer': 'https://labs.google/',
    };
    if (sessionData.googExts) {
        for (const k of Object.keys(sessionData.googExts)) swHeaders[k] = sessionData.googExts[k];
    }

    const response = await fetch(url, {
        method: 'POST',
        headers: swHeaders,
        body: bodyStr,
    });
    const text = await response.text();
    console.log('[Komfy Status] API responded with status:', response.status);
    return { ok: response.ok, status: response.status, body: text };
}

// Resolve project name from lock or projectMap reverse lookup
function _resolveProjectName(projectMap) {
    // 1. Active lock name (task dang chay)
    if (typeof _projectLock !== 'undefined' && _projectLock?.activeName) return _projectLock.activeName;
    // 2. Reverse lookup: find project name for current sessionData.projectId
    if (sessionData.projectId && projectMap) {
        for (const [name, id] of Object.entries(projectMap)) {
            if (id === sessionData.projectId) return name;
        }
    }
    return null;
}

// Lang nghe tin nhan
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'UPDATE_XBV' && message.xbv) {
        sessionData.xbv = message.xbv;
        if (message.projectId && !sessionData.projectId) sessionData.projectId = message.projectId;
        sendToProxy();
    }
    if (message.action === 'UPDATE_STATE') {
        if (message.projectId && !sessionData.projectId) { sessionData.projectId = message.projectId; sendToProxy(); }
    }
    // ★ Token captured from page fetch interceptor (content_fetch_interceptor.js → content_isolated.js)
    if (message.action === 'TOKEN_CAPTURED' && message.token) {
        if (sessionData.bearerToken !== message.token) {
            sessionData.bearerToken = message.token;
            if (message.projectId) sessionData.projectId = message.projectId;
            console.log('[Komfy] ✅ Token captured from page fetch interceptor' + (message.projectId ? ' (project: ' + message.projectId.substring(0, 12) + ')' : ''));
            persistToken();
            sendToProxy().catch(() => {});
        }
    }
    // Shadow Payload Saver
    if (message.action === 'SAVE_SHADOW_PAYLOAD') {
        const payloadData = { 
            url: message.url, 
            payload: message.bodyObj, 
            timestamp: Date.now() 
        };
        chrome.storage.local.set({ komfy_shadow_video: payloadData }, () => {
             console.log('[Komfy Shadow] Saved shadowed payload to local storage');
        });
        return true;
    }
    if (message.action === 'GET_STATE') {
        // Tự động quét tìm tab ChatGPT và Grok để không bắt người dùng phải Pin thủ công
        chrome.tabs.query({}, (tabs) => {
            const gptTab = tabs.find(t => t.url && t.url.includes('chatgpt.com'));
            if (gptTab) {
                sessionData.chatgptSession = { tabId: gptTab.id };
            } else {
                sessionData.chatgptSession = null;
            }
            const grokTab = tabs.find(t => t.url && t.url.includes('grok.com'));
            if (grokTab) {
                sessionData.grokSession = { tabId: grokTab.id };
            } else {
                sessionData.grokSession = null;
            }
            // Trả về state tổng hợp
            chrome.storage.local.get(['komfyProjectMap'], (stored) => {
                const pName = _resolveProjectName(stored.komfyProjectMap);
                sendResponse(Object.assign({}, sessionData, { projectName: pName }));
            });
        });
        return true;
    }
    if (message.action === 'CLEAR_PROJECT_CACHE') {
        clearProjectCache().then(() => {
            sendResponse({ ok: true });
        });
        return true;
    }
    if (message.action === 'FORCE_SYNC') {
        sendToProxy().finally(() => {
            chrome.storage.local.get(['komfyProjectMap'], (stored) => {
                const pName = _resolveProjectName(stored.komfyProjectMap);
                sendResponse(Object.assign({}, sessionData, { projectName: pName }));
            });
        });
        return true;
    }
    if (message.action === 'USE_CURRENT_PROJECT') {
        const flowTabPromise = typeof findFlowTab === 'function' ? findFlowTab() : null;
        if (!flowTabPromise) {
            sendResponse({ ok: false, error: 'findFlowTab function not available' });
            return true;
        }

        flowTabPromise.then(async (flowTab) => {
            if (!flowTab || !flowTab.url) {
                sendResponse({ ok: false, error: 'No Google Flow project open. Please open a project in the browser.' });
                return;
            }

            const match = flowTab.url.match(/\/project\/([a-zA-Z0-9_-]+)/);
            if (!match) {
                sendResponse({ ok: false, error: 'Current Google Flow tab is not inside a project.' });
                return;
            }

            const projectId = match[1];

            // Set in session
            sessionData.projectId = projectId;
            // Persist to local storage so it survives SW restart
            await chrome.storage.local.set({ komfySingleProjectId: projectId });
            await chrome.storage.session.set({ komfyProjectId: projectId });
            console.log('[Komfy] ✅ USE_CURRENT_PROJECT: set projectId =', projectId.substring(0, 16) + '...', 'from tab', flowTab.url);
            
            // Sync to proxy
            await sendToProxy().catch(() => {});
            
            // Return updated state
            chrome.storage.local.get(['komfyProjectMap'], (stored) => {
                let pName = _resolveProjectName(stored.komfyProjectMap);
                if (!pName && flowTab.title) {
                    pName = flowTab.title.replace(' - Google Flow', '').replace('Google Flow', '').trim();
                    if (!pName) pName = `Project ${projectId.substring(0, 6)}`;
                }

                sendResponse(Object.assign({}, sessionData, { projectName: pName, ok: true }));
            });
        }).catch(err => {
            console.warn('[Komfy] USE_CURRENT_PROJECT failed:', err);
            sendResponse({ ok: false, error: String(err) });
        });
        return true;
    }
    if (message.action === 'PIN_CHATGPT_TAB') {
        chrome.tabs.query({}, (tabs) => {
            const gptTab = tabs.find(t => t.url && t.url.includes('chatgpt.com'));
            if (gptTab) {
                // Đã có tab -> focus tab đó
                sessionData.chatgptSession = { tabId: gptTab.id };
                chrome.tabs.update(gptTab.id, { active: true });
                chrome.windows.update(gptTab.windowId, { focused: true });
                sendResponse({ ok: true, tabId: gptTab.id, msg: 'Switched to existing ChatGPT tab' });
            } else {
                // Chưa có tab -> mở tab mới
                chrome.tabs.create({ url: 'https://chatgpt.com' }, (newTab) => {
                    sessionData.chatgptSession = { tabId: newTab.id };
                    sendResponse({ ok: true, tabId: newTab.id, msg: 'Opened new ChatGPT tab' });
                });
            }
        });
        return true;
    }
    if (message.action === 'PIN_GROK_TAB') {
        chrome.tabs.query({}, (tabs) => {
            const grokTab = tabs.find(t => t.url && t.url.includes('grok.com'));
            if (grokTab) {
                // Đã có tab -> focus tab đó
                sessionData.grokSession = { tabId: grokTab.id };
                chrome.tabs.update(grokTab.id, { active: true });
                chrome.windows.update(grokTab.windowId, { focused: true });
                sendResponse({ ok: true, tabId: grokTab.id, msg: 'Switched to existing Grok tab' });
            } else {
                // Chưa có tab -> mở tab mới
                chrome.tabs.create({ url: 'https://grok.com/imagine' }, (newTab) => {
                    sessionData.grokSession = { tabId: newTab.id };
                    sendResponse({ ok: true, tabId: newTab.id, msg: 'Opened new Grok tab' });
                });
            }
        });
        return true;
    }
    if (message.action === 'CACHE_RECAPTCHA_TOKEN') {
        sessionData.cachedRecaptchaToken = message.token;
        sessionData.cachedRecaptchaAt = Date.now();
        console.log('[Komfy background] Organic reCAPTCHA token successfully cached in service worker memory.');
    }
    if (message.action === 'CACHE_IMAGE_GEN_TOKEN') {
        sessionData.cachedImageGenToken = message.token;
        sessionData.cachedImageGenAt = Date.now();
        console.log('[Komfy background] ★ Organic image_generation reCAPTCHA token cached (dual-action).');
    }
    if (message.action === 'DEBUG_LOG') {
        console.log('[Komfy Content]', message.msg);
        fetch('http://127.0.0.1:3120/debug/log', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg: message.msg })
        }).catch(() => { });
    }
    if (message.action === 'UI_RESULT') {
        const cb = uiCallbacks.get(message.requestId);
        if (cb) { uiCallbacks.delete(message.requestId); cb(message); }
    }
});

// Da duoc dinh nghia o dau file
// const PROXY_URL = 'http://127.0.0.1:3120/api/internal/update-session';
// const PROXY_EXECUTE_URL = 'http://127.0.0.1:3120/api/internal/execute-request';


// =========================================================
// Bat URL media bang webRequest
//
// Vi sao khong dung interceptor fetch/XHR: the <video> tai file bang bo tai
// media NATIVE cua trinh duyet, khong di qua window.fetch cung khong qua
// XMLHttpRequest. Nen hook hai thu do khong bao gio thay URL video — dung nhu
// log da chung minh: nguoi dung bam play, VIDEO_URL_CAPTURED = 0.
//
// webRequest thi thay tat ca, ke ca resourceType 'media', va thay o MOI frame
// (content script hien khong bat all_frames nen khong voi toi iframe).
// =========================================================
const capturedMediaUrls = [];
const CAPTURED_MAX = 60;

chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
        const u = details.url || '';
        if (u.includes('gstatic.com') || u.includes('/website/flow/')) return;
        /* Loc theo HOST la cai bay: lan truoc chi nghe 2 host doan mo va bat
         * duoc 0 URL. Gio nghe MOI url nhung chi giu thu that su la media —
         * resourceType 'media' (the <video>/<audio>) hoac duong dan co mui
         * video. Nho vay log se noi ra Flow phuc vu video tu host nao. */
        const looksVideo = details.type === 'media'
            || /\.mp4|videoplayback|\/video\/|encodedVideo/i.test(u);
        if (!looksVideo) return;
        capturedMediaUrls.push({ url: u, at: Date.now(), type: details.type });
        if (capturedMediaUrls.length > CAPTURED_MAX) capturedMediaUrls.shift();
        // Bao ra log de con biet URL that co hinh dang the nao
        fetch('http://127.0.0.1:3120/debug/log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msg: '[MEDIA_URL_CAPTURED] type=' + details.type + ' | ' + u.substring(0, 400) }),
        }).catch(() => {});
    },
    {
        urls: ['<all_urls>'],
        types: ['media', 'xmlhttprequest', 'other', 'object', 'sub_frame'],
    }
);

console.log('[Komfy] ✅ MEDIA capture listener installed (all_urls, media-like only)');

/** URL da bat duoc cho mot mediaId — chi nhan khi URL that su chua id do. */
function findCapturedUrlFor(rawId) {
    if (!rawId) return null;
    for (let i = capturedMediaUrls.length - 1; i >= 0; i--) {
        if (capturedMediaUrls[i].url.includes(rawId)) return capturedMediaUrls[i].url;
    }
    return null;
}
