// modules/task-handlers.js
// Contains all individual task handler functions extracted from polling.js

let grokVideoMutex = Promise.resolve();
/* Một tab chatgpt.com chỉ gõ được MỘT prompt tại một thời điểm. Không có hàng
 * đợi này thì hai task song song cùng gõ vào một khung chat → prompt lặp đôi,
 * bấm tạo hai lần, và một task treo tới khi hết giờ (180s). */
let chatgptMutex = Promise.resolve();

// IMAGE UPLOAD CACHE
const __uploadCache = new Map();
const UPLOAD_CACHE_MAX_AGE = 4 * 60 * 60 * 1000; // 4 hours

function computeImageHash(imageBytes) {
    const len = imageBytes.length;
    const head = imageBytes.substring(0, 64);
    const tail = imageBytes.substring(Math.max(0, len - 64));
    return len + ':' + head + ':' + tail;
}

function getCachedMediaId(imageBytes, projectId) {
    const hash = computeImageHash(imageBytes);
    const cached = __uploadCache.get(hash);
    if (!cached) return null;
    if (cached.projectId !== projectId) return null;
    if (Date.now() - cached.timestamp > UPLOAD_CACHE_MAX_AGE) {
        __uploadCache.delete(hash);
        return null;
    }
    return cached.mediaId;
}

function setCachedMediaId(imageBytes, projectId, mediaId) {
    const hash = computeImageHash(imageBytes);
    __uploadCache.set(hash, { mediaId, projectId, timestamp: Date.now() });
    if (__uploadCache.size > 200) {
        const oldest = __uploadCache.keys().next().value;
        __uploadCache.delete(oldest);
    }
}

// -------------------------------------------------------------
// Endpoint Handler Functions
// -------------------------------------------------------------

async function handleReloadExtensionTask() {
    console.log('[Komfy] 🔄 RELOAD_EXTENSION received — reloading in 600ms...');
    setTimeout(() => chrome.runtime.reload(), 600);
    return { ok: true, status: 200, body: '{"reloading":true}' };
}

async function handleEvalBackground(task) {
    console.log('[Komfy] 🛠️ EVAL_BACKGROUND received.');
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    let evalResult;
    const cleanCode = (body.code || '').trim();
    if (cleanCode.startsWith('chrome.storage.local.get')) {
        const match = cleanCode.match(/chrome\.storage\.local\.get\((.*)\)/);
        if (match) {
            let arg = match[1].trim();
            if (arg === '' || arg === 'null' || arg === 'undefined') {
                evalResult = await chrome.storage.local.get(null);
            } else {
                if ((arg.startsWith("'") && arg.endsWith("'")) || (arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith('`') && arg.endsWith('`'))) {
                    arg = arg.substring(1, arg.length - 1);
                }
                evalResult = await chrome.storage.local.get(arg);
            }
        } else {
            evalResult = await chrome.storage.local.get(null);
        }
    } else {
        evalResult = await eval(body.code);
    }
    return { ok: true, status: 200, body: JSON.stringify({ result: evalResult }) };
}

async function handleDumpPopover(task) {
    console.log('[Komfy] 🛠️ DUMP_POPOVER received.');
    const tabs = await chrome.tabs.query({ url: "*://labs.google/*" });
    if (!tabs || tabs.length === 0) {
        throw new Error("No labs.google tabs found");
    }
    const tabId = tabs[0].id;
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            let popover = document.querySelector('[data-radix-popper-content-wrapper]');
            let popoverOpen = popover ? popover.getBoundingClientRect().width > 0 : false;
            if (!popoverOpen) {
                const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
                const modelChip = btns.find(b => {
                    const r = b.getBoundingClientRect();
                    const t = (b.textContent || '').toLowerCase().trim();
                    if (r.width < 30 || r.height < 10 || r.height > 80) return false;
                    return t.includes('banana') || t.includes('veo') || t.includes('imagen') || t.includes('crop') || /x[1-4]/.test(t);
                });
                
                if (!modelChip) {
                    const agentBtn = btns.find(b => {
                        const r = b.getBoundingClientRect();
                        const t = (b.textContent || '').toLowerCase().trim();
                        if (r.width < 30 || r.height < 20 || r.height > 80) return false;
                        return t === 'agent';
                    });
                    if (agentBtn) {
                        console.log('[Komfy DUMP] Toggling Agent mode OFF...');
                        agentBtn.dispatchEvent(new PointerEvent('pointerover', {bubbles:true, composed:true}));
                        agentBtn.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, cancelable:true, composed:true, isPrimary:true, button:0}));
                        agentBtn.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, cancelable:true, button:0}));
                        agentBtn.dispatchEvent(new PointerEvent('pointerup', {bubbles:true, cancelable:true, composed:true, isPrimary:true, button:0}));
                        agentBtn.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, cancelable:true, button:0}));
                        agentBtn.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, button:0}));
                        await sleep(1500);
                    }
                }
                
                const btns2 = Array.from(document.querySelectorAll('button, [role="button"]'));
                const activeModelChip = btns2.find(b => {
                    const r = b.getBoundingClientRect();
                    const t = (b.textContent || '').toLowerCase().trim();
                    if (r.width < 30 || r.height < 10 || r.height > 80) return false;
                    return t.includes('banana') || t.includes('veo') || t.includes('imagen') || t.includes('crop') || /x[1-4]/.test(t);
                });
                
                if (activeModelChip) {
                    console.log('[Komfy DUMP] Clicking model selector chip...');
                    activeModelChip.dispatchEvent(new PointerEvent('pointerover', {bubbles:true, composed:true}));
                    activeModelChip.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, cancelable:true, composed:true, isPrimary:true, button:0}));
                    activeModelChip.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, cancelable:true, button:0}));
                    activeModelChip.dispatchEvent(new PointerEvent('pointerup', {bubbles:true, cancelable:true, composed:true, isPrimary:true, button:0}));
                    activeModelChip.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, cancelable:true, button:0}));
                    activeModelChip.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, button:0}));
                    await sleep(2500);
                }
            }
            popover = document.querySelector('[data-radix-popper-content-wrapper]');
            popoverOpen = popover ? popover.getBoundingClientRect().width > 0 : false;
            const allElems = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], h1, h2, h3, h4'));
            const elemDetails = allElems.map(b => {
                const r = b.getBoundingClientRect();
                return {
                    tag: b.tagName,
                    role: b.getAttribute('role'),
                    text: (b.textContent || '').trim().replace(/\s+/g, ' ').substring(0, 100),
                    id: b.id,
                    visible: r.width > 0 && r.height > 0,
                    x: r.left,
                    y: r.top,
                    w: r.width,
                    h: r.height,
                };
            }).filter(b => b.visible);
            return {
                url: window.location.href,
                popoverOpen,
                elements: elemDetails,
            };
        }
    });
    return { ok: true, status: 200, body: JSON.stringify({ result: results[0]?.result }) };
}

async function handleGetSystemVoices(task) {
    console.log('[Komfy] 🎙️ GET_SYSTEM_VOICES received.');
    const tabs = await chrome.tabs.query({ url: "*://labs.google/*" });
    if (!tabs || tabs.length === 0) {
        throw new Error("No labs.google tabs found in active Chrome session");
    }
    const tabId = tabs[0].id;
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => {
            return localStorage.getItem('komfy_system_voices');
        }
    });
    const voicesStr = results[0]?.result;
    return { ok: true, status: 200, body: JSON.stringify({ result: voicesStr }) };
}

async function handleRefreshToken(task, lockProjectName) {
    console.log('[Komfy] 🔑 REFRESH_TOKEN received — reloading Flow tab for fresh token...');
    await ensureFlowTab(true, lockProjectName || null);
    await new Promise(r => setTimeout(r, 3000));
    console.log('[Komfy] 🔑 REFRESH_TOKEN ✅ token:', sessionData.bearerToken ? 'captured' : 'pending');
    return { ok: true, status: 200, body: JSON.stringify({ refreshed: true, hasToken: !!sessionData.bearerToken }) };
}

async function handlePrepareProject(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    const pName = body.projectName || null;
    if (pName) {
        console.log('[Komfy] PREPARE_PROJECT:', pName);
        await ensureFlowTab(false, pName);
        const pid = sessionData.projectId;
        console.log('[Komfy] PREPARE_PROJECT ✅', pName, '→', pid ? pid.substring(0, 16) : 'no-id');
        return { ok: true, status: 200, body: JSON.stringify({ projectId: pid, projectName: pName }) };
    }
    return { ok: true, status: 200, body: '{"skipped":"no projectName"}' };
}

async function handleRenameProject(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    const oldName = body.oldProjectName || null;
    const newName = body.newProjectName || null;
    console.log('[Komfy] RENAME_PROJECT:', oldName, '→', newName);

    if (oldName && newName && oldName !== newName) {
        const mapData = await new Promise(r => chrome.storage.local.get(['komfyProjectMap'], r));
        const projectMap = mapData.komfyProjectMap || {};
        const projectId = projectMap[oldName];
        if (projectId) {
            projectMap[newName] = projectId;
            delete projectMap[oldName];
            await chrome.storage.local.set({ komfyProjectMap: projectMap });
            console.log('[Komfy] RENAME_PROJECT cache updated:', projectId.substring(0, 16));

            try {
                await renameProjectOnFlow(newName, projectId);
                console.log('[Komfy] RENAME_PROJECT ✅ Flow project renamed');
            } catch (renameErr) {
                console.warn('[Komfy] RENAME_PROJECT Flow rename failed (cache still updated):', renameErr.message?.substring(0, 80));
            }
            return { ok: true, status: 200, body: JSON.stringify({ projectId, oldName, newName }) };
        } else {
            console.log('[Komfy] RENAME_PROJECT: old name not in cache, will create on next task');
            return { ok: true, status: 200, body: '{"skipped":"old name not cached"}' };
        }
    }
    return { ok: true, status: 200, body: '{"skipped":"invalid names"}' };
}

