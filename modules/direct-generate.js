// direct-generate.js — Thin Shell (Phase 2B)
// ★ Core IP (generateImage, generateVideo, uploadImage, pollVideoStatus)
//   đã chuyển sang Electron FlowBroker (_handleFlowAction).
// Extension chỉ giữ lại:
//   - getFreshRecaptchaToken() — PHẢI chạy trong Chrome page context
//   - downloadImageData()      — download kết quả về local
//   - Entry functions         — orchestrate + delegate sang Electron

// ============================================================
// SECTION 1: Constants
// ============================================================

const FLOW_API_BASE = 'https://aisandbox-pa.googleapis.com/v1';
const RECAPTCHA_SITE_KEY = '6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV';
const VIDEO_POLL_MAX_MS    = 15 * 60 * 1000;
const VIDEO_POLL_INTERVAL_MS = 11000;
const VIDEO_POLL_JITTER_MS   = 3000;

// ============================================================
// SECTION 2: reCAPTCHA (MUST stay in Extension — Chrome page context)
// ============================================================

async function triggerUserActivation(tabId) {
    try {
        await chrome.debugger.attach({ tabId }, '1.3');
        // Simulate mouse movement to look natural
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 100, y: 100 });
        await new Promise(r => setTimeout(r, 50));
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
        await new Promise(r => setTimeout(r, 50));
        // Click at 300, 300
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 300, button: 'left', clickCount: 1 });
        await new Promise(r => setTimeout(r, 50));
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 300, button: 'left', clickCount: 1 });
        await new Promise(r => setTimeout(r, 100));
        await chrome.debugger.detach({ tabId });
        console.log('[Komfy reCAPTCHA] Simulated user activation click via CDP');
    } catch (e) {
        console.warn('[Komfy reCAPTCHA] CDP activation warning (likely already attached):', e.message);
        // If already attached, try to send command directly without attach
        try {
            await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 100, y: 100 });
            await new Promise(r => setTimeout(r, 50));
            await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
            await new Promise(r => setTimeout(r, 50));
            await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 300, button: 'left', clickCount: 1 });
            await new Promise(r => setTimeout(r, 50));
            await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 300, button: 'left', clickCount: 1 });
            console.log('[Komfy reCAPTCHA] Sent click directly (already attached)');
        } catch (e2) {
            console.warn('[Komfy reCAPTCHA] Direct CDP click failed:', e2.message);
        }
    }
}

async function getFreshRecaptchaToken(tabId, action) {
    try {
        const isImageGen = (action === 'image_generation');

        // ★ Strategy 0: Check background-cached token with MATCHING action.
        // For image_generation: use the dedicated dual-action cache (cachedImageGenToken).
        // For other actions: use the normal organic cache (cachedRecaptchaToken, action=video_generation).
        if (isImageGen && sessionData.cachedImageGenToken) {
            const age = Date.now() - (sessionData.cachedImageGenAt || 0);
            if (age < 110000) {
                const token = sessionData.cachedImageGenToken;
                sessionData.cachedImageGenToken = null;
                sessionData.cachedImageGenAt = 0;
                const msg = `[Komfy Direct] reCAPTCHA token (source: image-gen-bg-cache, age: ${Math.round(age/1000)}s)`;
                console.log(msg);
                fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg }) }).catch(() => {});
                return token;
            } else {
                console.warn('[Komfy Direct] image_gen bg-cached token too old:', Math.round(age/1000) + 's - discarding');
                sessionData.cachedImageGenToken = null;
                sessionData.cachedImageGenAt = 0;
            }
        } else if (!isImageGen && sessionData.cachedRecaptchaToken) {
            const age = Date.now() - (sessionData.cachedRecaptchaAt || 0);
            if (age < 110000) {
                const token = sessionData.cachedRecaptchaToken;
                sessionData.cachedRecaptchaToken = null;
                sessionData.cachedRecaptchaAt = 0;
                const msg = `[Komfy Direct] reCAPTCHA token (source: bg-cached, age: ${Math.round(age/1000)}s)`;
                console.log(msg);
                fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg }) }).catch(() => {});
                return token;
            } else {
                console.warn('[Komfy Direct] bg-cached token too old:', Math.round(age/1000) + 's - discarding');
                sessionData.cachedRecaptchaToken = null;
                sessionData.cachedRecaptchaAt = 0;
            }
        } else if (isImageGen) {
            console.log('[Komfy Direct] image_generation: no dedicated token cached');
        }

        // ★ Strategy 0b: For image_generation, also try the organic video_generation token.
        if (isImageGen && sessionData.cachedRecaptchaToken) {
            const age = Date.now() - (sessionData.cachedRecaptchaAt || 0);
            if (age < 110000) {
                const token = sessionData.cachedRecaptchaToken;
                sessionData.cachedRecaptchaToken = null;
                sessionData.cachedRecaptchaAt = 0;
                const msg = `[Komfy Direct] reCAPTCHA token (source: organic-video-gen-fallback, age: ${Math.round(age/1000)}s)`;
                console.log(msg);
                fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg }) }).catch(() => {});
                return token;
            } else {
                console.log('[Komfy Direct] organic video_gen token too old for image_gen fallback:', Math.round(age/1000) + 's');
                sessionData.cachedRecaptchaToken = null;
                sessionData.cachedRecaptchaAt = 0;
            }
        }

        // ★ For image_generation: DO NOT use programmatic execute() or CDP simulation.
        // Sending a low-score programmatic token causes 403 "reCAPTCHA evaluation failed".
        // (Đã kiểm chứng live 2026-07: token từ content-script execute() — kể cả kèm
        //  user-activation — vẫn bị 403. Chỉ token từ submit React-UI thật mới được chấp nhận.)
        // It is BETTER to send NO token (omit recaptchaContext) and let Google evaluate
        // the request using cookies/bearer alone.
        if (isImageGen) {
            console.log('[Komfy Direct] image_generation: no organic token available — will call API without recaptchaContext (cookies/bearer only)');
            return null;
        }

        // ── Below strategies are for NON-image actions only (video_generation etc.) ──

        // ★ Strategy 1.5: Ask content script (MAIN world) to call execute() from its own context.
        // This is better than chrome.scripting.executeScript because the content script is a
        // persistent script context (running since document_start), not a one-shot injection.
        // reCAPTCHA scores persistent script contexts higher than anonymous injections.
        try {
            const csResult = await Promise.race([
                chrome.tabs.sendMessage(tabId, { action: 'REQUEST_RECAPTCHA_TOKEN', action_type: action }),
                new Promise(resolve => setTimeout(() => resolve(null), 11000))
            ]);
            if (csResult?.token) {
                const msg = `[Komfy Direct] reCAPTCHA token (source: content-script-${csResult.source || 'execute'})`;
                console.log(msg);
                fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg }) }).catch(() => {});
                return csResult.token;
            }
            if (csResult?.error) {
                console.log('[Komfy Direct] Content script token error:', csResult.error, '→ falling back to scripting');
            }
        } catch (csErr) {
            console.log('[Komfy Direct] Content script token unavailable:', csErr.message, '→ falling back to scripting');
        }

        const results = await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            func: async (siteKey, actionName) => {
                const errors = [];

                // For non-image actions: use the normal cached token
                if (window.__komfy_cachedRecaptchaToken__) {
                    const age = Date.now() - (window.__komfy_cachedRecaptchaAt__ || 0);
                    if (age < 110000) {
                        return { token: window.__komfy_cachedRecaptchaToken__, source: 'cached' };
                    } else {
                        errors.push('Strategy 1: Cached token too old: ' + Math.round(age/1000) + 's');
                    }
                } else {
                    errors.push('Strategy 1: No cached token available on window');
                }

                // ★ Strategy 2: Direct execute (programmatic fallback)
                if (window.grecaptcha?.enterprise?.execute) {
                    try {
                        window.__komfy_skip_cache__ = true;
                        const token = await window.grecaptcha.enterprise.execute(siteKey, { action: actionName });
                        window.__komfy_skip_cache__ = false;
                        if (token) return { token, source: 'direct-execute' };
                    } catch (e) {
                        window.__komfy_skip_cache__ = false;
                        errors.push('Strategy 2 error: ' + e.message);
                    }
                } else {
                    errors.push('Strategy 2: grecaptcha.enterprise not available');
                }

                // ★ Strategy 3: Wait for grecaptcha to load
                if (!window.grecaptcha?.enterprise?.execute) {
                    for (let i = 0; i < 10; i++) {
                        await new Promise(r => setTimeout(r, 500));
                        if (window.grecaptcha?.enterprise?.execute) {
                            try {
                                window.__komfy_skip_cache__ = true;
                                const token = await window.grecaptcha.enterprise.execute(siteKey, { action: actionName });
                                window.__komfy_skip_cache__ = false;
                                if (token) return { token, source: 'delayed-execute' };
                            } catch (e) {
                                window.__komfy_skip_cache__ = false;
                                errors.push('Strategy 3 error attempt ' + i + ': ' + e.message);
                                break;
                            }
                        }
                    }
                    errors.push('Strategy 3: grecaptcha still not available after 5s');
                }

                return { token: null, errors };
            },
            args: [RECAPTCHA_SITE_KEY, action],
        });
        const result = results?.[0]?.result;
        if (result?.token) {
            const msg = `[Komfy Direct] reCAPTCHA token obtained (source: ${result.source})`;
            console.log(msg);
            fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg }) }).catch(() => {});
            return result.token;
        }
        if (result?.errors) {
            const msg = `[Komfy Direct] reCAPTCHA token failed. Errors: ${JSON.stringify(result.errors)}`;
            console.warn(msg);
            fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg }) }).catch(() => {});
        }
        return null;
    } catch (e) {
        const msg = `[Komfy Direct] reCAPTCHA error: ${e.message}`;
        console.warn(msg);
        fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg }) }).catch(() => {});
        return null;
    }
}

async function refreshRecaptcha(tabId, action) {
    const token = await getFreshRecaptchaToken(tabId, action);
    // DO NOT overwrite sessionData.xbv with the recaptcha token.
    // sessionData.xbv holds the short x-browser-validation header captured from the page.
    return token;
}

// ============================================================
// SECTION 3: Download Helpers (MUST stay — chrome.scripting for signed URLs)
// ============================================================

async function downloadSignedUrl(tabId, signedUrl) {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (url) => {
            try {
                const r = await fetch(url);
                if (!r.ok) return { error: 'HTTP ' + r.status };
                const buf = await r.arrayBuffer();
                const u8 = new Uint8Array(buf);
                let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
                return { base64: btoa(s), mimeType: r.headers.get('content-type') || 'image/jpeg', size: buf.byteLength };
            } catch (e) { return { error: e.message }; }
        },
        args: [signedUrl],
    });
    return results?.[0]?.result || { error: 'No script result' };
}

async function downloadImageData(tabId, parsedBody) {
    if (parsedBody?.method === 'direct-api-url' && parsedBody?.imageUrl) {
        const dlResult = await downloadSignedUrl(tabId, parsedBody.imageUrl);
        if (dlResult?.base64) {
            return { ok: true, body: JSON.stringify({ base64: dlResult.base64, mimeType: dlResult.mimeType || 'image/jpeg', size: dlResult.size || 0, method: 'direct-api' }) };
        }
        // Fallback: Service Worker fetch
        try {
            const swRes = await fetch(parsedBody.imageUrl);
            if (swRes.ok) {
                const buf = await swRes.arrayBuffer();
                const u8 = new Uint8Array(buf);
                let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
                return { ok: true, body: JSON.stringify({ base64: btoa(s), mimeType: swRes.headers.get('content-type') || 'image/jpeg', size: buf.byteLength, method: 'direct-api' }) };
            }
        } catch (_) {}
        throw new Error('DIRECT_API_DOWNLOAD_FAILED:signed-url');
    }
    return null;
}

// ============================================================
// SECTION 4: Model & Aspect Ratio Mapping (config-driven)
// ============================================================

function mapImageModelKey(modelName, cfg) {
    const lower = (modelName || '').toLowerCase();
    const map = cfg?.imageModels || {};
    // Sort by key length desc so longest match wins (e.g. "nano banana pro" before "pro")
    const keys = Object.keys(map).sort((a, b) => b.length - a.length);
    for (const key of keys) {
        if (lower.includes(key)) return map[key];
    }
    return 'NARWHAL'; // default: Nano Banana 2
}

function mapImageAspectRatio(ratio, cfg) {
    const r = (ratio || '').toLowerCase().replace(/\s/g, '');
    const map = cfg?.imageAspectRatios || {};
    for (const [key, val] of Object.entries(map)) {
        if (r === key) return val;
    }
    if (r.includes('LANDSCAPE') || r.includes('PORTRAIT') || r.includes('SQUARE')) return ratio;
    return 'IMAGE_ASPECT_RATIO_LANDSCAPE';
}

function toR2VModelKey(modelKey) {
    if (!modelKey) return modelKey;
    let mk = modelKey.replace('t2v', 'r2v');
    if (mk.startsWith('veo_3_1_r2v_')) {
        return 'veo_3_1_r2v_lite';
    }
    if (!mk.includes('_ultra') && !mk.includes('lite')) mk += '_ultra';
    return mk;
}

function toT2VModelKey(modelKey) {
    if (!modelKey) return modelKey;
    return modelKey.replace('r2v', 't2v');
}

// ============================================================
// SECTION 5: IMAGE GENERATION — Direct API (no Electron roundtrip)
// ============================================================