async function handleUploadImage(task, lockProjectName) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    const imageBytes = body.imageBytes;
    if (!imageBytes) throw new Error('UPLOAD_IMAGE: Khong co imageBytes');

    await ensureFlowTab(false, lockProjectName || null);
    if (!sessionData.bearerToken) {
        const started = Date.now();
        while (!sessionData.bearerToken && Date.now() - started < 15000) {
            await new Promise(r => setTimeout(r, 500));
        }
        if (!sessionData.bearerToken) {
            throw new Error('Khong co Google session token. Vui long mo tab Google Flow va dang nhap.');
        }
    }
    const projectId = sessionData.projectId || body.projectId;
    if (!projectId) throw new Error('UPLOAD_IMAGE: Khong co projectId');
    console.log('[Komfy] UPLOAD: verified projectId:', projectId.substring(0, 16));

    const cachedId = getCachedMediaId(imageBytes, projectId);
    if (cachedId) {
        console.log('[Komfy] Upload CACHE HIT! mediaId:', cachedId.substring(0, 20), '| size:', (imageBytes.length / 1024).toFixed(0), 'KB');
        return { ok: true, status: 200, body: JSON.stringify({ media: { name: cachedId } }) };
    }

    console.log('[Komfy] Upload image | projectId:', projectId, '| size:', (imageBytes.length / 1024).toFixed(0), 'KB');

    const uploadBody = JSON.stringify({
        clientContext: {
            projectId: projectId,
            tool: 'PINHOLE',
        },
        imageBytes: imageBytes,
        isUserUploaded: true,
        isHidden: false,
        mimeType: 'image/jpeg',
        fileName: 'komfy_ingredient.jpg'
    });

    const FLOW_API = 'https://aisandbox-pa.googleapis.com/v1';

    const tab = await findFlowTab();
    if (tab) {
        try {
            const results = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                world: 'MAIN',
                func: async () => {
                    if (window.grecaptcha && window.grecaptcha.enterprise) {
                        try { return await window.grecaptcha.enterprise.execute('6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV', { action: 'upload_image' }); } catch(e) { return null; }
                    }
                    return null;
                }
            });
            if (results?.[0]?.result) sessionData.xbv = results[0].result;
        } catch(e) {}
    }

    await humanDelay(600, 1500);

    let uploadRes = await fetch(FLOW_API + '/flow/uploadImage', {
        method: 'POST',
        headers: {
            'authorization': sessionData.bearerToken || '',
            'x-browser-validation': sessionData.xbv || '',
            'content-type': 'application/json',
            'accept': '*/*',
            'origin': 'https://labs.google',
            'referer': 'https://labs.google/',
        },
        body: uploadBody,
    });

    let uploadText = await uploadRes.text();
    console.log('[Komfy] Upload response status:', uploadRes.status);

    if (!uploadRes.ok && (uploadRes.status === 401 || uploadRes.status === 403)) {
        console.warn(`[Komfy] Upload failed ${uploadRes.status} (Stale credentials). Forcing reload and retry...`);
        sessionData.bearerToken = null;
        await ensureFlowTab(true, lockProjectName || null); 
        await humanDelay(2000, 3000);

        const newTab = await findFlowTab();
        if (newTab) {
            try {
                const results = await chrome.scripting.executeScript({
                    target: { tabId: newTab.id },
                    world: 'MAIN',
                    func: async () => {
                        if (window.grecaptcha && window.grecaptcha.enterprise) {
                            try { return await window.grecaptcha.enterprise.execute('6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV', { action: 'upload_image' }); } catch(e) { return null; }
                        }
                        return null;
                    }
                });
                if (results?.[0]?.result) sessionData.xbv = results[0].result;
            } catch(e) {}
        }

        uploadRes = await fetch(FLOW_API + '/flow/uploadImage', {
            method: 'POST',
            headers: {
                'authorization': sessionData.bearerToken || '',
                'x-browser-validation': sessionData.xbv || '',
                'content-type': 'application/json',
                'accept': '*/*',
                'origin': 'https://labs.google',
                'referer': 'https://labs.google/',
            },
            body: uploadBody,
        });
        
        uploadText = await uploadRes.text();
        console.log('[Komfy] Upload retry response status:', uploadRes.status);
    }

    if (!uploadRes.ok) {
        throw new Error('Upload failed: HTTP ' + uploadRes.status + ' - ' + uploadText.substring(0, 200));
    }

    try {
        const parsed = JSON.parse(uploadText);
        const mediaId = parsed?.media?.name || parsed?.mediaId;
        if (mediaId) {
            setCachedMediaId(imageBytes, projectId, mediaId);
            console.log('[Komfy] Upload cached! mediaId:', mediaId.substring(0, 20));
        }
    } catch(e) {}

    return { ok: true, status: uploadRes.status, body: uploadText };
}

async function handleUploadVideo(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    const { videoBytes, mimeType = 'video/mp4', fileName = 'komfy_video.mp4', projectId } = body;
    if (!videoBytes || !projectId) throw new Error('UPLOAD_VIDEO: Missing videoBytes or projectId');

    console.log('[Komfy] UPLOAD_VIDEO: Starting video upload for project:', projectId);

    const binaryString = atob(videoBytes);
    const totalLength = binaryString.length;
    const videoBuffer = new Uint8Array(totalLength);
    for (let i = 0; i < totalLength; i++) {
        videoBuffer[i] = binaryString.charCodeAt(i);
    }

    const startUrl = `https://labs.google/fx/api/upload-video?action=start`;
    const startRes = await fetch(startUrl, {
        method: 'POST',
        headers: {
            'accept': 'application/json',
            'content-type': 'application/json',
            'X-Upload-Project-Id': projectId,
            'X-Upload-Content-Type': mimeType,
            'X-Upload-Content-Length': totalLength.toString(),
        }
    });

    const startText = await startRes.text().catch(() => '');
    if (!startRes.ok) {
        throw new Error(`action=start failed: ${startRes.status} - ${startText.substring(0, 300)}`);
    }

    const startParsed = JSON.parse(startText);
    const sessionUrl = startParsed?.sessionUrl;
    if (!sessionUrl) {
        throw new Error(`No sessionUrl returned: ${startText.substring(0, 300)}`);
    }

    console.log('[Komfy] UPLOAD_VIDEO: got sessionUrl:', sessionUrl.substring(0, 80));

    const chunkSize = 2 * 1024 * 1024; // 2MB chunks
    let offset = 0;
    let chunkIdx = 0;
    const totalChunks = Math.ceil(totalLength / chunkSize);
    let lastResponse = null;

    console.log(`[Komfy] UPLOAD_VIDEO: Size: ${(totalLength / 1024 / 1024).toFixed(2)} MB, chunks: ${totalChunks}`);

    while (offset < totalLength) {
        const end = Math.min(offset + chunkSize, totalLength);
        const chunk = videoBuffer.subarray(offset, end);
        const isFinal = end === totalLength;

        console.log(`[Komfy] UPLOAD_VIDEO: Uploading chunk ${chunkIdx + 1}/${totalChunks} | size: ${(chunk.length / 1024).toFixed(0)} KB`);

        const uploadUrl = `https://labs.google/fx/api/upload-video?action=upload`;
        const uploadHeaders = {
            'content-type': 'application/octet-stream',
            'X-Upload-Session-Url': sessionUrl,
            'X-Upload-Project-Id': projectId,
            'X-Upload-File-Name': fileName,
            'X-Upload-Offset': offset.toString(),
            'X-Upload-Command': isFinal ? 'upload, finalize' : 'upload',
        };

        const chunkRes = await fetch(uploadUrl, {
            method: 'PUT',
            headers: uploadHeaders,
            body: chunk,
        });

        const chunkText = await chunkRes.text().catch(() => '');
        if (!chunkRes.ok) {
            throw new Error(`Chunk ${chunkIdx + 1} upload failed (HTTP ${chunkRes.status}): ${chunkText.substring(0, 300)}`);
        }

        try {
            lastResponse = JSON.parse(chunkText);
        } catch (pe) {
            lastResponse = { raw: chunkText };
        }

        offset = end;
        chunkIdx++;
    }

    if (lastResponse && lastResponse.status === 'final') {
        const mediaId = lastResponse.mediaServerId;
        const workflowId = lastResponse.workflowServerId;
        console.log(`[Komfy] UPLOAD_VIDEO: Complete. mediaId: ${mediaId}`);
        return { ok: true, status: 200, body: JSON.stringify({ ok: true, mediaId, workflowId, raw: lastResponse }) };
    } else {
        throw new Error('Final chunk response invalid: ' + JSON.stringify(lastResponse));
    }
}

async function handleVideoGeneration(task, lockProjectName) {
    const videoBody = JSON.parse(task.body);
    const videoImageInputs = videoBody.imageInputs || [];
    const videoRefMediaIds = videoBody.referenceMediaIds || [];
    const hasIngredientImages = videoImageInputs.length > 0;
    const hasMediaIds = videoRefMediaIds.length > 0;

    const isV2V = task.endpoint.includes('EditVideo') || !!videoBody.videoRefMediaId;
    const hasVoice = !!(videoBody.flowVoice && videoBody.flowVoice !== 'None');

    let result = null;

    if (!hasIngredientImages || hasMediaIds || isV2V || hasVoice) {
        try {
            console.log('[Komfy] Video T2V/V2V → trying Direct API first...', isV2V ? '(V2V edit)' : (hasMediaIds ? `(${videoRefMediaIds.length} mediaIds)` : '(no ingredients)'));
            result = await directGenerateVideo(task);
            console.log('[Komfy] Video T2V/V2V ✅ Direct API success!');
        } catch (directErr) {
            const errMsg = directErr.message || String(directErr);
            if (directErr.message?.includes('DEBUG_DRY_RUN')) {
                throw directErr;
            }
            if (isV2V) {
                const isRecaptcha403 = errMsg.includes('RECAPTCHA_FAILED_403') || errMsg.includes('403');
                if (isRecaptcha403) {
                    console.warn('[Komfy] Video V2V Direct API reCAPTCHA 403 → falling back to generateViaUI');
                    result = null;
                } else {
                    console.error('[Komfy] Video V2V Direct API failed (non-reCAPTCHA), throwing immediately:', errMsg);
                    throw directErr;
                }
            } else if (videoBody.rawPayload) {
                throw directErr;
            } else {
                console.warn('[Komfy] Video T2V Direct API failed:', errMsg, '→ fallback to UI automation');
                result = null;
            }
        }
    }

    if (!result) {
        const parts = videoBody.requests && videoBody.requests[0] && videoBody.requests[0].textInput &&
            videoBody.requests[0].textInput.structuredPrompt && videoBody.requests[0].textInput.structuredPrompt.parts;
        const prompt = (parts && parts[0] && parts[0].text) || 'A beautiful scene';
        const aspectRatio = (videoBody.requests[0] && videoBody.requests[0].aspectRatio) ||
            (videoBody.requests[0] && videoBody.requests[0].videoGenerationConfig && videoBody.requests[0].videoGenerationConfig.aspectRatio) ||
            'VIDEO_ASPECT_RATIO_LANDSCAPE';
        const pName = videoBody.projectName || (videoBody.clientContext && videoBody.clientContext.projectName) || null;
        const videoModelKey = (videoBody.requests[0] && videoBody.requests[0].videoModelKey) || null;
        const targetVideoModel = (videoModelKey?.toLowerCase().includes('omni') || videoModelKey?.toLowerCase().includes('abra')) ? 'Omni Flash'
            : videoModelKey?.toLowerCase().includes('quality') ? 'Veo 3.1 - Quality'
            : videoModelKey?.toLowerCase().includes('lite') ? 'Veo 3.1 - Lite'
            : 'Veo 3.1 - Fast';

        const isOmni = videoModelKey?.toLowerCase().includes('omni') || videoModelKey?.toLowerCase().includes('abra');
        const isV2V_ui = task.endpoint.includes('EditVideo') || !!videoBody.videoRefMediaId || isOmni;
        const hasVoiceOrAudio = !!(videoBody.flowVoice && videoBody.flowVoice !== 'None') || !!videoBody.audioRefMediaId;
        const i2vPayload = (isV2V_ui || hasVoiceOrAudio) ? {
            endpoint: task.endpoint,
            videoRefMediaId: videoBody.videoRefMediaId || null,
            audioRefMediaId: videoBody.audioRefMediaId || null,
            referenceMediaIds: videoBody.referenceMediaIds || [],
            videoModelKey: videoModelKey,
            aspectRatio: aspectRatio,
            isV2V: !isOmni || !!videoBody.videoRefMediaId,
            isOmni: isOmni && !videoBody.videoRefMediaId,
            flowVoice: videoBody.flowVoice || 'None',
        } : null;

        console.log('[Komfy] Video task (UI) | project:', pName, '| aspectRatio:', aspectRatio, '| model:', videoModelKey, '| target:', targetVideoModel, '| ingredients:', videoImageInputs.length, '| prompt:', prompt.substring(0, 40));
        result = await generateViaUI(prompt, aspectRatio, pName, videoModelKey, i2vPayload, targetVideoModel, 'Ingredients', videoImageInputs, task.requestId);
    }
    return result;
}