async function _callGenerateImageAPI({ tabId, projectId, prompt, imageModelName, imageAspectRatio, referenceIds, seed, recaptchaToken }) {
    // reCAPTCHA token is NOT sent for batchGenerateImages — bearerToken alone is sufficient.
    // Sending a low-score token (from programmatic execute()) causes 403 "reCAPTCHA evaluation failed".
    const freshToken = recaptchaToken || null;

    const clientCtx = {
        recaptchaContext: freshToken ? { token: freshToken, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' } : undefined,
        projectId,
        tool: 'PINHOLE',
        sessionId: ';' + Date.now(),
    };

    const innerClientCtx = {
        recaptchaContext: freshToken ? { token: freshToken, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' } : undefined,
        projectId,
        tool: 'PINHOLE',
        sessionId: clientCtx.sessionId,
    };

    const requestItem = {
        clientContext: innerClientCtx,
        imageModelName: imageModelName || 'NARWHAL',
        imageAspectRatio: imageAspectRatio || 'IMAGE_ASPECT_RATIO_LANDSCAPE',
        structuredPrompt: { parts: [{ text: prompt }] },
        seed: seed || Math.floor(Math.random() * 1000000),
        imageInputs: [],
    };

    if (referenceIds && referenceIds.length > 0) {
        requestItem.imageInputs = referenceIds.map(mId => ({
            imageInputType: 'IMAGE_INPUT_TYPE_REFERENCE',
            name: mId,
        }));
        console.log('[Komfy Direct] imageInputs refs:', referenceIds);
    }

    const apiBody = {
        clientContext: clientCtx,
        mediaGenerationContext: { batchId: (crypto.randomUUID ? crypto.randomUUID() : (Math.random().toString(36).slice(2) + Date.now())) },
        useNewMedia: true,
        requests: [requestItem],
    };

    const genUrl = `${FLOW_API_BASE}/projects/${projectId}/flowMedia:batchGenerateImages`;
    console.log('[Komfy Direct] → batchGenerateImages | model:', imageModelName, '| aspect:', imageAspectRatio, '| refs:', (referenceIds||[]).length);

    // ★ Inject fetch vào page context — dùng bearer token trong header (Google API không dùng cookies)
    const bearer = sessionData.bearerToken;
    if (!bearer) throw new Error('DIRECT_API_NO_TOKEN');
    console.log('[Komfy Direct] Bearer token length:', bearer.length);

    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (url, body, token) => {
            try {
                const res = await fetch(url, {
                    method: 'POST',
                    credentials: 'include', // <--- REQUIRED for cross-service mediaId permission checks on Node 2
                    headers: {
                        'authorization': token,
                        'content-type': 'application/json',
                    },
                    body: JSON.stringify(body),
                });
                const text = await res.text();
                return { ok: res.ok, status: res.status, text };
            } catch (e) {
                return { ok: false, status: 0, text: e.message };
            }
        },
        args: [genUrl, apiBody, bearer],
    });

    const pageResult = results?.[0]?.result;
    if (!pageResult?.ok) {
        throw new Error(`DIRECT_API_FAILED:${pageResult?.status || 0}:${(pageResult?.text || '').substring(0, 200)}`);
    }

    let genData;
    try { genData = JSON.parse(pageResult.text); } catch(e) {
        throw new Error('DIRECT_API_FAILED:parse-error');
    }

    // media[0].name = mediaId (dùng cho imageInputs reference)
    // media[0].workflowId = workflowId (thêm vào data URL để debug)
    const mediaItem = genData?.media?.[0];
    const returnedMediaId   = mediaItem?.name || null;
    const returnedWorkflowId = mediaItem?.workflowId || genData?.workflows?.[0]?.name || null;
    console.log(`[Komfy Direct] generateImage ✅ mediaId:${returnedMediaId} workflowId:${returnedWorkflowId}`);

    return { genData, mediaItem, returnedMediaId, returnedWorkflowId };
}

async function _callGenerateVideoAPI({ tabId, projectId, apiBody, endpoint, bearerToken, xbvToken, urlOverride }) {
    const FLOW_API = 'https://aisandbox-pa.googleapis.com/v1';
    const ep = endpoint.replace(/^\/video:/, '');
    // urlOverride: dùng cho endpoint project-scoped (vd Omni reference) — legacy /v1/video: không có field referenceVideos/referenceImages
    const videoUrl = urlOverride || `${FLOW_API}/video:${ep}`;

    console.log(`[Komfy Direct] Calling video API in page context: ${ep} | url: ${videoUrl}`);

    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (url, body, token, xbv) => {
            const makeRequest = async (includeXbv, includeAuth, credMode) => {
                const headers = {
                    'content-type': 'application/json',
                };
                if (includeAuth && token) {
                    headers['authorization'] = token;
                }
                if (includeXbv && xbv) {
                    headers['x-browser-validation'] = xbv;
                }
                const res = await fetch(url, {
                    method: 'POST',
                    credentials: credMode || 'include',
                    headers,
                    body: typeof body === 'string' ? body : JSON.stringify(body),
                });
                const text = await res.text();
                return { ok: res.ok, status: res.status, text };
            };

            // Fallback ladder. credentials:'include' là chuẩn (cookie-based, hoạt động cho global/edit/T2V).
            // Một số endpoint project-scoped (vd Omni /locations/) trả CORS Access-Control-Allow-Origin:*
            // → 'include' bị browser block ("Failed to fetch"). Khi đó thử lại với credentials:'omit'
            // (chỉ dùng Bearer token, không gửi cookie) để qua CORS.
            const attempts = [
                [true,  true,  'include'],
                [false, true,  'include'],
                [false, false, 'include'],
                [false, true,  'omit'],   // Bearer-only, no cookies → bypass CORS '*' + credentials block
                [false, false, 'omit'],
            ];
            let lastErr = null;
            for (const [xbvOn, authOn, credMode] of attempts) {
                try {
                    return await makeRequest(xbvOn, authOn, credMode);
                } catch (e) {
                    lastErr = e;
                    console.warn(`[Komfy Page Context] Fetch failed (xbv:${xbvOn} auth:${authOn} cred:${credMode}) → ${e.message}, trying next...`);
                }
            }
            console.error('[Komfy Page Context] Fetch failed completely:', lastErr);
            window.postMessage({
                type: 'KOMFY_DEBUG',
                msg: `Page context fetch failed completely to ${url.substring(url.lastIndexOf('/'))}: Name: ${lastErr?.name} | Message: ${lastErr?.message} | Stack: ${lastErr?.stack}`
            }, '*');
            return { ok: false, status: 0, text: (lastErr?.name || 'Error') + ': ' + (lastErr?.message || 'unknown') };
        },
        args: [videoUrl, apiBody, bearerToken, xbvToken],
    });

    const pageResult = results?.[0]?.result;
    if (!pageResult) {
        return { ok: false, status: 0, text: 'No script execution result' };
    }
    return pageResult;
}

async function _downloadImageFromUrl(url, mediaId, workflowId) {
    try {
        const r = await fetch(url, { redirect: 'follow' });
        if (!r.ok) return null;
        const buf = await r.arrayBuffer();
        const u8 = new Uint8Array(buf);
        let b = ''; const C = 8192;
        for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
        const ct = r.headers.get('content-type') || 'image/jpeg';
        return { ok: true, body: JSON.stringify({ base64: btoa(b), mediaId, workflowId, mimeType: ct, method: 'direct-ext-url' }) };
    } catch (e) {
        console.warn('[Komfy Direct] URL download failed:', e.message);
        return null;
    }
}

async function directGenerateImage(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    const prompt = body.prompt || body.textInput?.structuredPrompt?.parts?.[0]?.text || 'A beautiful image';
    const aspectRatio = body.aspectRatio || '16:9';
    const modelName = body.modelName || 'Nano Banana 2';
    const cfg = await loadFlowConfig();

    console.log('[Komfy Direct] Image | model:', modelName, '| aspect:', aspectRatio, '| prompt:', prompt.substring(0, 40));

    let imageModelName = mapImageModelKey(modelName, cfg);
    const imageAspectRatio = mapImageAspectRatio(aspectRatio, cfg);
    const projectId = sessionData.projectId;
    if (!projectId) throw new Error('DIRECT_API_NO_PROJECT');

    // Ensure Flow tab open (needed for scripting injection + image download)
    const tab = await ensureFlowTab(false, body.projectName);
    let referenceIds = body.referenceMediaIds || [];

    // ★ NOTE: GEM_PIX_2 (Nano Banana Pro) works correctly with IMAGE_INPUT_TYPE_REFERENCE.
    // Do NOT auto-upgrade to NARWHAL — confirmed by working payload showing GEM_PIX_2 + refs succeeds.
    // The upload below (body.imageInputs) already handles fresh media IDs regardless of model.

    // ★ GOOGLE LABS BUG BYPASS: NARWHAL throws 500 Internal Error if `mediaId` is a generated image.
    // We MUST upload the images directly instead of recycling the `mediaId` from Node 1.
    const customImages = body.imageInputs || [];
    if (customImages.length > 0) {
        console.log('[Komfy Direct] Uploading', customImages.length, 'reference images to bypass 500 error...');
        referenceIds = []; // Discard the generated mediaIds from earlier nodes
        for (let i = 0; i < customImages.length; i++) {
            try {
                const b64 = customImages[i].split(',')[1];
                if (!b64) continue;
                const r = await callFlowAction('uploadImage', {
                    projectId,
                    imageBytes: b64,
                    mimeType: 'image/jpeg',
                    fileName: 'zero_upload_bypass_' + i + '.jpg',
                    isHidden: false
                });
                if (r?.ok && r?.mediaId) {
                    referenceIds.push(r.mediaId);
                }
            } catch(e) {
                console.warn('[Komfy Direct] Upload Custom Image Failed:', e);
            }
        }
    }

    // Fetch reCAPTCHA token for image generation
    await humanDelay(1000, 2500);
    let recaptchaToken = await refreshRecaptcha(tab.id, 'image_generation');
    if (!recaptchaToken) {
        console.warn('[Komfy Direct] reCAPTCHA token NULL on first attempt for image_generation → retrying after 2s...');
        await humanDelay(2000, 3000);
        recaptchaToken = await refreshRecaptcha(tab.id, 'image_generation');
        if (!recaptchaToken) {
            console.warn('[Komfy Direct] reCAPTCHA token STILL NULL after retry — proceeding without token');
        }
    }
    await humanDelay(300, 800);

    // ★ Gọi thẳng Google API từ page context của tab Flow (không qua Electron)
    try {
        const { mediaItem, returnedMediaId, returnedWorkflowId } = await _callGenerateImageAPI({
            tabId: tab.id, projectId, prompt, imageModelName, imageAspectRatio,
            referenceIds, seed: Math.floor(Math.random() * 1000000),
            recaptchaToken
        });

        // Attempt 1: image bytes inline
        if (mediaItem?.image) {
            const img = mediaItem.image;
            const imageBytes = img.imageBytes || img.encodedImage || img.bytesBase64Encoded;
            if (imageBytes) {
                return { ok: true, body: JSON.stringify({ base64: imageBytes, mediaId: returnedMediaId, workflowId: returnedWorkflowId, mimeType: img.mimeType || 'image/png', method: 'direct-ext' }) };
            }
            // Attempt 2: download from fifeUrl
            const fifeUrl = img.generatedImage?.fifeUrl || img.uri || img.url;
            if (fifeUrl) {
                const dl = await _downloadImageFromUrl(fifeUrl, returnedMediaId, returnedWorkflowId);
                if (dl) return dl;
            }
        }

        // Attempt 3: mediaId only → download via Extension blob strategy
        if (returnedMediaId) {
            const downloaded = await downloadImageData(tab.id, { method: 'direct-api-media', imageUrl: null, mediaId: returnedMediaId });
            if (downloaded) {
                try {
                    const bodyObj = JSON.parse(downloaded.body);
                    if (returnedMediaId)   bodyObj.mediaId   = returnedMediaId;
                    if (returnedWorkflowId) bodyObj.workflowId = returnedWorkflowId;
                    downloaded.body = JSON.stringify(bodyObj);
                } catch (_) {}
                return downloaded;
            }
            // Last resort: return mediaId only and let Electron proxy handle download
            return { ok: true, body: JSON.stringify({ mediaId: returnedMediaId, workflowId: returnedWorkflowId, method: 'direct-ext-id' }) };
        }

        throw new Error('DIRECT_API_FAILED:no-media-in-response');
    } catch (err) {
        const errMsg = err.message || '';
        // Retry without refs on 400/404
        if ((errMsg.includes(':400:') || errMsg.includes(':404:')) && referenceIds.length > 0) {
            console.warn('[Komfy Direct] Stale refs → retry without refs');
            const { mediaItem: m2, returnedMediaId: mId2, returnedWorkflowId: wfId2 } = await _callGenerateImageAPI({
                tabId: tab.id, projectId, prompt, imageModelName, imageAspectRatio,
                referenceIds: [], seed: Math.floor(Math.random() * 1000000),
                recaptchaToken
            });
            if (m2?.image) {
                const img2 = m2.image;
                const ib2 = img2.imageBytes || img2.encodedImage || img2.bytesBase64Encoded;
                if (ib2) return { ok: true, body: JSON.stringify({ base64: ib2, mediaId: mId2, workflowId: wfId2, mimeType: img2.mimeType || 'image/png', method: 'direct-ext-retry' }) };
                const fife2 = img2.generatedImage?.fifeUrl || img2.uri;
                if (fife2) { const d2 = await _downloadImageFromUrl(fife2, mId2, wfId2); if (d2) return d2; }
            }
            if (mId2) return { ok: true, body: JSON.stringify({ mediaId: mId2, workflowId: wfId2, method: 'direct-ext-retry-id' }) };
        }
        // Final fallback: UI CDP
        throw err;
    }
}

async function _processImageResult(result, tabId) {
    return { ok: false, error: 'Unknown image result format' };
}

// ============================================================
// SECTION 6: VIDEO GENERATION — Delegate to Electron
// ============================================================