async function handleI2VGeneration(task) {
    const i2vBody = JSON.parse(task.body);
    const hasMediaId = !!(i2vBody.requests?.[0]?.startImage?.mediaId || i2vBody.requests?.[0]?.endImage?.mediaId);

    console.log('[Komfy] [DEBUG] I2V task entry:',
        '| hasMediaId:', hasMediaId,
        '| startImage:', JSON.stringify(i2vBody.requests?.[0]?.startImage || null),
        '| endImage:', JSON.stringify(i2vBody.requests?.[0]?.endImage || null),
        '| startFrameDataUrl:', i2vBody.startFrameDataUrl ? 'YES(' + i2vBody.startFrameDataUrl.length + ' chars)' : 'null',
        '| endFrameDataUrl:', i2vBody.endFrameDataUrl ? 'YES(' + i2vBody.endFrameDataUrl.length + ' chars)' : 'null',
        '| videoModelKey:', i2vBody.requests?.[0]?.videoModelKey
    );

    let result = null;

    if (hasMediaId) {
        try {
            console.log('[Komfy] I2V → trying Direct API first...');
            result = await directGenerateVideo(task);
            console.log('[Komfy] I2V ✅ Direct API success!');
        } catch (directErr) {
            console.warn('[Komfy] I2V Direct API failed:', directErr.message, '→ fallback to UI automation');
            result = null;
        }
    }

    if (!result) {
        const prompt = i2vBody.requests?.[0]?.textInput?.structuredPrompt?.parts?.[0]?.text || 'A beautiful scene';
        const aspectRatio = i2vBody.uiAspectRatio || i2vBody.requests?.[0]?.aspectRatio || '16:9';
        const resolutionMultiplier = i2vBody.resolutionMultiplier || 'x1';
        const pName = i2vBody.projectName || null;
        const videoModelKey = i2vBody.requests?.[0]?.videoModelKey || null;

        if (!sessionData.bearerToken) {
            console.log('[Komfy] I2V: Chua co token → ensureFlowTab (project:', pName, ')...');
            await ensureFlowTab(false, pName);
            const started = Date.now();
            while (!sessionData.bearerToken && Date.now() - started < 15000) {
                await new Promise(r => setTimeout(r, 500));
            }
            if (!sessionData.bearerToken) {
                throw new Error('Khong co Google session token. Vui long mo tab Google Flow va dang nhap.');
            }
        }

        let targetVideoModel2 = i2vBody.targetVideoModel;
        if (targetVideoModel2) {
            const tvmLower = targetVideoModel2.toLowerCase();
            if (tvmLower.includes('omni') || tvmLower.includes('abra')) {
                targetVideoModel2 = 'Omni Flash';
            }
        } else {
            targetVideoModel2 = (videoModelKey?.toLowerCase().includes('omni') || videoModelKey?.toLowerCase().includes('abra')) ? 'Omni Flash'
                : videoModelKey?.toLowerCase().includes('quality') ? 'Veo 3.1 - Quality'
                : videoModelKey?.toLowerCase().includes('lite') ? 'Veo 3.1 - Lite'
                : 'Veo 3.1 - Fast';
        }
        const videoType2 = (i2vBody.requests[0]?.startImage || i2vBody.requests[0]?.endImage) ? 'Frames' : 'Ingredients';

        const i2vPayload = {
            endpoint: task.endpoint,
            startImage: i2vBody.requests[0]?.startImage?.mediaId || null,
            startCrop: i2vBody.requests[0]?.startImage?.cropCoordinates || null,
            endImage: i2vBody.requests[0]?.endImage?.mediaId || null,
            endCrop: i2vBody.requests[0]?.endImage?.cropCoordinates || null,
            startImageDataUrl: i2vBody.startFrameDataUrl || null,
            endImageDataUrl: i2vBody.endFrameDataUrl || null,
            videoModelKey: videoModelKey,
            aspectRatio: aspectRatio,
            flowVoice: i2vBody.flowVoice || 'None',
            audioRefMediaId: i2vBody.audioRefMediaId || null,
        };

        console.log('[Komfy] I2V task via UI | endpoint:', task.endpoint, '| model:', targetVideoModel2, '| type:', videoType2, '| aspect:', aspectRatio, '| res:', resolutionMultiplier);
        result = await generateViaUI(prompt, aspectRatio, pName, videoModelKey, i2vPayload, targetVideoModel2, videoType2, i2vBody.imageInputs || [], task.requestId, resolutionMultiplier);
    }
    return result;
}

async function handleChatGPTGenerateImage(task) {
    // Nối vào hàng đợi; lỗi của task trước không được làm đứt hàng đợi
    const run = chatgptMutex.then(
        () => _runChatGPTGenerateImage(task),
        () => _runChatGPTGenerateImage(task)
    );
    chatgptMutex = run.then(() => { }, () => { });
    return run;
}

async function _runChatGPTGenerateImage(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    const prompt = `Tạo hình ảnh: ${body.prompt || 'A beautiful image'}`;
    const aspectRatio = body.aspectRatio || '1:1';
    const imageInputs = body.imageInputs || [];
    
    let tabId = sessionData.chatgptSession ? sessionData.chatgptSession.tabId : null;

    if (tabId) {
        try {
            await chrome.tabs.get(tabId);
        } catch (e) {
            tabId = null;
        }
    }

    if (!tabId) {
        const tabs = await chrome.tabs.query({});
        const gptTab = tabs.find(t => t.url && t.url.includes('chatgpt.com'));
        if (gptTab) {
            tabId = gptTab.id;
        } else {
            console.log('[Komfy] Opening new ChatGPT tab...');
            const newTab = await chrome.tabs.create({ url: 'https://chatgpt.com/', active: true });
            tabId = newTab.id;
            await new Promise(res => setTimeout(res, 8000));
        }
    }

    sessionData.chatgptSession = { tabId: tabId };
    
    await chrome.tabs.update(tabId, { active: true });

    /* Chỉ khôi phục cửa sổ khi nó đang thu nhỏ. Trước đây luôn ép
     * `focused: true` nên mỗi task giật focus khỏi Komfy Studio — người dùng
     * đang thao tác trên app thì thấy giao diện như bị đơ. */
    try {
        const tabInfo = await chrome.tabs.get(tabId);
        const win = await chrome.windows.get(tabInfo.windowId);
        if (win.state === 'minimized') {
            await chrome.windows.update(tabInfo.windowId, { state: 'normal' });
        }
    } catch (e) {
        console.warn('[Komfy] Không kiểm tra được cửa sổ ChatGPT:', e.message);
    }
    await new Promise(res => setTimeout(res, 500));

    await chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: ['modules/chatgpt-isolated.js'],
        world: 'ISOLATED'
    }).catch(e => console.warn('[Komfy] Inject chatgpt script error:', e.message));
    
    console.log('[Komfy] Sending GENERATE_IMAGE_CHATGPT to tab', tabId);
    const response = await new Promise((resolve, reject) => {
        chrome.tabs.sendMessage(tabId, { action: 'GENERATE_IMAGE_CHATGPT', prompt: prompt, aspectRatio: aspectRatio, imageInputs: imageInputs }, (res) => {
            if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
            if (!res) return reject(new Error('Không có phản hồi từ tab ChatGPT'));
            resolve(res);
        });
    });
    
    if (response.ok && response.imageUrl) {
        console.log('[Komfy] Lấy ảnh thành công từ ChatGPT:', response.imageUrl);
        const fetchRes = await fetch(response.imageUrl);
        if (!fetchRes.ok) throw new Error('Không thể download ảnh từ ChatGPT');
        const buf = await fetchRes.arrayBuffer();
        const u8 = new Uint8Array(buf);
        let b = ''; const C = 8192;
        for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
        const b64 = btoa(b);
        const mime = fetchRes.headers.get('content-type') || 'image/webp';
        
        return { ok: true, status: 200, body: JSON.stringify({ imageUrl: `data:${mime};base64,${b64}` }) };
    } else {
        throw new Error('ChatGPT Error: ' + response.error);
    }
}