function buildVideoApiBody(body, projectId, recaptchaToken, shadowData) {
    if (body.rawPayload) {
        console.log('[Komfy Direct] Using rawPayload in buildVideoApiBody');
        const payload = JSON.parse(JSON.stringify(body.rawPayload));
        if (payload.clientContext && payload.clientContext.recaptchaContext) {
            payload.clientContext.recaptchaContext.token = recaptchaToken || '';
        }
        return payload;
    }
    const prompt = body.requests?.[0]?.textInput?.structuredPrompt?.parts?.[0]?.text
        || (typeof body.prompt === 'string' ? body.prompt : 'A beautiful scene');
    const aspectRatio = body.requests?.[0]?.aspectRatio || body.uiAspectRatio || 'VIDEO_ASPECT_RATIO_LANDSCAPE';
    let videoModelKey = body.requests?.[0]?.videoModelKey || "veo_3_1_t2v_fast_ultra";
    
    // Auto-clean model key (defense-in-depth against old React app versions)
    // Uses global replace + cleanup to avoid mangling valid keys like 'veo_3_1_interpolation_lite'
    videoModelKey = videoModelKey
        .replace(/_landscape_/g, '_')
        .replace(/_portrait_/g, '_')
        .replace(/__+/g, '_')
        .replace(/_$/, '');

    let apiBody;

    if (shadowData && shadowData.requests && shadowData.requests[0]) {
        console.log('[Komfy Shadow] Using shadowed JSON payload template!');
        apiBody = JSON.parse(JSON.stringify(shadowData)); // Deep clone
        
        verifyAndInjectShadowContext(apiBody, projectId, recaptchaToken, aspectRatio, videoModelKey, prompt, body.requests?.[0]?.seed);
    } else {
        // Fallback to our hardcoded known template
        apiBody = {
            mediaGenerationContext: { batchId: crypto.randomUUID ? crypto.randomUUID() : (Math.random().toString(36).substring(2) + Date.now().toString(36)) },
            clientContext: {
                projectId,
                tool: 'PINHOLE',
                userPaygateTier: 'PAYGATE_TIER_TWO',
                sessionId: ';' + Date.now(),
                recaptchaContext: { token: recaptchaToken || '', applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' },
            },
            requests: [{
                aspectRatio,
                seed: body.requests?.[0]?.seed || Math.floor(Math.random() * 100000),
                textInput: { structuredPrompt: { parts: [{ text: prompt }] } },
                videoModelKey,
                metadata: {},
            }],
            useV2ModelConfig: true,
        };
    }

    if (body.requests?.[0]?.startImage) {
        const sc = body.requests[0].startImage.cropCoordinates;
        const startImgData = { mediaId: body.requests[0].startImage.mediaId || body.requests[0].startImage };
        // Only include cropCoordinates if they represent a real (non-identity) crop.
        // Identity crop {0,0,1,1} on batchAsyncGenerateVideoStartImage causes HTTP 500.
        // Confirmed by golden manual payload which has NO cropCoordinates field.
        const isIdentityCrop = !sc || (Number(sc.top) === 0 && Number(sc.left) === 0 && Number(sc.bottom) === 1 && Number(sc.right) === 1);
        if (!isIdentityCrop) {
            startImgData.cropCoordinates = sc;
        }
        apiBody.requests[0].startImage = startImgData;
    } else if (apiBody.requests?.[0]?.startImage) {
        delete apiBody.requests[0].startImage;
    }

    if (body.requests?.[0]?.endImage) {
        const ec = body.requests[0].endImage.cropCoordinates;
        const endImgData = { mediaId: body.requests[0].endImage.mediaId || body.requests[0].endImage };
        const isIdentityEndCrop = !ec || (Number(ec.top) === 0 && Number(ec.left) === 0 && Number(ec.bottom) === 1 && Number(ec.right) === 1);
        if (!isIdentityEndCrop) {
            endImgData.cropCoordinates = ec;
        }
        apiBody.requests[0].endImage = endImgData;
    } else if (apiBody.requests?.[0]?.endImage) {
        delete apiBody.requests[0].endImage;
    }

    if (apiBody.requests?.[0]) {
        apiBody.requests[0].metadata = {};
    }

    // flowVoice is a UI-only field — remove from apiBody if it leaked in.
    // The actual referenceAudio injection from body.flowVoice happens in the endpoint
    // dispatch block below (inside if (!body.rawPayload) → else branch).
    if (apiBody.flowVoice !== undefined) {
        delete apiBody.flowVoice;
    }

    return apiBody;
}

function verifyAndInjectShadowContext(apiBody, projectId, recaptchaToken, aspectRatio, videoModelKey, prompt, seed) {
    apiBody.mediaGenerationContext = apiBody.mediaGenerationContext || {};
    apiBody.mediaGenerationContext.batchId = crypto.randomUUID ? crypto.randomUUID() : (Math.random().toString(36).substring(2) + Date.now().toString(36));
    
    // Ensure useV2ModelConfig is true for newer model APIs except Edit Video
    if (videoModelKey === 'abra_edit') {
        delete apiBody.useV2ModelConfig;
    } else {
        apiBody.useV2ModelConfig = true;
    }

    // Ensure clientContext is fully initialized with paygate tier and sessionId
    apiBody.clientContext = apiBody.clientContext || {};
    apiBody.clientContext.projectId = projectId;
    apiBody.clientContext.tool = apiBody.clientContext.tool || 'PINHOLE';
    apiBody.clientContext.userPaygateTier = 'PAYGATE_TIER_TWO';
    apiBody.clientContext.sessionId = ';' + Date.now();

    if (recaptchaToken) {
        apiBody.clientContext.recaptchaContext = apiBody.clientContext.recaptchaContext || {};
        apiBody.clientContext.recaptchaContext.token = recaptchaToken;
        apiBody.clientContext.recaptchaContext.applicationType = 'RECAPTCHA_APPLICATION_TYPE_WEB';
    }
    
    apiBody.requests[0].aspectRatio = aspectRatio;
    apiBody.requests[0].seed = seed || Math.floor(Math.random() * 100000);
    apiBody.requests[0].videoModelKey = videoModelKey;
    
    if (apiBody.requests[0].textInput?.structuredPrompt?.parts?.[0]) {
        apiBody.requests[0].textInput.structuredPrompt.parts[0].text = prompt;
    }
}

async function directGenerateVideo(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    let endpoint = task.endpoint;
    const prompt = body.requests?.[0]?.textInput?.structuredPrompt?.parts?.[0]?.text
        || (typeof body.prompt === 'string' ? body.prompt : 'A beautiful scene');
    let videoModelKey = body.requests?.[0]?.videoModelKey || null;


    console.log('[Komfy Direct] Video | endpoint:', endpoint, '| model:', videoModelKey, '| prompt:', prompt.substring(0, 40));
    const projectId = sessionData.projectId;
    if (!projectId) throw new Error('DIRECT_API_NO_PROJECT');

    // reCAPTCHA phải lấy từ Chrome tab
    const tab = await ensureFlowTab(false, body.projectName);
    await humanDelay(1000, 2500);
    let recaptchaToken = await refreshRecaptcha(tab.id, 'video_generation');
    // ★ RETRY: nếu token rỗng (rate-limited hoặc timing issue) → chờ 2s + retry
    if (!recaptchaToken) {
        console.warn('[Komfy Direct] reCAPTCHA token NULL on first attempt → retrying after 2s...');
        await humanDelay(2000, 3000);
        recaptchaToken = await refreshRecaptcha(tab.id, 'video_generation');
        if (!recaptchaToken) {
            console.warn('[Komfy Direct] reCAPTCHA token STILL NULL after retry — proceeding without token');
        }
    }
    await humanDelay(300, 800);

    // Read shadow payload if available (Self-Healing Mode)
    let shadowData = null;
    let shadowEndpoint = null;
    try {
        const stored = await chrome.storage.local.get('komfy_shadow_video');
        if (stored?.komfy_shadow_video?.payload) {
            shadowData = stored.komfy_shadow_video.payload;
            shadowEndpoint = stored.komfy_shadow_video.url;
            console.log('[Komfy Shadow] Loaded shadow data from storage', shadowEndpoint);
            console.log('[Komfy Shadow Debug] Stored shadow payload:', JSON.stringify(stored.komfy_shadow_video));
        }
    } catch(e) { console.warn('[Komfy Shadow] Load error:', e); }

    // ★ CRITICAL: Only use shadow if it matches the current endpoint TYPE.
    // Using a T2V shadow as template for I2V requests causes HTTP 500 —
    // T2V shadow may carry T2V-specific internal proto fields that StartImage endpoint rejects.
    // Strategy: if shadow is from T2V but we're doing I2V → discard shadow, use clean template.
    const isI2VRequest = endpoint && (
        endpoint.includes('StartImage') || endpoint.includes('EndImage') || endpoint.includes('StartAndEndImage')
    );
    const shadowIsT2V = shadowEndpoint && shadowEndpoint.includes('batchAsyncGenerateVideoText');
    if (isI2VRequest && shadowIsT2V) {
        console.log('[Komfy Shadow] ⚠️ Discarding T2V shadow for I2V request — using clean hardcoded template to avoid HTTP 500.');
        shadowData = null;
        shadowEndpoint = null;
    }

    let expectedEndpoint = endpoint;
    if (!body.rawPayload) {
        const isOmniModel = videoModelKey?.toLowerCase().includes('omni') || videoModelKey?.startsWith('abra_');
        let processedRefsCount = (body.referenceMediaIds || []).filter(mediaId =>
            mediaId !== body.videoRefMediaId && mediaId !== body.audioRefMediaId
        ).length;
        const imageInputsArray = Array.isArray(body.imageInputs) ? body.imageInputs : [];
        processedRefsCount += imageInputsArray.length;

        const isEditVideoEndpoint = endpoint?.includes('EditVideo') || videoModelKey === 'abra_edit';
        if (processedRefsCount > 0 && !isOmniModel && !isEditVideoEndpoint) {
            expectedEndpoint = '/video:batchAsyncGenerateVideoReferenceImages';
        }
    }

    // ★ STALE SHADOW PREVENTION: If shadowEndpoint doesn't contain current endpoint ep, discard it
    if (shadowEndpoint && expectedEndpoint) {
        const cleanExpected = expectedEndpoint.replace(/^\/video:/, '');
        if (!shadowEndpoint.includes(cleanExpected)) {
            console.log(`[Komfy Shadow] ⚠️ Discarding shadow template because endpoints do not match. Request expected: ${expectedEndpoint}, Shadow: ${shadowEndpoint}`);
            shadowData = null;
            shadowEndpoint = null;
        }
    }

    // ★ AUTO-CROP: Tính crop coordinates chính xác từ ảnh start/end frame
    // khi identity crop {0,0,1,1} bị strip bởi buildVideoApiBody (để tránh HTTP 500).
    // Nếu không có crop thực tế → Google API letterbox ảnh thay vì center-crop.
    const vidAspect = body.requests?.[0]?.aspectRatio || body.uiAspectRatio || 'VIDEO_ASPECT_RATIO_LANDSCAPE';
    const isPortraitVid = vidAspect.includes('PORTRAIT') || vidAspect === '9:16';
    const targetCropRatio = isPortraitVid ? 9 / 16 : 16 / 9;

    if (body.startFrameDataUrl && body.requests?.[0]?.startImage) {
        const sc = body.requests[0].startImage.cropCoordinates;
        const isIdentity = !sc || (Number(sc?.top) === 0 && Number(sc?.left) === 0 && Number(sc?.bottom) === 1 && Number(sc?.right) === 1);
        if (isIdentity && typeof calculateCenterCrop === 'function') {
            try {
                const autoCrop = await calculateCenterCrop(body.startFrameDataUrl, targetCropRatio);
                if (autoCrop && !(autoCrop.top === 0 && autoCrop.left === 0 && autoCrop.bottom === 1 && autoCrop.right === 1)) {
                    body.requests[0].startImage.cropCoordinates = autoCrop;
                    console.log('[Komfy Direct] ★ Auto-crop startImage:', JSON.stringify(autoCrop));
                }
            } catch (e) {
                console.warn('[Komfy Direct] Auto-crop startImage failed:', e.message);
            }
        }
    }

    if (body.endFrameDataUrl && body.requests?.[0]?.endImage) {
        const ec = body.requests[0].endImage.cropCoordinates;
        const isIdentity = !ec || (Number(ec?.top) === 0 && Number(ec?.left) === 0 && Number(ec?.bottom) === 1 && Number(ec?.right) === 1);
        if (isIdentity && typeof calculateCenterCrop === 'function') {
            try {
                const autoCrop = await calculateCenterCrop(body.endFrameDataUrl, targetCropRatio);
                if (autoCrop && !(autoCrop.top === 0 && autoCrop.left === 0 && autoCrop.bottom === 1 && autoCrop.right === 1)) {
                    body.requests[0].endImage.cropCoordinates = autoCrop;
                    console.log('[Komfy Direct] ★ Auto-crop endImage:', JSON.stringify(autoCrop));
                }
            } catch (e) {
                console.warn('[Komfy Direct] Auto-crop endImage failed:', e.message);
            }
        }
    }

    // Build API body (có thể chứa frames, refs) - Injecting Shadow if available
    const apiBody = buildVideoApiBody(body, projectId, recaptchaToken, shadowData);

    // Apply ingredient images (dynamically bypass 500 errors if possible)
    let actualEndpoint = endpoint;
    if (!body.rawPayload) {
        const ingredientImages = body.imageInputs || [];
        const imageInputsArray = Array.isArray(body.imageInputs) ? body.imageInputs : [];
        const isOmniModel = apiBody.requests[0].videoModelKey?.toLowerCase().includes('omni') || apiBody.requests[0].videoModelKey?.startsWith('abra_');
        let processedRefs = (body.referenceMediaIds || []).filter(mediaId => 
            mediaId !== body.videoRefMediaId && mediaId !== body.audioRefMediaId
        );

        // Only upload if we don't have processedRefs already (prevent duplicate uploads)
        if (imageInputsArray.length > 0 && processedRefs.length === 0) {
            console.log('[Komfy Direct] Uploading', imageInputsArray.length, 'video ref images...');
            for (let i = 0; i < imageInputsArray.length; i++) {
                const iu = imageInputsArray[i];
                if (!iu) continue;
                try {
                    const b64 = iu.split(',')[1];
                    if (b64) {
                        const mimeMatch = iu.substring(0, 50).match(/^data:([^;]+);/);
                        const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
                        const ext = mimeType.split('/')[1] || 'jpg';
                        const r = await callFlowAction('uploadImage', { projectId, imageBytes: b64, mimeType, fileName: `bypass_ref_${i}.${ext}`, isHidden: false });
                        if (r?.ok && r?.mediaId) {
                            processedRefs.push(r.mediaId);
                            console.log('[Komfy Direct] Uploaded bypass ref', i, '→', r.mediaId.substring(0, 16));
                        } else {
                            console.warn('[Komfy Direct] Bypass ref upload failed for idx', i, '| ok:', r?.ok, '| error:', r?.error || 'no mediaId');
                        }
                    }
                } catch (e) {
                    console.warn('[Komfy] Upload reference bypass failed for idx', i, e);
                }
            }
        }

        // For Omni models, do NOT keep videoRefMediaId in processedRefs (it maps to metadata.referenceVideos)

        // ★ OMNI (video + image reference) is served by the Edit-Video endpoint, NOT the text endpoint.
        //   Confirmed by live API probing against aisandbox-pa.googleapis.com:
        //     - batchAsyncGenerateVideoText / ReferenceImages reject videoInput + referenceImages (Unknown field)
        //     - only batchAsyncGenerateVideoEditVideo accepts BOTH videoInput + referenceImages
        //     - it requires videoModelKey 'abra_edit' (omni_flash_t2v → HTTP 500) and aspectRatio MUST be kept
        //   So: route omni-with-video through the same edit path, forcing model = abra_edit.
        const voicePreset = body.flowVoice && body.flowVoice !== 'None' ? body.flowVoice.toLowerCase() : null;
        const effectiveAudioId = body.audioRefMediaId || voicePreset;
        const isOmniWithVideo = isOmniModel && !!body.videoRefMediaId;
        const isEditVideo = apiBody.requests[0].videoModelKey === 'abra_edit' || isOmniWithVideo;
        console.log('[Komfy Direct] Model key:', apiBody.requests[0].videoModelKey, '| isOmniModel:', isOmniModel, '| isOmniWithVideo:', isOmniWithVideo, '| isEditVideo:', isEditVideo);

        if (isEditVideo) {
            actualEndpoint = '/video:batchAsyncGenerateVideoEditVideo';
            apiBody.requests[0].videoModelKey = 'abra_edit';
            if (apiBody.requests[0].metadata) {
                delete apiBody.requests[0].metadata;
            }
            apiBody.requests[0].videoInput = {
                mediaId: body.videoRefMediaId
            };
            if (processedRefs.length > 0) {
                apiBody.requests[0].referenceImages = processedRefs.map(mediaId => ({
                    mediaId, imageUsageType: 'IMAGE_USAGE_TYPE_ASSET'
                }));
                // ★ aspectRatio MUST be kept here — EditVideo + referenceImages returns HTTP 400 without it.
            }
            // Audio: referenceAudio top-level in requests[0] (confirmed from manual payload)
            if (effectiveAudioId) {
                apiBody.requests[0].referenceAudio = [{ mediaId: effectiveAudioId }];
                apiBody.mediaGenerationContext = apiBody.mediaGenerationContext || {};
                apiBody.mediaGenerationContext.audioFailurePreference = 'BLOCK_SILENCED_VIDEOS';
            }
            delete apiBody.useV2ModelConfig;
            console.log('[Komfy Direct] Edit Video requests[0].videoInput:', apiBody.requests[0].videoInput, '| referenceImages:', apiBody.requests[0].referenceImages, '| aspectRatio:', apiBody.requests[0].aspectRatio);
        } else if (isOmniModel) {
            delete apiBody.requests[0].videoInput;
            if (processedRefs.length > 0) {
                // Omni + reference images → batchAsyncGenerateVideoReferenceImages (confirmed from live capture)
                // Model key: abra_t2v_Ns → abra_r2v_Ns (replace t2v→r2v, no _ultra suffix)
                actualEndpoint = '/video:batchAsyncGenerateVideoReferenceImages';
                apiBody.requests[0].videoModelKey = apiBody.requests[0].videoModelKey.replace('t2v', 'r2v');
                apiBody.requests[0].referenceImages = processedRefs.map(mediaId => ({
                    mediaId, imageUsageType: 'IMAGE_USAGE_TYPE_ASSET'
                }));
                // ★ aspectRatio MUST be kept here - removing it causes HTTP 400 Bad Request
            } else {
                actualEndpoint = '/video:batchAsyncGenerateVideoText';
                delete apiBody.requests[0].referenceImages;
            }
            // Audio: referenceAudio top-level in requests[0] (confirmed from live capture — NOT metadata.referenceAudios)
            console.log('[Komfy Direct Debug] (isOmni) body.flowVoice:', body.flowVoice, '| voicePreset:', voicePreset, '| effectiveAudioId:', effectiveAudioId);
            if (effectiveAudioId) {
                apiBody.requests[0].referenceAudio = [{ mediaId: effectiveAudioId }];
                apiBody.mediaGenerationContext = apiBody.mediaGenerationContext || {};
                apiBody.mediaGenerationContext.audioFailurePreference = 'BLOCK_SILENCED_VIDEOS';
            }
        } else {
            if (processedRefs.length > 0) {
                actualEndpoint = '/video:batchAsyncGenerateVideoReferenceImages';
                apiBody.requests[0].referenceImages = processedRefs.map(mediaId => ({
                    mediaId, imageUsageType: 'IMAGE_USAGE_TYPE_ASSET'
                }));
                apiBody.requests[0].videoModelKey = toR2VModelKey(apiBody.requests[0].videoModelKey);
                // Keep aspectRatio to prevent HTTP 400/500 errors and match the working manual payload
                // delete apiBody.requests[0].aspectRatio;
            }

            if (body.videoRefMediaId) {
                apiBody.requests[0].metadata = apiBody.requests[0].metadata || {};
                apiBody.requests[0].metadata.referenceVideos = [
                    { mediaId: body.videoRefMediaId }
                ];
            }
            // Audio: flowVoice preset or audioRefMediaId → referenceAudio at top-level (NOT metadata.referenceAudios)
            console.log('[Komfy Direct Debug] (non-Omni) body.flowVoice:', body.flowVoice, '| voicePreset:', voicePreset, '| effectiveAudioId:', effectiveAudioId);
            if (effectiveAudioId) {
                apiBody.requests[0].referenceAudio = [{ mediaId: effectiveAudioId }];
                apiBody.mediaGenerationContext = apiBody.mediaGenerationContext || {};
                apiBody.mediaGenerationContext.audioFailurePreference = 'BLOCK_SILENCED_VIDEOS';
            }
        }
    }

    let ep = (actualEndpoint || 'batchAsyncGenerateVideoStartAndEndImage').replace(/^\/video:/, '');
    
    // Override endpoint with Shadow Payload endpoint if it aligns with our intent
    // If the shadowed endpoint specifies 'StartAndEndImage', use it!
    if (shadowEndpoint && shadowEndpoint.includes('batchAsyncGenerateVideo')) {
         const shadowEpParts = shadowEndpoint.split('v1/video:');
         if (shadowEpParts[1]) {
             const shadowBaseEp = shadowEpParts[1];
             // If we're doing I2V and shadow is I2V, trust the shadow endpoint!
             if (actualEndpoint && actualEndpoint.includes('StartAndEndImage') && shadowBaseEp.includes('StartAndEndImage')) {
                 ep = shadowBaseEp;
                 console.log('[Komfy Shadow] Using shadowed endpoint:', ep);
             } else if (!actualEndpoint && shadowBaseEp.includes('batchAsyncGenerateVideoText')) {
                 ep = shadowBaseEp;
                 console.log('[Komfy Shadow] Using shadowed text endpoint:', ep);
             }
         }
    }

    // NOTE: project/location-scoped video URLs (/v1/projects/{id}/locations/.../video:...) are NOT
    // reachable via browser fetch — they are CORS-blocked ("Failed to fetch") for every credentials mode.
    // All video calls must use the global /v1/video: endpoint. (urlOverride kept for future use; null here.)
    const videoUrlOverride = null;

    // Execute API request directly in page context to utilize cookies, proper TLS profile, and user session context
    const getBearer = () => {
        const token = sessionData.bearerToken;
        if (!token) throw new Error('DIRECT_API_NO_TOKEN');
        return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
    };

    let bearerToken = getBearer();
    console.log('[Komfy Direct] Calling video API in page context, ep:', ep);
    console.log('[Komfy Direct] Final apiBody for page context fetch:', JSON.stringify(apiBody));
    let pageRes = await _callGenerateVideoAPI({
        tabId: tab.id,
        projectId,
        apiBody,
        endpoint: ep,
        bearerToken,
        xbvToken: sessionData.xbv,
        urlOverride: videoUrlOverride
    });

    // ★ AUTH RETRY: Khi 401 → force reload Flow tab → capture token mới → retry
    if (!pageRes.ok && pageRes.status === 401) {
        console.warn('[Komfy Direct] 401 UNAUTHENTICATED in page context → forcing Flow tab reload for fresh token...');
        sessionData.bearerToken = null;
        await ensureFlowTab(true, body.projectName); // force reload
        await humanDelay(3000, 5000); // cho page load + token capture

        bearerToken = getBearer();
        // Refresh recaptcha với tab mới
        const retryTab = await findFlowTab();
        if (retryTab) {
            const freshRetryToken = await refreshRecaptcha(retryTab.id, 'video_generation');
            if (freshRetryToken && apiBody.clientContext?.recaptchaContext) {
                apiBody.clientContext.recaptchaContext.token = freshRetryToken;
            }
        }

        console.log('[Komfy Direct] Retrying video API in page context after auth refresh...');
        pageRes = await _callGenerateVideoAPI({
            tabId: tab.id,
            projectId,
            apiBody,
            endpoint: ep,
            bearerToken,
            xbvToken: sessionData.xbv
        });
    }

    // ★ RECAPTCHA RETRY: Khi 403 "reCAPTCHA evaluation failed" → force reload Flow tab để xóa debugger taint → retry
    if (!pageRes.ok && pageRes.status === 403) {
        const errText = pageRes.text || '';
        const isRecaptchaFail = errText.includes('reCAPTCHA') || errText.includes('UNUSUAL_ACTIVITY') || errText.includes('PERMISSION_DENIED');
        if (isRecaptchaFail) {
            console.warn('[Komfy Direct] 403 reCAPTCHA failed in page context → forcing Flow tab reload to clear debugger taint...');
            try {
                await chrome.tabs.reload(tab.id);
                await new Promise(r => setTimeout(r, 4500)); // Đợi tab load xong
                await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_main.js'], world: 'MAIN' }).catch(() => { });
                await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_isolated.js'], world: 'ISOLATED' }).catch(() => { });
                await humanDelay(1000, 2000);
            } catch (reloadErr) {
                console.warn('[Komfy Direct] Reload tab failed:', reloadErr.message);
            }

            for (let rcRetry = 0; rcRetry < 2; rcRetry++) {
                console.warn(`[Komfy Direct] 403 reCAPTCHA retry ${rcRetry + 1}/2 with fresh token...`);
                await humanDelay(1500, 3000); // Cho rate limit recovery
                const retryTab2 = await findFlowTab();
                if (retryTab2) {
                    const freshToken2 = await refreshRecaptcha(retryTab2.id, 'video_generation');
                    if (freshToken2 && apiBody.clientContext?.recaptchaContext) {
                        apiBody.clientContext.recaptchaContext.token = freshToken2;
                        console.log('[Komfy Direct] Fresh reCAPTCHA token obtained after reload:', freshToken2.substring(0, 20) + '...');
                    } else {
                        console.warn('[Komfy Direct] reCAPTCHA token still empty after reload/retry');
                        continue;
                    }
                }
                pageRes = await _callGenerateVideoAPI({
                    tabId: tab.id,
                    projectId,
                    apiBody,
                    endpoint: ep,
                    bearerToken,
                    xbvToken: sessionData.xbv
                });
                if (pageRes.ok) {
                    console.log('[Komfy Direct] ✅ reCAPTCHA retry success after reload on attempt', rcRetry + 1);
                    break;
                }
                console.warn('[Komfy Direct] reCAPTCHA retry', rcRetry + 1, 'failed after reload:', pageRes.status, pageRes.text?.substring?.(0, 100));
            }
        }
    }

    if (!pageRes.ok) {
        // Retry I2V nếu stale mediaIds
        if ((pageRes.status === 404 || pageRes.status === 400) && (body.startFrameDataUrl || body.endFrameDataUrl)) {
            console.log('[Komfy Direct] I2V stale → re-uploading frames via Electron...');
            if (body.startFrameDataUrl) {
                const r = await callFlowAction('uploadImage', {
                    projectId,
                    imageBytes: body.startFrameDataUrl.split(',')[1],
                    mimeType: 'image/jpeg',
                    fileName: 'start_frame.jpg',
                    isHidden: false,
                });
                if (r?.ok && r?.mediaId) {
                    apiBody.requests[0].startImage = { mediaId: r.mediaId };
                }
            }
            if (body.endFrameDataUrl) {
                const r = await callFlowAction('uploadImage', {
                    projectId,
                    imageBytes: body.endFrameDataUrl.split(',')[1],
                    mimeType: 'image/jpeg',
                    fileName: 'end_frame.jpg',
                    isHidden: false,
                });
                if (r?.ok && r?.mediaId) {
                    apiBody.requests[0].endImage = { mediaId: r.mediaId };
                }
            }
            const freshToken = await refreshRecaptcha(tab.id, 'video_generation');
            if (freshToken) apiBody.clientContext.recaptchaContext.token = freshToken;
            pageRes = await _callGenerateVideoAPI({
                tabId: tab.id,
                projectId,
                apiBody,
                endpoint: ep,
                bearerToken,
                xbvToken: sessionData.xbv
            });
        }

        if (!pageRes.ok) {
            let errMsg = 'DIRECT_API_FAILED:' + pageRes.status + ':' + (pageRes.text || 'unknown');
            if (pageRes.status === 403 && ((pageRes.text || '').includes('UNUSUAL_ACTIVITY') || (pageRes.text || '').includes('reCAPTCHA'))) {
                errMsg = 'RECAPTCHA_FAILED_403: Google reCAPTCHA blocked the request due to UNUSUAL_ACTIVITY (temporary block or low score). Please focus and CLICK anywhere on the active Google Flow browser tab to refresh your reCAPTCHA reputation score, then try again.';
            }
            throw new Error(errMsg);
        }
    }

    let parsedData;
    try {
        parsedData = JSON.parse(pageRes.text);
    } catch (e) {
        throw new Error('DIRECT_API_FAILED:parse-error');
    }

    const mediaId = parsedData?.workflows?.[0]?.metadata?.primaryMediaId || parsedData?.media?.[0]?.name;
    if (!mediaId) {
        throw new Error('DIRECT_API_FAILED:no-media-id-in-response');
    }

    console.log('[Komfy Direct] Video submitted! pollId:', mediaId);

    // Poll video status — Electron polls, Extension waits
    return await _pollVideoViaElectron(mediaId, projectId);
}

async function _pollVideoViaElectron(mediaId, projectId) {
    const cfg = await loadFlowConfig();
    const pollStart = Date.now();
    const sleep = ms => new Promise(r => setTimeout(r, ms));

    const logToBroker = (msg) => {
        fetch('http://127.0.0.1:3120/debug/log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msg: '[Komfy Poll] ' + msg })
        }).catch(() => {});
    };

    logToBroker(`Starting polling for mediaId: ${mediaId}`);

    while (Date.now() - pollStart < VIDEO_POLL_MAX_MS) {
        await sleep(VIDEO_POLL_INTERVAL_MS + Math.random() * VIDEO_POLL_JITTER_MS);

        const pollResult = await callFlowAction('pollVideoStatus', { mediaId, projectId });
        if (!pollResult?.ok) {
            const warnMsg = `Poll error: ${pollResult?.error || 'unknown'}`;
            console.warn('[Komfy Direct]', warnMsg);
            logToBroker(warnMsg);
            continue;
        }

        const elapsed = ((Date.now() - pollStart) / 1000).toFixed(0);
        const statusMsg = `Poll status: ${pollResult.status} | elapsed: ${elapsed}s`;
        console.log('[Komfy Direct]', statusMsg);
        logToBroker(statusMsg);

        if (pollResult.isDone) {
            const doneMsg = `Poll complete. videoUrl: ${pollResult.videoUrl || 'none'}`;
            logToBroker(doneMsg);
            if (pollResult.videoUrl) {
                return { ok: true, body: JSON.stringify({ generationId: 'DIRECT:' + pollResult.videoUrl, method: 'direct-api' }) };
            }
            return { ok: true, body: JSON.stringify({ generationId: mediaId, method: 'direct-api' }) };
        }

        if (pollResult.isFailed) {
            const failReason = pollResult.failureReason || pollResult.status || 'unknown';
            const failMsg = `Poll FAILED. Reason: ${failReason}`;
            logToBroker(failMsg);
            throw new Error('DIRECT_API_VIDEO_FAILED:' + failReason);
        }
    }

    const timeoutMsg = `Poll TIMEOUT after 15min`;
    logToBroker(timeoutMsg);
    throw new Error('DIRECT_API_VIDEO_TIMEOUT:15min');
}