async function handleGrokSubmitVideo(task) {
    let result = null;
    await new Promise((resolveMutex) => {
        grokVideoMutex = grokVideoMutex.then(async () => {
            try {
                const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
                const prompt = body.prompt || 'A beautiful video';
                const grokDuration = parseInt(body.duration, 10) || 6;
                const grokAspectRatio = body.aspectRatio || '16:9';
                const grokResolution = body.resolution || '720p';
                const grokStartImage = body.startImage || null;
                const taskRequestId = task.requestId || null;

                let grokTabId = null;
                const tabs = await chrome.tabs.query({ url: '*://*.grok.com/*' });
                if (tabs.length > 0) {
                    const gTab = tabs.find(t => !t.url.includes('/login')) || tabs[0];
                    grokTabId = gTab.id;
                    await chrome.tabs.update(grokTabId, { active: true });
                    try { await chrome.windows.update(gTab.windowId, { focused: true }); } catch(e){}

                    await chrome.scripting.executeScript({
                        target: { tabId: grokTabId }, world: 'MAIN',
                        func: () => {
                            if (!window.location.pathname.endsWith('/imagine/saved') || window.location.pathname.includes('/post/')) {
                                console.log('[Komfy] Resetting to /imagine/saved via href');
                                window.location.href = 'https://grok.com/imagine/saved';
                            }
                        }
                    });
                    await new Promise(r => setTimeout(r, 4000));
                } else {
                    const newTab = await chrome.tabs.create({ url: 'https://grok.com/imagine/saved', active: true });
                    grokTabId = newTab.id;
                    await new Promise(r => setTimeout(r, 8000));
                }

                console.log('[Komfy Grok Submit] Automating UI... prompt:', prompt.substring(0, 50));
                const execResults = await chrome.scripting.executeScript({
                    target: { tabId: grokTabId }, world: 'MAIN',
                    func: async (promptText, grokStartImage, grokAspectRatio, grokDuration, grokResolution, taskRequestId) => {
                        try {
                            const sleep = ms => new Promise(r => setTimeout(r, ms));

                            const setParams = async () => {
                                const accessibleClick = async (elem) => {
                                    if (!elem) return;
                                    elem.focus();
                                    await sleep(50);
                                    elem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: false }));
                                    elem.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', keyCode: 32, bubbles: false }));
                                    elem.click();
                                };

                                const clickRadio = async (groupLabel, valueStr) => {
                                    const group = document.querySelector(`div[aria-label="${groupLabel}"]`);
                                    if (group) {
                                        const btn = Array.from(group.querySelectorAll('button[role="radio"]'))
                                            .find(b => b.textContent.includes(valueStr));
                                        if (btn && btn.getAttribute('aria-checked') !== 'true') {
                                            console.log(`[Komfy] Clicking radio: ${groupLabel} -> ${valueStr}`);
                                            await accessibleClick(btn);
                                        } else if (btn) {
                                            console.log(`[Komfy] Radio already selected: ${groupLabel} -> ${valueStr}`);
                                        } else {
                                            console.warn(`[Komfy] Radio option ${valueStr} not found in ${groupLabel}`);
                                        }
                                    } else {
                                        console.warn(`[Komfy] Group ${groupLabel} not found`);
                                    }
                                };

                                await clickRadio('Generation mode', 'Video');
                                await sleep(300);

                                await clickRadio('Video resolution', grokResolution);
                                await sleep(200);

                                await clickRadio('Video duration', grokDuration + 's');
                                await sleep(200);

                                const arBtn = document.querySelector('button[aria-label="Aspect Ratio"]');
                                if (arBtn && !arBtn.textContent.includes(grokAspectRatio)) {
                                    console.log(`[Komfy] Opening Aspect Ratio dropdown to select ${grokAspectRatio}`);
                                    await accessibleClick(arBtn);
                                    await sleep(400);
                                    
                                    const options = document.querySelectorAll('[role="menuitem"], [role="option"]');
                                    const targetOption = Array.from(options).find(opt => opt.textContent.includes(grokAspectRatio));
                                    if (targetOption) {
                                        console.log(`[Komfy] Clicking Aspect Ratio option: ${grokAspectRatio}`);
                                        await accessibleClick(targetOption);
                                    } else {
                                        console.warn(`[Komfy] Aspect Ratio option ${grokAspectRatio} not found in dropdown!`);
                                        document.body.click();
                                    }
                                    await sleep(200);
                                } else if (arBtn) {
                                    console.log(`[Komfy] Aspect Ratio already selected: ${grokAspectRatio}`);
                                } else {
                                    console.warn('[Komfy] Aspect Ratio button not found');
                                }
                            };
                            await setParams();

                            window._komfyUserId = window._komfyUserId || null;
                            if (!window._komfyFetchIntercepted) {
                                window._komfyFetchIntercepted = true;
                                const originalFetch = window.fetch;
                                window.__komfyOrigFetch = originalFetch;
                                window.fetch = async (...args) => {
                                    const resp = await originalFetch(...args);
                                    try {
                                        const clone = resp.clone();
                                        clone.text().then(text => {
                                            const match = text.match(/users\/([a-f0-9\-]{36})\//);
                                            if (match) {
                                                window._komfyUserId = match[1];
                                                console.log('[Komfy] Intercepted userId from API:', window._komfyUserId);
                                            }
                                        }).catch(()=>{});
                                    } catch (e) {}
                                    return resp;
                                };
                            }

                            if (grokStartImage) {
                                console.log('[Komfy UI] Step A: Uploading image via UI automation...');
                                
                                const uploadBtn = document.querySelector('button[aria-label="Upload"]');
                                if (uploadBtn) {
                                    uploadBtn.click();
                                    console.log('[Komfy UI] Clicked Upload (+) button');
                                    await sleep(1000);
                                }
                                
                                let fileInput = null;
                                for (let i = 0; i < 30; i++) {
                                    fileInput = document.querySelector('input[type="file"]');
                                    if (fileInput) break;
                                    await sleep(100);
                                }
                                
                                if (fileInput) {
                                    console.log('[Komfy UI] Found file input, injecting image...');
                                    const res = await fetch(grokStartImage);
                                    const blob = await res.blob();
                                    const file = new File([blob], 'komfy_start_image.jpg', { type: blob.type || 'image/jpeg' });
                                    
                                    const dt = new DataTransfer();
                                    dt.items.add(file);
                                    fileInput.files = dt.files;
                                    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
                                    await sleep(5000);
                                } else {
                                    const dropArea = Array.from(document.querySelectorAll('button'))
                                        .find(b => b.textContent.includes('Upload or drop'));
                                    if (dropArea) {
                                        const res = await fetch(grokStartImage);
                                        const blob = await res.blob();
                                        const file = new File([blob], 'komfy_start_image.jpg', { type: blob.type || 'image/jpeg' });
                                        const dt = new DataTransfer();
                                        dt.items.add(file);
                                        ['dragenter', 'dragover', 'drop'].forEach(evtName => {
                                            dropArea.dispatchEvent(new DragEvent(evtName, {
                                                bubbles: true, cancelable: true, dataTransfer: dt
                                            }));
                                        });
                                        await sleep(5000);
                                    }
                                }
                            }
                            
                            let editor = document.querySelector('.ProseMirror');
                            if (!editor) return { error: 'Grok ProseMirror editor not found' };
                            
                            editor.focus();
                            document.execCommand('selectAll', false, null);
                            document.execCommand('insertText', false, promptText);
                            await sleep(500);
                            
                            let submitBtn = document.querySelector('button[aria-label="Submit"]') || document.querySelector('button[type="submit"]');
                            if (!submitBtn || submitBtn.disabled) {
                                editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                            } else {
                                const parentForm = submitBtn.closest('form');
                                const blockNativeSubmit = (e) => { e.preventDefault(); e.stopPropagation(); };
                                if (parentForm) parentForm.addEventListener('submit', blockNativeSubmit, { capture: true, once: true });
                                submitBtn.click();
                                setTimeout(() => { if (parentForm) parentForm.removeEventListener('submit', blockNativeSubmit, { capture: true }); }, 200);
                            }
                            
                            const startTime = Date.now();
                            while (Date.now() - startTime < 15000) {
                                await sleep(500);
                                const currentUrl = window.location.href;
                                if (currentUrl.includes('/post/')) {
                                    const parts = currentUrl.split('/');
                                    const videoId = parts[parts.length - 1];
                                    let userId = window._komfyUserId || 'unknown';
                                    
                                    if (userId === 'unknown') {
                                        for (let attempt = 0; attempt < 6 && userId === 'unknown'; attempt++) {
                                            if (attempt > 0) await sleep(1000);
                                            if (window._komfyUserId) { userId = window._komfyUserId; break; }
                                            const match = document.documentElement.innerHTML.match(/assets\.grok\.com\/users\/([a-f0-9\-]{36})/);
                                            if (match) { userId = match[1]; break; }
                                            const imgs = document.querySelectorAll('img[src*="assets.grok.com/users/"]');
                                            for (const img of imgs) {
                                                const m = img.src.match(/users\/([a-f0-9\-]{36})/);
                                                if (m) { userId = m[1]; break; }
                                            }
                                        }
                                    }
                                    
                                    if (userId === 'unknown') {
                                        try {
                                            const origFetch = window.__komfyOrigFetch || window.fetch;
                                            const infoRes = await origFetch.call(window, 'https://grok.com/rest/app-chat/users/current', {
                                                method: 'GET', credentials: 'include',
                                                headers: { 'accept': 'application/json' }
                                            });
                                            if (infoRes.ok) {
                                                const infoText = await infoRes.text();
                                                const m = infoText.match(/"id"\s*:\s*"([a-f0-9\-]{36})"/) || infoText.match(/([a-f0-9\-]{36})/);
                                                if (m) {
                                                    userId = m[1];
                                                    window._komfyUserId = userId;
                                                }
                                            }
                                        } catch(e) {}
                                    }
                                    return { videoId, userId };
                                }
                            }
                            return { error: 'Timeout waiting for Grok to navigate to /post/{videoId}' };
                        } catch (e) {
                            return { error: 'UI Automation exception: ' + e.message };
                        }
                    },
                    args: [prompt, grokStartImage, grokAspectRatio, grokDuration, grokResolution, taskRequestId],
                });

                const domResult = execResults?.[0]?.result;
                console.log('[Komfy Grok Submit] DOM Result:', JSON.stringify(domResult));

                if (domResult?.error) throw new Error(domResult.error);

                let finalUserId = domResult.userId;
                if (finalUserId && finalUserId !== 'unknown') {
                    sessionData.grokUserId = finalUserId;
                } else if (sessionData.grokUserId) {
                    finalUserId = sessionData.grokUserId;
                } else {
                    console.warn('[Komfy Grok Submit] userId unknown from DOM result, trying dedicated extraction...');
                    try {
                        const userIdResults = await chrome.scripting.executeScript({
                            target: { tabId: grokTabId }, world: 'MAIN',
                            func: async () => {
                                if (window._komfyUserId) return window._komfyUserId;
                                const imgs = document.querySelectorAll('img[src*="assets.grok.com/users/"]');
                                for (const img of imgs) {
                                    const m = img.src.match(/users\/([a-f0-9\-]{36})/);
                                    if (m) return m[1];
                                }
                                const domMatch = document.documentElement.innerHTML.match(/assets\.grok\.com\/users\/([a-f0-9\-]{36})/);
                                if (domMatch) return domMatch[1];
                                try {
                                    const origFetch = window.__komfyOrigFetch || window.fetch;
                                    const res = await origFetch.call(window, 'https://grok.com/rest/app-chat/users/current', {
                                        method: 'GET', credentials: 'include',
                                        headers: { 'accept': 'application/json' }
                                    });
                                    if (res.ok) {
                                        const text = await res.text();
                                        const m = text.match(/"id"\s*:\s*"([a-f0-9\-]{36})"/) || text.match(/([a-f0-9\-]{36})/);
                                        if (m) return m[1];
                                    }
                                } catch(e) {}
                                return null;
                            }
                        });
                        const extractedId = userIdResults?.[0]?.result;
                        if (extractedId) {
                            finalUserId = extractedId;
                            sessionData.grokUserId = finalUserId;
                            console.log('[Komfy Grok Submit] ✅ Extracted userId via dedicated script:', finalUserId);
                        }
                    } catch(e) {}
                    
                    if (!finalUserId || finalUserId === 'unknown') {
                        throw new Error("Không thể trích xuất userId tự động từ giao diện Grok. Vui lòng tải lại trang.");
                    }
                }

                console.log('[Komfy Grok Submit] ✅ DOM Automation success! videoId:', domResult.videoId);

                const grokVideoUrl = `https://assets.grok.com/users/${finalUserId}/generated/${domResult.videoId}/generated_video.mp4?cache=1&dl=1`;
                console.log('[Komfy Grok Submit] Polling for video readiness:', grokVideoUrl.substring(0, 80));

                const reportGrokProgress = (percent, message) => {
                    if (!taskRequestId) return;
                    fetch('http://127.0.0.1:3120/api/internal/gen-progress', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ requestId: taskRequestId, percent, message }),
                    }).catch(() => {});
                };

                let grokFinalVideoUrl = null;
                let domPollAttempts = 0;
                const MAX_DOM_POLL = 120;

                let _domProgressInterval = null;
                if (grokTabId) {
                    _domProgressInterval = setInterval(async () => {
                        try {
                            const pollResults = await chrome.scripting.executeScript({
                                target: { tabId: grokTabId }, world: 'MAIN',
                                func: () => {
                                    const progressBar = document.querySelector('[role="progressbar"]');
                                    if (progressBar) {
                                        const val = progressBar.getAttribute('aria-valuenow');
                                        if (val) return { percent: parseInt(val, 10) };
                                    }
                                    const pulseSpans = document.querySelectorAll('span.animate-pulse');
                                    for (const span of pulseSpans) {
                                        const match = span.textContent.trim().match(/^(\d+)%$/);
                                        if (match) return { percent: parseInt(match[1], 10) };
                                    }
                                    return null;
                                },
                            });
                            const domProgress = pollResults?.[0]?.result;
                            if (domProgress && typeof domProgress.percent === 'number') {
                                reportGrokProgress(domProgress.percent, `🎬 Đang tạo video Grok... ${domProgress.percent}%`);
                            }
                        } catch (_) {}
                    }, 3000);
                }

                try {
                    while (domPollAttempts < MAX_DOM_POLL) {
                        await new Promise(r => setTimeout(r, 5000));
                        domPollAttempts++;

                        try {
                            const checkResults = await chrome.scripting.executeScript({
                                target: { tabId: grokTabId }, world: 'MAIN',
                                func: () => {
                                    const videos = document.querySelectorAll('video');
                                    for (const video of videos) {
                                        const src = video.src || video.querySelector('source')?.src;
                                        if (src && src.includes('assets.grok.com')) return { videoUrl: src };
                                    }
                                    const links = document.querySelectorAll('a[href*="assets.grok.com"]');
                                    for (const link of links) {
                                        if (link.href.includes('video') || link.href.includes('.mp4')) return { videoUrl: link.href };
                                    }
                                    const imgs = document.querySelectorAll('img[src*="assets.grok.com"]');
                                    for (const img of imgs) {
                                        const src = img.src;
                                        if (src.includes('generated') && src.includes('video')) return { videoUrl: src };
                                    }
                                    const errBox = Array.from(document.querySelectorAll('div')).find(div =>
                                        div.textContent.includes('Failed to generate') || div.textContent.includes('Cannot generate')
                                    );
                                    if (errBox) return { errorText: errBox.textContent.trim().substring(0, 200) };
                                    return { waiting: true };
                                },
                            });
                            const checkRes = checkResults?.[0]?.result;
                            if (checkRes?.videoUrl) {
                                grokFinalVideoUrl = checkRes.videoUrl;
                                console.log('[Komfy Grok Submit] Found video in DOM:', grokFinalVideoUrl.substring(0, 80));
                                break;
                            }
                            if (checkRes?.errorText) {
                                throw new Error(`Grok UI error: ${checkRes.errorText}`);
                            }
                        } catch (e) {
                            if (e.message.includes('Grok UI error')) throw e;
                        }

                        if (domPollAttempts % 3 === 0) {
                            try {
                                const headRes = await chrome.scripting.executeScript({
                                    target: { tabId: grokTabId }, world: 'MAIN',
                                    func: async (url) => {
                                        try {
                                            const res = await fetch(url, { method: 'HEAD', credentials: 'include' });
                                            return { status: res.status, ok: res.ok, contentType: res.headers.get('content-type') };
                                        } catch (e) { return { error: e.message }; }
                                    },
                                    args: [grokVideoUrl],
                                });
                                const headResult = headRes?.[0]?.result;
                                if (headResult?.ok && headResult?.contentType?.includes('video')) {
                                    grokFinalVideoUrl = grokVideoUrl;
                                    break;
                                }
                            } catch (_) {}
                        }
                    }
                } finally {
                    if (_domProgressInterval) { clearInterval(_domProgressInterval); _domProgressInterval = null; }
                }

                if (!grokFinalVideoUrl) {
                    grokFinalVideoUrl = grokVideoUrl;
                }

                reportGrokProgress(95, '⬇️ Đang tải video...');
                const downloadResults = await chrome.scripting.executeScript({
                    target: { tabId: grokTabId }, world: 'MAIN',
                    func: async (videoUrl) => {
                        try {
                            const res = await fetch(videoUrl, { credentials: 'include', redirect: 'follow' });
                            if (!res.ok) return { error: `Download HTTP ${res.status}` };
                            const buf = await res.arrayBuffer();
                            const u8 = new Uint8Array(buf);
                            let binary = '';
                            const chunkSize = 8192;
                            for (let i = 0; i < u8.length; i += chunkSize) {
                                binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunkSize));
                            }
                            const b64 = btoa(binary);
                            const mime = res.headers.get('content-type') || 'video/mp4';
                            return { base64: b64, mimeType: mime, sizeBytes: buf.byteLength };
                        } catch (e) {
                            return { error: 'Download exception: ' + e.message };
                        }
                    },
                    args: [grokFinalVideoUrl],
                });

                const dlResult = downloadResults?.[0]?.result;
                if (dlResult?.error) {
                    console.error('[Komfy Grok Submit] Browser download failed:', dlResult.error);
                    result = {
                        ok: true, status: 200,
                        body: JSON.stringify({ videoId: domResult.videoId, userId: finalUserId, videoUrl: grokFinalVideoUrl }),
                    };
                } else if (dlResult?.base64) {
                    reportGrokProgress(100, '✅ Video tạo xong!');
                    result = {
                        ok: true, status: 200,
                        body: JSON.stringify({ base64: dlResult.base64, mimeType: dlResult.mimeType || 'video/mp4' }),
                    };
                } else {
                    result = {
                        ok: true, status: 200,
                        body: JSON.stringify({ videoId: domResult.videoId, userId: finalUserId, videoUrl: grokFinalVideoUrl }),
                    };
                }
            } catch (err) {
                console.error('[Komfy] Grok Mutex Error:', err);
                result = { ok: false, status: 0, error: err.message || String(err) };
            } finally {
                resolveMutex();
            }
        }).catch(err => {
            result = { ok: false, status: 0, error: err.message || String(err) };
            resolveMutex();
        });
    });
    return result;
}

async function handleGrokGenerateVideo(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    const prompt = body.prompt || 'A beautiful video';
    const grokDuration = parseInt(body.duration, 10) || 6;
    const grokAspectRatio = body.aspectRatio || '16:9';
    const grokResolution = body.resolution || '720p';
    const grokStartImage = body.startImage || null;

    let grokTabId = null;
    const tabs = await chrome.tabs.query({ url: '*://*.grok.com/*' });
    if (tabs.length > 0) {
        const gTab = tabs.find(t => t.active && !t.url.includes('/login')) || tabs.find(t => !t.url.includes('/login')) || tabs[0];
        console.log(`[Komfy Grok] Using existing tab: ${gTab.id} (${gTab.url})`);
        grokTabId = gTab.id;
        
        await chrome.tabs.update(grokTabId, { active: true });
        try { await chrome.windows.update(gTab.windowId, { focused: true }); } catch(e){}

        if (gTab.url && gTab.url.includes('/post/')) {
            console.log('[Komfy Grok] Tab is on /post/ — navigating to /imagine/saved for clean state');
            await chrome.tabs.update(grokTabId, { url: 'https://grok.com/imagine/saved' });
            await new Promise(resolve => {
                const onUpdated = (tabId, changeInfo) => {
                    if (tabId === grokTabId && changeInfo.status === 'complete') {
                        chrome.tabs.onUpdated.removeListener(onUpdated);
                        resolve();
                    }
                };
                chrome.tabs.onUpdated.addListener(onUpdated);
                setTimeout(() => { chrome.tabs.onUpdated.removeListener(onUpdated); resolve(); }, 10000);
            });
            await new Promise(r => setTimeout(r, 2000));
            console.log('[Komfy Grok] Navigated to /imagine/saved ✅');
        }
    } else {
        console.log('[Komfy Grok] Opening new grok.com tab...');
        const newTab = await chrome.tabs.create({ url: 'https://grok.com/imagine', active: true });
        grokTabId = newTab.id;
        await new Promise(res => setTimeout(res, 12000));
    }
    sessionData.grokSession = { tabId: grokTabId };
    console.log('[Komfy Grok] Using tab:', grokTabId);

    let grokFileId = null;
    if (grokStartImage && grokStartImage.startsWith('data:')) {
        console.log('[Komfy Grok] I2V mode: uploading start image...');
        const uploadResults = await chrome.scripting.executeScript({
            target: { tabId: grokTabId },
            world: 'MAIN',
            func: async (imageDataUrl) => {
                try {
                    const [header, b64] = imageDataUrl.split(',');
                    const mime = header.match(/:(.*?);/)?.[1] || 'image/jpeg';
                    const ext = mime.includes('png') ? 'png' : 'jpg';
                    const fileName = `komfy_${Date.now()}.${ext}`;

                    const res = await fetch('https://grok.com/rest/app-chat/upload-file', {
                        method: 'POST',
                        credentials: 'include',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            fileName,
                            fileMimeType: mime,
                            fileSource: 'IMAGINE_SELF_UPLOAD_FILE_SOURCE',
                            content: b64,
                        }),
                    });

                    if (!res.ok) {
                        const errText = await res.text().catch(() => '');
                        return { error: `Upload failed: HTTP ${res.status} - ${errText.substring(0, 200)}` };
                    }

                    const data = await res.json();
                    const fileId = data?.fileMetadata?.fileId || data?.fileId || data?.id;
                    if (!fileId) {
                        return { error: 'Upload OK but no fileId. Response: ' + JSON.stringify(data).substring(0, 200) };
                    }
                    return { fileId };
                } catch (e) {
                    return { error: 'Upload exception: ' + e.message };
                }
            },
            args: [grokStartImage],
        });

        const uploadResult = uploadResults?.[0]?.result;
        if (uploadResult?.error) throw new Error(uploadResult.error);
        grokFileId = uploadResult?.fileId;
        console.log('[Komfy Grok] Upload done! fileId:', grokFileId);
    }

    console.log('[Komfy Grok] Extracting page headers...');
    const headerResults = await chrome.scripting.executeScript({
        target: { tabId: grokTabId },
        world: 'MAIN',
        func: () => {
            try {
                const headers = {};
                const cookies = document.cookie;
                const cookieObj = {};
                cookies.split(';').forEach(c => {
                    const [k, ...v] = c.trim().split('=');
                    if (k) cookieObj[k.trim()] = v.join('=');
                });

                const metaCsrf = document.querySelector('meta[name="csrf-token"]')?.content
                    || document.querySelector('meta[name="_csrf"]')?.content;
                if (metaCsrf) headers['x-csrf-token'] = metaCsrf;

                if (window.__NEXT_DATA__) {
                    const nd = window.__NEXT_DATA__;
                    const props = nd.props?.pageProps;
                    if (props?.csrfToken) headers['x-csrf-token'] = props.csrfToken;
                }

                const capturedHeaders = {};
                if (window.__komfyCapturedGrokHeaders) {
                    Object.assign(capturedHeaders, window.__komfyCapturedGrokHeaders);
                }

                return {
                    cookies: cookieObj,
                    headers: { ...headers, ...capturedHeaders },
                    hasSession: !!(cookies.includes('sso') || cookies.includes('auth') || cookies.includes('ct0')),
                    cookieKeys: Object.keys(cookieObj),
                };
            } catch (e) {
                return { error: e.message, cookies: {}, headers: {} };
            }
        },
    });

    const headerData = headerResults?.[0]?.result || {};
    console.log('[Komfy Grok] Page state — hasSession:', headerData.hasSession, '| headers:', JSON.stringify(headerData.headers));

    const taskRequestId = task.requestId || null;
    let _domProgressInterval = null;
    if (taskRequestId) {
        _domProgressInterval = setInterval(async () => {
            try {
                const pollResults = await chrome.scripting.executeScript({
                    target: { tabId: grokTabId },
                    world: 'MAIN',
                    func: () => {
                        const spans = document.querySelectorAll('span.tabular-nums');
                        for (const span of spans) {
                            const text = span.textContent.trim();
                            const match = text.match(/^(\d+)%$/);
                            if (match) return { percent: parseInt(match[1], 10) };
                        }
                        const pulseSpans = document.querySelectorAll('span.animate-pulse');
                        for (const span of pulseSpans) {
                            const match = span.textContent.trim().match(/^(\d+)%$/);
                            if (match) return { percent: parseInt(match[1], 10) };
                        }
                        return null;
                    },
                });
                const domProgress = pollResults?.[0]?.result;
                if (domProgress && typeof domProgress.percent === 'number') {
                    console.log('[Komfy Grok] DOM progress:', domProgress.percent + '%');
                    await fetch('http://127.0.0.1:3120/api/internal/gen-progress', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            requestId: taskRequestId,
                            percent: domProgress.percent,
                            message: `🎬 Đang tạo video Grok... ${domProgress.percent}%`,
                        }),
                    }).catch(() => {});
                }
            } catch (_) {}
        }, 3000);
    }

    const bgGrokHeaders = sessionData.grokHeaders || {};
    console.log('[Komfy Grok] Generating video... prompt:', prompt.substring(0, 50));
    const genResults = await chrome.scripting.executeScript({
        target: { tabId: grokTabId },
        world: 'MAIN',
        func: async (prompt, fileId, aspectRatio, duration, resolution, bgHeaders, brokerRequestId) => {
            try {
                const ASSETS_BASE = 'https://assets.grok.com/';
                const origFetch = window.__komfyOrigFetch || window.fetch;
                const gFetch = (url, opts = {}) => origFetch.call(window, url, {
                    ...opts, credentials: 'include',
                    headers: { 'content-type': 'application/json', ...bgHeaders, ...(opts.headers || {}) },
                });

                const reportProgress = (percent, message) => {
                    if (!brokerRequestId) return;
                    origFetch.call(window, 'http://127.0.0.1:3120/api/internal/gen-progress', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ requestId: brokerRequestId, percent, message }),
                    }).catch(() => {});
                };

                let parentPostId = fileId;
                if (!fileId) {
                    console.log('[Komfy Grok] Creating media post...');
                    reportProgress(1, '📝 Tạo media post...');
                    const postRes = await gFetch('https://grok.com/rest/media/post/create', {
                        method: 'POST',
                        body: JSON.stringify({ mediaType: 'MEDIA_POST_TYPE_VIDEO', prompt }),
                    });
                    if (!postRes.ok) {
                        const t = await postRes.text().catch(() => '');
                        return { error: `post/create failed: HTTP ${postRes.status} - ${t.substring(0, 200)}` };
                    }
                    const postData = await postRes.json();
                    parentPostId = postData?.post?.id;
                    if (!parentPostId) return { error: 'post/create: no post.id. ' + JSON.stringify(postData).substring(0, 200) };
                    console.log('[Komfy Grok] parentPostId:', parentPostId);
                }

                reportProgress(2, '🎬 Bắt đầu tạo video...');
                const reqBody = {
                    temporary: true,
                    modelName: 'imagine-video-gen',
                    message: `${prompt} --mode=custom`,
                    enableSideBySide: true,
                    responseMetadata: {
                        experiments: [],
                        modelConfigOverride: { modelMap: { videoGenModelConfig: {
                            parentPostId, aspectRatio,
                            videoLength: duration,
                            resolutionName: resolution,
                        }}}
                    }
                };
                if (fileId) reqBody.fileAttachments = [fileId];

                console.log('[Komfy Grok] POST /conversations/new | parentPostId:', parentPostId);
                const res = await gFetch('https://grok.com/rest/app-chat/conversations/new', {
                    method: 'POST', body: JSON.stringify(reqBody),
                });
                if (!res.ok) {
                    const t = await res.text().catch(() => '');
                    return { error: `Gen failed: HTTP ${res.status} - ${t.substring(0, 300)}` };
                }

                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                let videoUrl = null;
                let lastProgress = 0;
                let lastError = null;
                let debugChunks = [];

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });

                    const normalized = buffer.replace(/\}\s*\{/g, '}\n{');
                    const parts = normalized.split('\n');
                    buffer = parts.pop() || '';

                    for (const part of parts) {
                        const trimmed = part.trim();
                        if (!trimmed) continue;
                        debugChunks.push(trimmed.substring(0, 150));
                        try {
                            const data = JSON.parse(trimmed);
                            const svr = data?.result?.response?.streamingVideoGenerationResponse;
                            if (svr) {
                                if (typeof svr.progress === 'number') {
                                    lastProgress = svr.progress;
                                    reportProgress(svr.progress, `🎬 Đang tạo video Grok... ${svr.progress}%`);
                                    console.log('[Komfy Grok] Progress:', svr.progress + '%');
                                }
                                if (svr.videoUrl) {
                                    videoUrl = svr.videoUrl.startsWith('http') ? svr.videoUrl : ASSETS_BASE + svr.videoUrl;
                                    console.log('[Komfy Grok] ✅ Video URL:', videoUrl.substring(0, 80));
                                }
                            }
                            if (data.error) lastError = data.error;
                        } catch (_) {}
                    }
                }
                if (buffer.trim()) {
                    try {
                        const data = JSON.parse(buffer.trim());
                        const svr = data?.result?.response?.streamingVideoGenerationResponse;
                        if (svr?.videoUrl) {
                            videoUrl = svr.videoUrl.startsWith('http') ? svr.videoUrl : ASSETS_BASE + svr.videoUrl;
                        }
                    } catch (_) {}
                }

                if (videoUrl) { reportProgress(100, '✅ Video tạo xong!'); return { videoUrl }; }
                if (lastError) return { error: 'Grok error: ' + JSON.stringify(lastError) };
                return { error: 'No video URL found. Last progress: ' + lastProgress + '%. Debug: ' + debugChunks.slice(-3).join(' | ') };
            } catch (e) {
                return { error: 'Gen exception: ' + e.message };
            }
        },
        args: [prompt, grokFileId, grokAspectRatio, grokDuration, grokResolution, bgGrokHeaders, taskRequestId],
    });

    if (_domProgressInterval) {
        clearInterval(_domProgressInterval);
        _domProgressInterval = null;
    }

    const genResult = genResults?.[0]?.result;
    console.log('[Komfy Grok] Gen result:', JSON.stringify(genResult)?.substring(0, 300));

    let finalVideoUrl = genResult?.videoUrl;

    if (genResult?.error) {
        console.warn('[Komfy Grok] Internal API failed:', genResult.error);
        console.log('[Komfy Grok] Strategy 2: Running DOM automation fallback...');
        
        const domFallbackResults = await chrome.scripting.executeScript({
            target: { tabId: grokTabId },
            world: 'MAIN',
            func: async (promptText, targetRes, targetDur, targetAr) => {
                try {
                    const sleep = ms => new Promise(r => setTimeout(r, ms));
                    
                    const reactClick = (element) => {
                        if (!element) return;
                        ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(type => {
                            element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
                        });
                    };

                    console.log('[Komfy Grok] 1. Starting DOM fallback with settings:', { targetRes, targetDur, targetAr, promptText });
                    
                    if (!window.location.pathname.includes('/imagine')) {
                        window.history.pushState({}, '', '/imagine');
                        window.dispatchEvent(new Event('popstate'));
                        await sleep(3000);
                    }

                    const textarea = document.querySelector('[data-testid="chat-input"] .ProseMirror') || 
                                      document.querySelector('.tiptap, .ProseMirror') ||
                                      document.querySelector('[contenteditable="true"]');

                    if (!textarea) return { error: 'Prompt input not found on grok.com/imagine' };

                    const videoToggle = Array.from(document.querySelectorAll('button[role="radio"]')).find(b => b.textContent.trim().toLowerCase() === 'video');
                    if (videoToggle && videoToggle.getAttribute('aria-checked') !== 'true') {
                        reactClick(videoToggle);
                        await sleep(500);
                    }

                    if (targetRes) {
                        const resToggle = Array.from(document.querySelectorAll('div[aria-label="Video resolution"] button[role="radio"]')).find(b => b.textContent.includes(targetRes));
                        if (resToggle && resToggle.getAttribute('aria-checked') !== 'true') {
                            reactClick(resToggle);
                            await sleep(200);
                        }
                    }
                    
                    if (targetDur) {
                        const durToggle = Array.from(document.querySelectorAll('div[aria-label="Video duration"] button[role="radio"]')).find(b => b.textContent.includes(targetDur));
                        if (durToggle && durToggle.getAttribute('aria-checked') !== 'true') {
                            reactClick(durToggle);
                            await sleep(200);
                        }
                    }
                    
                    if (targetAr) {
                        const arBtn = document.querySelector('button[aria-label="Aspect Ratio"]');
                        if (arBtn) {
                            const currentAr = arBtn.textContent.trim();
                            if (!currentAr.includes(targetAr)) {
                                reactClick(arBtn);
                                await sleep(800);
                                
                                const roles = Array.from(document.querySelectorAll('[role]'));
                                const targetItem = roles.find(item => {
                                    const role = item.getAttribute('role') || '';
                                    const isMenuRole = role.includes('menuitem') || role.includes('option') || role.includes('radio');
                                    return isMenuRole && item.textContent && item.textContent.includes(targetAr);
                                });
                                
                                if (targetItem) {
                                    reactClick(targetItem);
                                    await sleep(500);
                                } else {
                                    reactClick(document.body);
                                }
                            }
                        }
                    }

                    textarea.focus();
                    if (textarea.tagName === 'TEXTAREA' || textarea.tagName === 'INPUT') {
                        const nativeSetter = Object.getOwnPropertyDescriptor(
                            textarea.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
                            'value'
                        )?.set;
                        if (nativeSetter) nativeSetter.call(textarea, promptText);
                        else textarea.value = promptText;
                        textarea.dispatchEvent(new Event('input', { bubbles: true }));
                        textarea.dispatchEvent(new Event('change', { bubbles: true }));
                    } else {
                        textarea.focus();
                        document.execCommand('selectAll', false, null);
                        document.execCommand('delete', false, null);
                        await sleep(100);
                        
                        const dt = new DataTransfer();
                        dt.setData('text/plain', promptText);
                        const pasteEvent = new ClipboardEvent('paste', {
                            clipboardData: dt,
                            bubbles: true,
                            cancelable: true
                        });
                        textarea.dispatchEvent(pasteEvent);
                        await sleep(300);
                        
                        if (textarea.textContent.trim() === '') {
                            document.execCommand('insertText', false, promptText);
                        }
                        if (textarea.textContent.trim() === '') {
                            textarea.innerHTML = `<p>${promptText}</p>`;
                            textarea.dispatchEvent(new Event('input', { bubbles: true }));
                        }
                    }
                    await sleep(1500);

                    let submitBtn = document.querySelector('button[type="submit"]') || document.querySelector('button[aria-label="Submit"]');
                    if (!submitBtn) {
                        const buttons = Array.from(document.querySelectorAll('button'));
                        submitBtn = buttons.find(btn => {
                            const txt = btn.textContent.trim().toLowerCase();
                            return txt.includes('generate') || txt.includes('create') || txt.includes('tạo') ||
                                   txt.includes('submit') || txt.includes('send') || txt.includes('gửi');
                        });
                    }

                    if (submitBtn) {
                        if (submitBtn.disabled) submitBtn.removeAttribute('disabled');
                        submitBtn.click();
                    }

                    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, composed: true }));
                    
                    const form = textarea.closest('form');
                    if (form) {
                        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
                    }
                    
                    return { status: 'submitted' };
                } catch (err) {
                    return { error: 'DOM Fallback exception: ' + err.message };
                }
            },
            args: [prompt, grokResolution, grokDuration + 's', grokAspectRatio],
        });

        const domResult = domFallbackResults?.[0]?.result;
        if (domResult?.error) throw new Error(domResult.error);
        console.log('[Komfy Grok] DOM prompt submitted, waiting for video generation...');

        let attempts = 0;
        while (attempts < 60) {
            await new Promise(r => setTimeout(r, 5000));
            attempts++;

            const checkResults = await chrome.scripting.executeScript({
                target: { tabId: grokTabId },
                world: 'MAIN',
                func: () => {
                    const videos = document.querySelectorAll('video');
                    for (const video of videos) {
                        const src = video.src || video.querySelector('source')?.src;
                        if (src && src.includes('assets.grok.com')) return { videoUrl: src };
                    }

                    const links = document.querySelectorAll('a[href*="assets.grok.com"]');
                    for (const link of links) {
                        if (link.href.includes('video') || link.href.includes('.mp4')) return { videoUrl: link.href };
                    }

                    const errBox = Array.from(document.querySelectorAll('div')).find(div => 
                        div.textContent.includes('Failed to generate') || 
                        div.textContent.includes('Cannot generate')
                    );
                    if (errBox) return { errorText: errBox.textContent.trim() };

                    return { waiting: true };
                }
            });

            const checkRes = checkResults?.[0]?.result;
            if (checkRes?.videoUrl) {
                finalVideoUrl = checkRes.videoUrl;
                break;
            }
            if (checkRes?.errorText) {
                throw new Error(`Grok UI showed error: ${checkRes.errorText}`);
            }
        }

        if (!finalVideoUrl) throw new Error('Video generation timed out after 5 minutes');
    }

    let result;
    if (finalVideoUrl) {
        console.log('[Komfy Grok] Downloading video:', finalVideoUrl.substring(0, 80));
        try {
            const vidFetchRes = await fetch(finalVideoUrl, { redirect: 'follow' });
            if (vidFetchRes.ok) {
                const buf = await vidFetchRes.arrayBuffer();
                const u8 = new Uint8Array(buf);
                let b = ''; const C = 8192;
                for (let i = 0; i < u8.length; i += C) b += String.fromCharCode.apply(null, u8.subarray(i, i + C));
                const b64 = btoa(b);
                const mime = vidFetchRes.headers.get('content-type') || 'video/mp4';
                result = { ok: true, status: 200, body: JSON.stringify({ base64: b64, mimeType: mime }) };
            } else {
                result = { ok: true, status: 200, body: JSON.stringify({ videoUrl: finalVideoUrl }) };
            }
        } catch (dlErr) {
            result = { ok: true, status: 200, body: JSON.stringify({ videoUrl: finalVideoUrl }) };
        }
    } else {
        throw new Error('Grok returned no video URL from API or DOM fallback');
    }
    return result;
}

async function handleBatchGenerateImages(task, lockProjectName) {
    const imgBody = typeof task.body === 'string' ? JSON.parse(task.body) : task.body;
    const imgImageInputs = imgBody.imageInputs || [];
    const prompt = imgBody.prompt || imgBody.textInput?.structuredPrompt?.parts?.[0]?.text || 'A beautiful image';
    const aspectRatio = imgBody.aspectRatio || '16:9';
    const imageType = imgBody.imageType || 'Ingredients';
    const modelName = imgBody.modelName || 'Nano Banana 2';
    const pName = imgBody.projectName || null;

    let result = null;
    let skipUiFallback = false;
    try {
        console.log('[Komfy] Image → Direct API via Electron...');
        fetch('http://127.0.0.1:3120/debug/log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msg: '[Komfy] Image → Direct API starting...' }),
        }).catch(() => {});
        result = await directGenerateImage(task);
        console.log('[Komfy] Image ✅ Direct API success!');
        fetch('http://127.0.0.1:3120/debug/log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msg: '[Komfy] Image ✅ Direct API success!' }),
        }).catch(() => {});
    } catch (directErr) {
        const errMsg = directErr.message || String(directErr);
        fetch('http://127.0.0.1:3120/debug/log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msg: '[Komfy Error] Image Direct API failed: ' + errMsg }),
        }).catch(() => {});
        if (errMsg.includes('DIRECT_API_DOWNLOAD_FAILED')) {
            console.warn('[Komfy] Image created but download failed:', errMsg.substring(0, 100), '→ NO UI fallback (avoid duplicate)');
            skipUiFallback = true;
            result = { ok: false, status: 0, error: 'Image generated but download failed.' };
        } else if (errMsg.includes('RECAPTCHA_FAILED_403') || errMsg.includes('reCAPTCHA evaluation failed') || (errMsg.includes('403') && (errMsg.includes('UNUSUAL_ACTIVITY') || errMsg.includes('reCAPTCHA')))) {
            console.warn('[Komfy] Image 403 reCAPTCHA → falling back to UI automation (CDP) for genuine token...');
            sessionData.cachedImageGenToken = null;
            sessionData.cachedImageGenAt = 0;
            sessionData.cachedRecaptchaToken = null;
            sessionData.cachedRecaptchaAt = 0;
            result = null;
        } else {
            console.warn('[Komfy] Image Direct API failed:', errMsg.substring(0, 100), '→ fallback to UI (CDP)');
            result = null;
        }
    }

    if (!result && !skipUiFallback) {
        console.log('[Komfy] Image task (UI fallback CDP) | project:', pName, '| model:', modelName, '| aspect:', aspectRatio);
        // ★ CHAY 1 LAN (fail-fast): neu loi (vd 403 reCAPTCHA) → throw ngay de bao loi len Electron app.
        //   KHONG retry (theo yeu cau: chi chay 1 lan, loi thi bao ngay).
        try {
            result = await generateImageViaUI(prompt, aspectRatio, imageType, modelName, pName, imgImageInputs, task.requestId);
        } catch (uiErr) {
            const em = uiErr.message || String(uiErr);
            fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ msg: `[Komfy IMG-UI] tao anh that bai (khong retry): ${em.substring(0, 120)}` }) }).catch(() => {});
            throw uiErr; // bao loi len ngay
        }
    }
    return result;
}

async function handleDownloadMediaBlob(task) {
    if (!sessionData.bearerToken) {
        console.log('[Komfy] DOWNLOAD: Chua co token → ensureFlowTab...');
        await ensureFlowTab(false);
        const started = Date.now();
        while (!sessionData.bearerToken && Date.now() - started < 15000) {
            await new Promise(r => setTimeout(r, 500));
        }
    }
    return await downloadBlobViaCDP(task.body);
}

async function handleFallbackStatusCheck(task) {
    if (!sessionData.bearerToken) {
        console.log('[Komfy] STATUS: Cho token (toi da 25s)...');
        const started = Date.now();
        while (!sessionData.bearerToken && Date.now() - started < 25000) {
            await new Promise(r => setTimeout(r, 500));
        }
        if (!sessionData.bearerToken) {
            throw new Error('Khong co Google session token. Vui long mo tab Google Flow va dang nhap.');
        }
    }
    return await checkStatusDirect(task.endpoint, task.body);
}

/**
 * TEST_JEV_IMAGE_FLOW — Thực hiện kịch bản tạo ảnh do người dùng yêu cầu:
 * 1. Nhập prompt: "Một con hổ đang đi trên bờ biển" (qua JEV)
 * 2. Mở settings / popover (qua JEV)
 * 3. Chọn Model: "Nano Banana Pro" (qua JEV)
 * 4. Chọn số lượng ảnh: 2 (x2) (qua JEV)
 * 5. Chọn kích thước: 9:16 (qua JEV)
 * 6. Bấm Submit tạo ảnh (qua JEV)
 */
async function handleTestJevImageFlow(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body || '{}') : (task.body || {});
    const prompt = body.prompt || 'Một con hổ đang đi trên bờ biển';
    const targetModel = body.modelName || 'Nano Banana Pro';
    const sampleCount = body.sampleCount || 'x2';
    const targetRatio = body.aspectRatio || '9:16';

    // 🔒 Bắt buộc tập trung vào đúng 1 project cố định (KOMFY_FIXED_PROJECT = '[KS] Komfy Studio')
    console.log('[TEST-JEV] 🔒 Đảm bảo tập trung vào đúng 1 project cố định...');
    const tab = await ensureFlowTab(true);
    if (!tab || !tab.id) {
        throw new Error('Không thể kết nối hoặc mở tab Flow cho project cố định.');
    }
    const tabId = tab.id;
    console.log('[TEST-JEV] Sử dụng tab Flow cố định ID:', tabId, 'URL:', tab.url);
    const steps = [];

    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
    await new Promise(r => setTimeout(r, 1200));

    try {
        await chrome.debugger.attach({ tabId }, '1.3');
    } catch (e) {
        if (e.message.includes('already')) {
            await chrome.debugger.detach({ tabId }).catch(() => {});
            await new Promise(r => setTimeout(r, 300));
            await chrome.debugger.attach({ tabId }, '1.3');
        } else throw e;
    }

    const send = (method, params) => new Promise((res, rej) => {
        chrome.debugger.sendCommand({ tabId }, method, params || {}, r => {
            if (chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message));
            else res(r);
        });
    });
    const sleep = ms => new Promise(r => setTimeout(r, ms));

    const clickAt = async (x, y) => {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await sleep(50);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await sleep(50);
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        await sleep(200);
    };

    try {
        // --- BƯỚC 1: DÙNG JEV TÌM Ô PROMPT VÀ NHẬP DỮ LIỆU ---
        console.log('[TEST-JEV] 🐅 Bước 1: Tìm ô prompt qua JEV...');
        const jevTb = await findElementViaJev(send, "Type prompt into the prompt input textbox or prompt bar");
        steps.push({ step: '1. Find Textbox', result: jevTb });

        if (!jevTb?.found) {
            throw new Error(`JEV không tìm thấy ô nhập prompt: ${jevTb?.reason || 'no-target'}`);
        }

        // Click focus textbox
        await clickAt(jevTb.x, jevTb.y);
        await sleep(200);

        // Select all & xóa nội dung cũ
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
        await sleep(50);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace' });
        await sleep(100);

        // Nhập prompt
        await send('Input.insertText', { text: prompt });
        await sleep(600);
        steps.push({ step: '1b. Type Prompt', success: true, prompt });

        // --- BƯỚC 2: DÙNG JEV MỞ MENU SETTINGS / MODEL TẠI BOTTOM BAR ---
        console.log('[TEST-JEV] ⚙️ Bước 2: Tìm nút mở Model / Settings qua JEV...');
        const jevBottomBtn = await findElementViaJev(send, "Click the model selector or settings button in the bottom bar to open settings options");
        steps.push({ step: '2. Open Settings Popover', result: jevBottomBtn });

        if (jevBottomBtn?.found) {
            await clickAt(jevBottomBtn.x, jevBottomBtn.y);
            await sleep(800);
        }

        // --- BƯỚC 3: DÙNG JEV CHỌN MODEL NANO BANANA PRO ---
        console.log(`[TEST-JEV] 🍌 Bước 3: Tìm và chọn Model "${targetModel}" qua JEV...`);
        // Kiểm tra xem có tab Image không
        const jevImgTab = await findElementViaJev(send, "Click the Image tab if not already selected");
        steps.push({ step: '3a. Image Tab Check', result: jevImgTab });
        if (jevImgTab?.found && (jevImgTab.label?.toLowerCase().includes('image') || jevImgTab.label?.toLowerCase().includes('hình'))) {
            await clickAt(jevImgTab.x, jevImgTab.y);
            await sleep(500);
        }

        // Tìm model dropdown hoặc chọn Nano Banana Pro trực tiếp
        const jevModel = await findElementViaJev(send, `Select ${targetModel} model option or click model dropdown`);
        steps.push({ step: '3b. Select Model', result: jevModel });
        if (jevModel?.found) {
            await clickAt(jevModel.x, jevModel.y);
            await sleep(600);

            // Tìm option trong menu vừa bung ra nếu có
            const jevOption = await findElementViaJev(send, `Click ${targetModel} from the open menu items`);
            if (jevOption?.found) {
                steps.push({ step: '3c. Select Option from Menu', result: jevOption });
                await clickAt(jevOption.x, jevOption.y);
                await sleep(600);
            }
        }

        // --- BƯỚC 4: DÙNG JEV CHỌN SỐ LƯỢNG ẢNH TẠO: 2 (x2) ---
        console.log(`[TEST-JEV] 🔢 Bước 4: Chọn số lượng ảnh ${sampleCount} qua JEV...`);
        const jevSample = await findElementViaJev(send, `Click the button for 2 images or ${sampleCount} count`);
        steps.push({ step: '4. Select Sample Count', result: jevSample });
        if (jevSample?.found) {
            await clickAt(jevSample.x, jevSample.y);
            await sleep(500);
        }

        // --- BƯỚC 5: DÙNG JEV CHỌN KÍCH THƯỚC ẢNH 9:16 ---
        console.log(`[TEST-JEV] 📐 Bước 5: Chọn tỷ lệ ảnh ${targetRatio} qua JEV...`);
        const jevRatio = await findElementViaJev(send, `Click the button for ${targetRatio} or portrait aspect ratio`);
        steps.push({ step: '5. Select Aspect Ratio', result: jevRatio });
        if (jevRatio?.found) {
            await clickAt(jevRatio.x, jevRatio.y);
            await sleep(500);
        }

        // Đóng popover nếu đang mở trước khi submit (bấm ngoài hoặc esc nếu cần, hoặc submit trực tiếp)
        await sleep(300);

        // --- BƯỚC 6: DÙNG JEV TÌM NÚT SUBMIT / TẠO ẢNH ---
        console.log('[TEST-JEV] 🚀 Bước 6: Tìm nút Submit qua JEV...');
        const jevSubmit = await findElementViaJev(send, "Click the submit or arrow forward button to generate the images");
        steps.push({ step: '6. Find Submit Button', result: jevSubmit });

        if (jevSubmit?.found) {
            console.log('[TEST-JEV] ✅ Bấm nút Submit tạo ảnh!');
            await clickAt(jevSubmit.x, jevSubmit.y);
            steps.push({ step: '6b. Click Submit', success: true });
        }

        return {
            ok: true,
            prompt,
            model: targetModel,
            sampleCount,
            aspectRatio: targetRatio,
            summary: 'Đã hoàn tất toàn bộ quy trình cấu hình và tạo ảnh qua JEV!',
            steps
        };
    } catch (err) {
        console.error('[TEST-JEV] ❌ Lỗi kịch bản:', err.message);
        return {
            ok: false,
            error: err.message,
            steps
        };
    } finally {
        await chrome.debugger.detach({ tabId }).catch(() => {});
    }
}

/**
 * TEST_JEV_VIDEO_FLOW — Thực hiện kịch bản tạo video do người dùng yêu cầu:
 * 1. Nhập prompt: "Tạo video một người đàn ông đang nói \"Chào mừng bạn đến với JEV\""
 * 2. Mở voice (+ button), chọn giọng Charon từ danh sách voice
 * 3. Mở settings popover
 * 4. Chuyển sang Tab Video
 * 5. Chọn model: "Omni 1.1 Flash" (hoặc "Omni Flash")
 * 6. Chọn thời lượng: 6 giây (6s)
 * 7. Chọn kích thước/tỷ lệ: 9:16 (video dọc)
 * 8. Bấm Submit tạo video
 */
async function handleTestJevVideoFlow(task) {
    const body = typeof task.body === 'string' ? JSON.parse(task.body || '{}') : (task.body || {});
    const prompt = body.prompt || 'Tạo video một người đàn ông đang nói "Chào mừng bạn đến với JEV"';
    const targetModel = body.modelName || 'Omni 1.1 Flash';
    const targetDuration = body.duration || '6s';
    const targetRatio = body.aspectRatio || '9:16';
    const targetVoice = body.voice || 'Charon';

    // 🔒 Bắt buộc tập trung vào đúng 1 project cố định (KOMFY_FIXED_PROJECT)
    console.log('[TEST-JEV-VIDEO] 🔒 Đảm bảo tập trung vào đúng 1 project cố định...');
    const tab = await ensureFlowTab(true);
    if (!tab || !tab.id) {
        throw new Error('Không thể kết nối hoặc mở tab Flow cho project cố định.');
    }
    const tabId = tab.id;
    console.log('[TEST-JEV-VIDEO] Sử dụng tab Flow cố định ID:', tabId, 'URL:', tab.url);
    const steps = [];

    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
    await new Promise(r => setTimeout(r, 1200));

    try {
        await chrome.debugger.attach({ tabId }, '1.3');
    } catch (e) {
        if (e.message.includes('already')) {
            await chrome.debugger.detach({ tabId }).catch(() => {});
            await new Promise(r => setTimeout(r, 300));
            await chrome.debugger.attach({ tabId }, '1.3');
        } else throw e;
    }

    const send = (method, params) => new Promise((res, rej) => {
        chrome.debugger.sendCommand({ tabId }, method, params || {}, r => {
            if (chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message));
            else res(r);
        });
    });
    const sleep = ms => new Promise(r => setTimeout(r, ms));

    const clickAt = async (x, y) => {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await sleep(50);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await sleep(50);
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        await sleep(200);
    };

    try {
        // --- BƯỚC 1: DÙNG JEV TÌM Ô PROMPT VÀ NHẬP DỮ LIỆU ---
        console.log('[TEST-JEV-VIDEO] ✍️ Bước 1: Tìm ô prompt qua JEV...');
        const jevTb = await findElementViaJev(send, "Type prompt into the prompt input textbox or prompt bar");
        steps.push({ step: '1. Find Textbox', result: jevTb });

        if (!jevTb?.found) {
            throw new Error(`JEV không tìm thấy ô nhập prompt: ${jevTb?.reason || 'no-target'}`);
        }

        // Click focus textbox
        await clickAt(jevTb.x, jevTb.y);
        await sleep(200);

        // Select all & xóa nội dung cũ
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
        await sleep(50);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace' });
        await sleep(100);

        // Nhập prompt
        await send('Input.insertText', { text: prompt });
        await sleep(600);
        steps.push({ step: '1b. Type Prompt', success: true, prompt });

        // --- BƯỚC 2: CHỌN GIỌNG NÓI (VOICE: CHARON) ---
        console.log(`[TEST-JEV-VIDEO] 🎙️ Bước 2: Chọn giọng nói "${targetVoice}" qua JEV...`);
        // Kiểm tra xem danh sách voice đã mở sẵn hay chưa
        let jevVoice = await findElementViaJev(send, `Click ${targetVoice} voice option from the voice list`);
        if (!jevVoice?.found) {
            // Nếu chưa mở, click nút (+) để mở menu voice
            console.log('[TEST-JEV-VIDEO] Click nút (+) để mở danh sách thành phần / voice...');
            const jevPlus = await findElementViaJev(send, "Click the add ingredients button with plus icon to open voice options");
            steps.push({ step: '2a. Click Plus Button', result: jevPlus });
            if (jevPlus?.found) {
                await clickAt(jevPlus.x, jevPlus.y);
                await sleep(600);

                // Nếu có menu hiện ra chọn "Voice" / "Audio", click Voice
                const jevVoiceMenu = await findElementViaJev(send, "Click Voice or Audio from the menu options");
                if (jevVoiceMenu?.found && jevVoiceMenu.label?.toLowerCase().includes('voice')) {
                    steps.push({ step: '2b. Click Voice Menu', result: jevVoiceMenu });
                    await clickAt(jevVoiceMenu.x, jevVoiceMenu.y);
                    await sleep(600);
                }
            }

            // Tìm lại voice Charon
            jevVoice = await findElementViaJev(send, `Click ${targetVoice} voice option from the voice list`);
        }

        steps.push({ step: '2c. Select Voice', result: jevVoice });
        if (jevVoice?.found) {
            await clickAt(jevVoice.x, jevVoice.y);
            await sleep(400);

            // Bấm nút "Add to prompt" nếu có
            const jevAddToPrompt = await findElementViaJev(send, "Click Add to prompt button to confirm selected voice");
            steps.push({ step: '2d. Add Voice to Prompt', result: jevAddToPrompt });
            if (jevAddToPrompt?.found) {
                await clickAt(jevAddToPrompt.x, jevAddToPrompt.y);
                await sleep(500);
            }
        }

        // --- BƯỚC 3: MỞ MENU SETTINGS / MODEL TẠI BOTTOM BAR ---
        console.log('[TEST-JEV-VIDEO] ⚙️ Bước 3: Mở Settings qua JEV...');
        const jevBottomBtn = await findElementViaJev(send, "Click the model selector or settings button in the bottom bar to open settings options");
        steps.push({ step: '3. Open Settings Popover', result: jevBottomBtn });
        if (jevBottomBtn?.found) {
            await clickAt(jevBottomBtn.x, jevBottomBtn.y);
            await sleep(800);
        }

        // --- BƯỚC 4: CHUYỂN SANG TAB VIDEO ---
        console.log('[TEST-JEV-VIDEO] 🎬 Bước 4: Chọn tab Video qua JEV...');
        const jevVideoTab = await findElementViaJev(send, "Click the Video tab to switch to video generation settings");
        steps.push({ step: '4. Video Tab Check', result: jevVideoTab });
        if (jevVideoTab?.found && (jevVideoTab.label?.toLowerCase().includes('video') || jevVideoTab.label?.toLowerCase().includes('phim'))) {
            await clickAt(jevVideoTab.x, jevVideoTab.y);
            await sleep(600);
        }

        // --- BƯỚC 5: CHỌN MODEL OMNI 1.1 FLASH ---
        console.log(`[TEST-JEV-VIDEO] 🤖 Bước 5: Chọn Model "${targetModel}" qua JEV...`);
        const jevModel = await findElementViaJev(send, `Select ${targetModel} model option or click model dropdown`);
        steps.push({ step: '5a. Select Model', result: jevModel });
        if (jevModel?.found) {
            await clickAt(jevModel.x, jevModel.y);
            await sleep(600);

            // Tìm option trong menu vừa bung ra nếu có
            const jevOption = await findElementViaJev(send, `Click ${targetModel} or Omni Flash from the open model menu`);
            if (jevOption?.found) {
                steps.push({ step: '5b. Select Option from Menu', result: jevOption });
                await clickAt(jevOption.x, jevOption.y);
                await sleep(600);
            }
        }

        // --- BƯỚC 6: CHỌN THỜI LƯỢNG 6 GIÂY (6s) ---
        console.log(`[TEST-JEV-VIDEO] ⏱️ Bước 6: Chọn thời lượng ${targetDuration} qua JEV...`);
        const jevDuration = await findElementViaJev(send, `Click the ${targetDuration} button for 6 seconds video duration`);
        steps.push({ step: '6. Select Duration', result: jevDuration });
        if (jevDuration?.found) {
            await clickAt(jevDuration.x, jevDuration.y);
            await sleep(500);
        }

        // --- BƯỚC 7: CHỌN TỶ LỆ 9:16 (VIDEO DỌC) ---
        console.log(`[TEST-JEV-VIDEO] 📐 Bước 7: Chọn tỷ lệ video dọc ${targetRatio} qua JEV...`);
        const jevRatio = await findElementViaJev(send, `Click the button for ${targetRatio} or vertical portrait aspect ratio`);
        steps.push({ step: '7. Select Aspect Ratio', result: jevRatio });
        if (jevRatio?.found) {
            await clickAt(jevRatio.x, jevRatio.y);
            await sleep(500);
        }

        // Chờ settle popover
        await sleep(400);

        // --- BƯỚC 8: BẤM SUBMIT TẠO VIDEO ---
        console.log('[TEST-JEV-VIDEO] 🚀 Bước 8: Tìm nút Submit qua JEV...');
        const jevSubmit = await findElementViaJev(send, "Click the submit or arrow forward button to generate the video");
        steps.push({ step: '8. Find Submit Button', result: jevSubmit });

        if (jevSubmit?.found) {
            console.log('[TEST-JEV-VIDEO] ✅ Bấm nút Submit tạo video!');
            await clickAt(jevSubmit.x, jevSubmit.y);
            steps.push({ step: '8b. Click Submit', success: true });
        }

        return {
            ok: true,
            prompt,
            model: targetModel,
            duration: targetDuration,
            aspectRatio: targetRatio,
            voice: targetVoice,
            summary: 'Đã hoàn tất toàn bộ quy trình cấu hình và tạo video qua JEV!',
            steps
        };
    } catch (err) {
        console.error('[TEST-JEV-VIDEO] ❌ Lỗi kịch bản:', err.message);
        return {
            ok: false,
            error: err.message,
            steps
        };
    } finally {
        await chrome.debugger.detach({ tabId }).catch(() => {});
    }
}
