// ============================================================
// video-gen.js — Orchestrator (refactored)
// Phu thuoc (load truoc trong background.js):
//   importScripts('modules/video-gen-settings.js')
//   importScripts('modules/video-gen-frames.js')
//   importScripts('modules/video-gen-poll.js')
// ============================================================

// UI Mutex: dam bao chi 1 task dung Flow UI tai 1 thoi diem (phase B0 → submit)
let __videoUiMutexTail = Promise.resolve();

// CDP Session Mutex: khai bao du phong neu image-gen.js chua load
if (typeof __cdpSessionMutexTail === 'undefined') {
    var __cdpSessionMutexTail = Promise.resolve();
}

// DOM Snapshot expression: chup trang thai video/ids truoc khi submit
const SNAPSHOT_EXPR = `
(function() {
    const ids = new Set();
    const videoSrcs = new Set();

    document.querySelectorAll('[data-generation-id]').forEach(el => ids.add(el.getAttribute('data-generation-id')));

    document.querySelectorAll('video').forEach(function(v) {
        [v.src, v.currentSrc, v.getAttribute('src')].forEach(function(src) {
            if (!src || src.length < 10) return;
            if (src.includes('media.getMediaUrlRedirect?name=')) {
                videoSrcs.add(src); // Them full url de ignore chinh xac trong DOM scan
                try {
                    var u = new URL(src);
                    var n = u.searchParams.get('name');
                    if (n) { ids.add('MEDIA:' + n); videoSrcs.add('MEDIA:' + n); }
                } catch(e) {}
                return;
            }
            var m2 = src.match(/ai-sandbox-videofx\\/(?:image|video)\\/([a-f0-9-]{32,36})/);
            if (m2) { ids.add(m2[1]); videoSrcs.add(src); videoSrcs.add(m2[1]); return; }
            var m = src.match(/generations\\/([a-zA-Z0-9_-]+)/);
            if (m) { ids.add(m[1]); videoSrcs.add(m[1]); return; }
            if (src.startsWith('blob:')) { videoSrcs.add(src); return; }
            if (src.startsWith('http')) { videoSrcs.add(src); }
        });
    });

    document.querySelectorAll('video source').forEach(s => {
        const src = s.getAttribute('src') || '';
        if (src && src.length > 10) videoSrcs.add(src);
    });

    const videoCount = document.querySelectorAll('video').length;
    const roleImgCount = document.querySelectorAll('[role="img"]').length;
    var gridContainer = document.querySelector('[class*="project"],[class*="grid"],[class*="gallery"],[class*="generation"]');
    var containerChildCount = gridContainer ? gridContainer.children.length : 0;

    return { ids: [...ids], videoSrcs: [...videoSrcs], videoCount, roleImgCount, containerChildCount };
})()
`;

async function generateViaUI(
    prompt,
    aspectRatio,
    projectName = null,
    videoModelKey = null,
    i2vData = null,
    targetVideoModelParam = null,
    videoType = 'Ingredients',
    imageInputs = [],
    requestId = null,
    resolutionMultiplier = 'x1'
) {
    // --- Resolve target model BEFORE mutex ---
    let targetVideoModel;
    if (targetVideoModelParam) {
        const paramLower = targetVideoModelParam.toLowerCase();
        targetVideoModel = (paramLower.includes('omni') || paramLower.includes('abra')) ? 'Omni Flash' : targetVideoModelParam;
    } else if (videoModelKey) {
        const key = videoModelKey.toLowerCase();
        targetVideoModel = (key.includes('omni') || key.includes('abra')) ? 'Omni Flash'
            : key.includes('quality') ? 'Veo 3.1 - Quality'
            : 'Veo 3.1 - Fast';
    } else {
        targetVideoModel = 'Veo 3.1 - Fast';
    }

    // ★ resolvedVideoType: Ưu tiên videoType được truyền vào (Frames / Ingredients / Video)
    // Chỉ fallback về 'Video' nếu không có i2vData và không có videoType hợp lệ.
    // KHÔNG override về 'Video' khi i2vData tồn tại — Frames mode cần select Frames subtype.
    // ★ NGOẠI LỆ: V2V (Video Edit) PHẢI dùng 'Video' mode (plain T2V) vì API Bypass
    //   không thêm ingredient vào prompt → 'Ingredients' mode sẽ chặn submit.
    //   Interceptor sẽ swap T2V → EditVideo ở tầng network.
    const resolvedVideoType = (i2vData && i2vData.isV2V)
        ? (imageInputs && imageInputs.length > 0 ? 'Ingredients' : 'Video')
        : (videoType || (i2vData ? 'Frames' : 'Video'));

    // aspectRatio is now direct (16:9, 9:16) — no orientation mapping needed

    // --- Acquire UI Mutex ---
    let releaseMutex;
    const mutexAcquired = new Promise(resolve => { releaseMutex = resolve; });
    const prevTail = __videoUiMutexTail;
    __videoUiMutexTail = mutexAcquired;
    console.log('[Komfy Video] [UI-Mutex] Waiting...');
    await prevTail;
    console.log('[Komfy Video] [UI-Mutex] ✅ Acquired.');

    // --- Acquire CDP Session Mutex ---
    let releaseCdpMutex;
    const cdpAcquired = new Promise(resolve => { releaseCdpMutex = resolve; });
    const prevCdpTail = __cdpSessionMutexTail;
    __cdpSessionMutexTail = cdpAcquired;
    console.log('[Komfy Video] [CDP-Mutex] Waiting...');
    await prevCdpTail;
    console.log('[Komfy Video] [CDP-Mutex] ✅ Acquired.');

    // --- ensureFlowTab SAU KHI co ca 2 mutex ---
    const tab = await ensureFlowTab(false, projectName);
    const tabId = tab.id;

    console.log('[Komfy Video] CDP tab:', tabId, 'orient:', aspectRatio, 'model:', targetVideoModel, 'prompt:', prompt.substring(0, 40));

    // ★ I2V: No longer force reloading the tab to support concurrent I2V generations.

    // Activate tab within window (CDP needs active tab for mouse/keyboard events)
    // Do NOT focus the Chrome window — avoid stealing OS focus from user
    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
    await new Promise(r => setTimeout(r, 800));

    // --- Attach debugger ---
    try {
        await chrome.debugger.attach({ tabId }, '1.3');
    } catch (attachErr) {
        const msg = attachErr?.message || String(attachErr);
        if (msg.toLowerCase().includes('already') || msg.toLowerCase().includes('attached')) {
            console.warn('[Komfy Video] CDP already attached, detach first...');
            await chrome.debugger.detach({ tabId }).catch(() => {});
            await new Promise(r => setTimeout(r, 500));
            await chrome.debugger.attach({ tabId }, '1.3');
        } else {
            throw attachErr;
        }
    }

    const send  = (method, params) => new Promise((res, rej) => {
        chrome.debugger.sendCommand({ tabId }, method, params || {}, result => {
            if (chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message));
            else res(result);
        });
    });
    const sleep = ms => new Promise(r => setTimeout(r, ms));

    const clickAndFocusTextbox = async () => {
        const textboxCoords = await send('Runtime.evaluate', {
            expression: `(function(){
                var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                if (tb) {
                    tb.focus();
                    var r = tb.getBoundingClientRect();
                    return {
                        found: true,
                        x: Math.round(r.left + r.width / 2),
                        y: Math.round(r.top + r.height / 2)
                    };
                }
                return { found: false };
            })()`,
            returnByValue: true, awaitPromise: false,
        });
        let coords = textboxCoords?.result?.value;
        if ((!coords || !coords.found) && typeof findElementViaJev === 'function') {
            console.log('[Komfy Video] ⚠️ Heuristic textbox search failed. Calling JEV Self-Healing...');
            const jevTb = await findElementViaJev(send, "Find the prompt input textbox or editable field to enter video prompt");
            if (jevTb && jevTb.found) {
                coords = { found: true, x: jevTb.x, y: jevTb.y, method: 'jev-self-healing' };
                console.log(`[Komfy Video] 🌟 [JEV Self-Healing] Found textbox at (${coords.x}, ${coords.y})!`);
            }
        }
        if (coords && coords.found) {
            console.log('[Komfy Video] Clicking prompt textbox at:', coords.x, coords.y);
            await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: coords.x, y: coords.y, button: 'left', clickCount: 1 });
            await sleep(80);
            await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: coords.x, y: coords.y, button: 'left', clickCount: 1 });
            await sleep(300);
        } else {
            console.warn('[Komfy Video] ⚠️ Could not find prompt textbox coordinates to click.');
        }
    };

    try {
        await chrome.scripting.executeScript({
            target: { tabId }, world: 'MAIN',
            func: () => { window.__komfy_automation_active__ = true; }
        }).catch(() => {});

        // =============================================
        // Phase 0: Pre-check — bao dam dang o project GALLERY view
        // (KHONG PHAI image/video detail view)
        //
        // Sau khi generate, Flow UI co the navigate vao detail view
        // (click vao result hoac ingredient) → bottom bar hien "Nano Banana Pro"
        // thay vi "Veo" → submit se tao ANH thay vi VIDEO.
        //
        // Fix: Detect detail view → click Done/Back bang CDP mouse events
        //      (JS .click() KHONG trigger React event handlers)
        // =============================================
        console.log('[Komfy Video] Pre-check: Reset page state...');

        for (let esc = 0; esc < 3; esc++) {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
            await send('Input.dispatchKeyEvent', { type: 'keyUp',   key: 'Escape', code: 'Escape' });
            await sleep(200);
        }

        // ★ ENSURE GALLERY VIEW
        // Sau khi generate, Flow co the navigate vao detail view (image/video).
        // Approach don gian: kiem tra URL co extra segments sau /project/{id} khong.
        // Neu co → navigate ve base project URL (gallery view).
        // Khong can detect button phuc tap — URL la indicator chinh xac nhat.
        const navResult = await send('Runtime.evaluate', {
            expression: `(function(){
                var url = window.location.href;
                // Match: /project/{id} co the theo sau boi /image/ hoac /video/ hoac bat ky sub-path nao
                var m = url.match(/(.*\\/project\\/[a-zA-Z0-9_-]+)(\\/.+)?/);
                if (!m) return { action: 'none', url: url.substring(0, 120), reason: 'not on project page' };
                var baseUrl = m[1];
                var extra = m[2] || '';
                if (extra && extra !== '/' && extra.length > 1) {
                    return { action: 'navigate', baseUrl: baseUrl, extra: extra, url: url.substring(0, 120) };
                }
                return { action: 'none', url: url.substring(0, 120), reason: 'already on gallery' };
            })()`,
            returnByValue: true,
        });
        const nav = navResult?.result?.value || {};
        console.log('[Komfy Video] Gallery check:', JSON.stringify(nav));

        if (nav.action === 'navigate') {
            console.log('[Komfy Video] ⚠️ Not on gallery! Navigating back from', nav.extra, '→', nav.baseUrl);
            await send('Runtime.evaluate', {
                expression: `window.location.href = ${JSON.stringify(nav.baseUrl)};`,
                awaitPromise: false,
            });
            // Doi page load xong
            await sleep(2000);
            for (let w = 0; w < 15; w++) {
                const ready = await send('Runtime.evaluate', {
                    expression: `!!(document.querySelector('[role="textbox"],[contenteditable="true"]') || document.querySelectorAll('button,[role="button"]').length > 3)`,
                    returnByValue: true,
                }).catch(() => null);
                if (ready?.result?.value) {
                    console.log('[Komfy Video] ✅ Gallery loaded after', (w * 500 + 2000), 'ms');
                    break;
                }
                await sleep(500);
            }
            await sleep(500);
        }

        // ★ DETECT DETAIL VIEW BY DOM
        // Flow UI can be in Image/Video Detail View with the SAME URL as gallery.
        // Detail view has a "Done" button in top-right corner, and/or a back arrow "←".
        // Bottom bar in detail view shows the image model (e.g. "Nano Banana Pro")
        // and its popover shows ONLY aspect ratio tabs — NO Image/Video tabs.
        // This causes the Video tab selection to fail completely.
        const detailViewCheck = await send('Runtime.evaluate', {
            expression: `(function(){
                var btns = document.querySelectorAll('button,[role="button"]');
                // Method 1: Look for "Done" button in top part of page
                for (var i = 0; i < btns.length; i++) {
                    var text = (btns[i].textContent||'').trim();
                    var r = btns[i].getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    if ((text === 'Done' || text === 'Xong') && r.top < 80) {
                        return { inDetailView: true, method: 'done-btn', x: r.left+r.width/2, y: r.top+r.height/2, text: text };
                    }
                }
                // Method 2: Look for back arrow / "←" in top-left
                for (var i = 0; i < btns.length; i++) {
                    var text = (btns[i].textContent||'').trim();
                    var ariaLabel = (btns[i].getAttribute('aria-label')||'').toLowerCase();
                    var r = btns[i].getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    if (r.top < 60 && r.left < 80 && (text === 'arrow_back' || text === '←' || ariaLabel.includes('back'))) {
                        return { inDetailView: true, method: 'back-btn', x: r.left+r.width/2, y: r.top+r.height/2, text: text };
                    }
                }
                // Method 3: Check for "Download" button (only in detail view)
                for (var i = 0; i < btns.length; i++) {
                    var text = (btns[i].textContent||'').trim().toLowerCase();
                    var r = btns[i].getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    if (r.top < 60 && (text.includes('download') || text === 'tải xuống')) {
                        for (var j = 0; j < btns.length; j++) {
                            var t2 = (btns[j].textContent||'').trim();
                            var r2 = btns[j].getBoundingClientRect();
                            if ((t2 === 'Done' || t2 === 'Xong') && r2.width > 0) {
                                return { inDetailView: true, method: 'download-found-done', x: r2.left+r2.width/2, y: r2.top+r2.height/2, text: t2 };
                            }
                        }
                        return { inDetailView: true, method: 'download-no-done', x: 0, y: 0 };
                    }
                }
                // Method 4: Check for play_circle (video player) — only present in video detail view
                var hasPlayCircle = false;
                for (var i = 0; i < btns.length; i++) {
                    var text = (btns[i].textContent||'').trim().toLowerCase();
                    if (text.includes('play_circle') || text.includes('play_arrow')) { hasPlayCircle = true; break; }
                }
                // Method 5: Check for "Extend" button (keyboard_double_arrow_right) — video detail view
                var hasExtend = false;
                for (var i = 0; i < btns.length; i++) {
                    var text = (btns[i].textContent||'').trim().toLowerCase();
                    if (text.includes('extend') || text.includes('keyboard_double_arrow_right')) { hasExtend = true; break; }
                }
                // Method 6: Check for "Hide history" / "Show history" (detail view sidebar)
                var hasHistoryBtn = false;
                for (var i = 0; i < btns.length; i++) {
                    var text = (btns[i].textContent||'').trim().toLowerCase();
                    if (text.includes('hide history') || text.includes('show history') || text.includes('ẩn lịch sử')) { hasHistoryBtn = true; break; }
                }
                // ★ FIX: play_circle va extend cung xuat hien o gallery view (video preview, extend button).
                // Chi tin tuong khi co >= 2 signals VA khong co textbox (detail view khong co prompt box).
                // hasHistoryBtn la signal manh nhat (chi co trong detail view sidebar).
                var signals = (hasPlayCircle ? 1 : 0) + (hasExtend ? 1 : 0) + (hasHistoryBtn ? 1 : 0);
                if (signals >= 2) {
                    var hasTb = !!(document.querySelector('[role="textbox"],[contenteditable="true"]'));
                    if (!hasTb) {
                        return { inDetailView: true, method: 'video-detail-signals', signals: signals, hasPlayCircle: hasPlayCircle, hasExtend: hasExtend, hasHistoryBtn: hasHistoryBtn, hasTb: hasTb, x: 0, y: 0 };
                    }
                }
                return { inDetailView: false };
            })()`,
            returnByValue: true,
        });
        const detailView = detailViewCheck?.result?.value || {};
        console.log('[Komfy Video] Detail view check:', JSON.stringify(detailView));

        const isV2V = i2vData && i2vData.isV2V;
        const targetVideoRefId = isV2V ? i2vData.videoRefMediaId : null;
        let isCorrectDetailView = false;

        if (isV2V && targetVideoRefId && detailView.inDetailView) {
            const checkUrl = await send('Runtime.evaluate', { expression: 'window.location.href', returnByValue: true });
            const u = checkUrl?.result?.value || '';
            if (u.includes(targetVideoRefId)) {
                isCorrectDetailView = true;
                console.log('[Komfy Video] Already in the correct detail view for V2V:', targetVideoRefId);
            }
        }

        if (detailView.inDetailView && !isCorrectDetailView) {
            console.log('[Komfy Video] ⚠️ DETAIL VIEW detected (incorrect or not V2V)! Clicking to return to gallery...');

            if (detailView.x > 0 && detailView.y > 0) {
                // Click the Done/Back button via CDP mouse events (JS .click() doesn't work on Flow)
                await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: detailView.x, y: detailView.y, button: 'left', clickCount: 1, pointerType: 'mouse' });
                await sleep(80);
                await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: detailView.x, y: detailView.y, button: 'left', clickCount: 1, pointerType: 'mouse' });
                await sleep(1500);
                console.log('[Komfy Video] ✅ Clicked "' + detailView.text + '" — waiting for gallery to load...');
            } else {
                // Fallback: press Escape multiple times + navigate to base URL
                console.log('[Komfy Video] No clickable button found, using Escape + URL navigation fallback...');
                for (let esc = 0; esc < 5; esc++) {
                    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
                    await send('Input.dispatchKeyEvent', { type: 'keyUp',   key: 'Escape', code: 'Escape' });
                    await sleep(300);
                }
                // Navigate to base project URL
                const baseUrlResult = await send('Runtime.evaluate', {
                    expression: `(function(){
                        var m = window.location.href.match(/(.*\\/project\\/[a-zA-Z0-9_-]+)/);
                        return m ? m[1] : window.location.href;
                    })()`,
                    returnByValue: true,
                });
                const baseUrl = baseUrlResult?.result?.value;
                if (baseUrl) {
                    await send('Runtime.evaluate', {
                        expression: `window.location.href = ${JSON.stringify(baseUrl)};`,
                        awaitPromise: false,
                    });
                    await sleep(2000);
                }
            }

            // Wait for gallery to be ready
            for (let gw = 0; gw < 15; gw++) {
                const galleryReady = await send('Runtime.evaluate', {
                    expression: `(function(){
                        // Gallery is ready when: textbox exists AND no "Done" button in top area
                        var hasTb = !!(document.querySelector('[role="textbox"],[contenteditable="true"]'));
                        var hasDone = false;
                        var btns = document.querySelectorAll('button,[role="button"]');
                        for (var i = 0; i < btns.length; i++) {
                            var t = (btns[i].textContent||'').trim();
                            var r = btns[i].getBoundingClientRect();
                            if ((t === 'Done' || t === 'Xong') && r.top < 80 && r.width > 0) { hasDone = true; break; }
                        }
                        return hasTb && !hasDone;
                    })()`,
                    returnByValue: true,
                }).catch(() => null);
                if (galleryReady?.result?.value) {
                    console.log('[Komfy Video] ✅ Gallery view confirmed after', gw * 500, 'ms');
                    break;
                }
                await sleep(500);
            }
            await sleep(500);
        }

        // Wait for bottom bar
        let detectedBarType = null;
        if (isCorrectDetailView) {
            detectedBarType = 'textbox';
        } else {
            const detectBottomBar = `(function(){
                var btns = document.querySelectorAll('button, [role="button"]');
                for (var i = 0; i < btns.length; i++) {
                    var r = btns[i].getBoundingClientRect();
                    var text = (btns[i].textContent||'').toLowerCase();
                    if (r.bottom > window.innerHeight - 120 && r.width > 50 &&
                        (text.includes('veo') || text.includes('video') || text.includes('omni'))) return 'veo';
                }
                for (var i = 0; i < btns.length; i++) {
                    var r = btns[i].getBoundingClientRect();
                    var text = (btns[i].textContent||'').toLowerCase();
                    if (r.bottom > window.innerHeight - 120 && r.width > 50 &&
                        (text.includes('banana') || text.includes('imagen') || /x[1-4]/.test(text))) return 'image-model';
                }
                return !!(document.querySelector('[role="textbox"],[contenteditable="true"]')) ? 'textbox' : null;
            })()`;
            for (let w = 0; w < 10; w++) {
                const barCheck = await send('Runtime.evaluate', { expression: detectBottomBar, returnByValue: true });
                detectedBarType = barCheck?.result?.value;
                if (detectedBarType) {
                    console.log('[Komfy Video] Bottom bar ready (' + detectedBarType + ') after', w * 500, 'ms');
                    break;
                }
                await sleep(500);
            }
        }

        // ★ Bottom bar not found → log diagnostics + reload + retry
        if (!detectedBarType && !isCorrectDetailView) {
            const diagResult = await send('Runtime.evaluate', {
                expression: `(function(){
                    var btns = Array.from(document.querySelectorAll('button, [role="button"]'));
                    var info = { totalBtns: btns.length, url: location.href.substring(0,80), innerH: window.innerHeight, bottomBtns: [], hasTb: !!(document.querySelector('[role="textbox"],[contenteditable="true"]')) };
                    for (var i = 0; i < btns.length; i++) {
                        var r = btns[i].getBoundingClientRect();
                        if (r.width < 10 || r.height < 10) continue;
                        if (r.bottom > window.innerHeight - 200) {
                            info.bottomBtns.push({ t: (btns[i].textContent||'').trim().substring(0,30), w: Math.round(r.width), h: Math.round(r.height), b: Math.round(r.bottom) });
                        }
                    }
                    return info;
                })()`,
                returnByValue: true,
            });
            console.warn('[Komfy Video] Bottom bar NOT found! Page diagnostics:', JSON.stringify(diagResult?.result?.value));

            // Force reload and retry
            console.log('[Komfy Video] Reloading page to recover bottom bar...');
            await send('Page.reload', { ignoreCache: true });
            await sleep(3000);
            // Wait for page to be interactive
            for (let rw = 0; rw < 20; rw++) {
                const readyCheck = await send('Runtime.evaluate', {
                    expression: `(function(){
                        var hasTb = !!(document.querySelector('[role="textbox"],[contenteditable="true"]'));
                        var btns = document.querySelectorAll('button,[role="button"]');
                        var hasBtns = false;
                        for (var i = 0; i < btns.length; i++) {
                            var r = btns[i].getBoundingClientRect();
                            if (r.width > 50 && r.height > 20) { hasBtns = true; break; }
                        }
                        return hasTb || hasBtns;
                    })()`,
                    returnByValue: true,
                }).catch(() => null);
                if (readyCheck?.result?.value) {
                    console.log('[Komfy Video] Page ready after reload (' + (rw * 500 + 3000) + 'ms)');
                    break;
                }
                await sleep(500);
            }
            await sleep(1000);
            // Retry bottom bar detection
            for (let w = 0; w < 15; w++) {
                const barCheck2 = await send('Runtime.evaluate', { expression: detectBottomBar, returnByValue: true });
                detectedBarType = barCheck2?.result?.value;
                if (detectedBarType) {
                    console.log('[Komfy Video] Bottom bar ready after reload (' + detectedBarType + ') after', w * 500, 'ms');
                    break;
                }
                await sleep(500);
            }
            if (!detectedBarType) {
                console.warn('[Komfy Video] Bottom bar STILL not found after reload — proceeding anyway...');
            }
        }

        // After exiting detail view, bottom bar may still show image model.
        // runSettingsPhase() will switch to Video mode via popover.
        if (detectedBarType === 'image-model' && !isCorrectDetailView) {
            console.log('[Komfy Video] Bottom bar shows image model — will switch to Video via popover (no navigation needed).');
        }

        // =============================================
        // Phase B0: Settings popover
        // ★ V2V cũng cần chạy settings để đảm bảo UI ở Video mode.
        //   Nếu UI ở Image mode → Create sẽ gửi batchAsyncGenerateImage
        //   thay vì batchAsyncGenerateVideoText → interceptor không bắt được.
        //   Settings sẽ chọn "Omni Flash" (mapping từ abra_edit) — interceptor
        //   sẽ override videoModelKey thành abra_edit ở tầng network.
        // =============================================
        await runSettingsPhase(send, sleep, { targetVideoModel, resolvedVideoType, aspectRatio, resolutionMultiplier });

        // =============================================
        // Phase: Snapshot truoc submit
        // Chi capture IDs cua tat ca card hien co.
        // KHONG scroll — scroll tat ca elements pha vo UI state cua Flow
        // (tab containers, textbox, dropdown panels bi reset khi scroll)
        //
        // Polling gio dung exact pendingGenId match → beforeVideoSrcs khong
        // quan trong. beforeIds chi de error detection (card moi co fail msg).
        // =============================================
        // Doi cards load truoc khi snapshot — sau page navigation, gallery cards
        // co the chua render. Neu snapshot luc nay → beforeIds rong → new-card scan
        // Doi toi da 20s cho it nhat 1 card/video/img xuat hien.
        // Sau Banana gen xong → Flow tab can them thoi gian de React render gallery.
        for (let cardWait = 0; cardWait < 40; cardWait++) {
            const hasContent = await send('Runtime.evaluate', {
                expression: `(function(){
                    var cards = document.querySelectorAll('[data-generation-id]').length;
                    var videos = document.querySelectorAll('video').length;
                    var imgs = document.querySelectorAll('img[src*="media.getMediaUrlRedirect"]').length;
                    return { cards, videos, imgs, total: cards + videos + imgs };
                })()`,
                returnByValue: true,
            });
            const c = hasContent?.result?.value || {};
            if (c.total > 0) {
                console.log('[Komfy Video] Gallery content ready:', JSON.stringify(c), '| waited:', cardWait * 500, 'ms');
                break;
            }
            if (cardWait === 39) {
                console.warn('[Komfy Video] ⚠️ No gallery content after 20s — snapshot may be empty (first run?)');
            }
            await sleep(500);
        }
        await sleep(300);
        const beforeSnap = await send('Runtime.evaluate', { expression: SNAPSHOT_EXPR, returnByValue: true, awaitPromise: false });

        // Capture tat ca [data-generation-id] hien co → "fence" cho new-card scan
        const allExistingCardIds = await send('Runtime.evaluate', {
            expression: `(function(){
                var ids = new Set();
                document.querySelectorAll('[data-generation-id]').forEach(function(el) {
                    var id = el.getAttribute('data-generation-id');
                    if (id && id.trim().length > 4) ids.add(id.trim());
                });
                document.querySelectorAll('video').forEach(function(v) {
                    [v.src, v.currentSrc].forEach(function(s) {
                        if (!s || s.length < 10) return;
                        var m = s.match(/ai-sandbox-videofx\/(?:image|video)\/([a-f0-9-]{32,36})/);
                        if (m) ids.add(m[1]);
                    });
                });
                document.querySelectorAll('img[src*="media.getMediaUrlRedirect"]').forEach(function(img) {
                    try { var n = new URL(img.src).searchParams.get('name'); if (n) ids.add(n); } catch(e) {}
                });
                return [...ids];
            })()`,
            returnByValue: true,
            awaitPromise: false,
        });

        const beforeIds            = new Set(beforeSnap?.result?.value?.ids || []);
        const beforeVideoSrcs      = new Set(beforeSnap?.result?.value?.videoSrcs || []);
        const beforeVideoCount     = beforeSnap?.result?.value?.videoCount || 0;
        const beforeContainerCount = beforeSnap?.result?.value?.containerChildCount || 0;

        (allExistingCardIds?.result?.value || []).forEach(id => beforeIds.add(id));

        console.log('[Komfy] BEFORE snapshot: cardIds=', beforeIds.size, '| videoSrcs=', beforeVideoSrcs.size);

        // =============================================
        // Phase V2V: CDP Fetch Interceptor (API Bypass)
        // ★ KHÔNG cần navigate đến detail view, KHÔNG cần Asset Picker.
        //   Cách hoạt động:
        //   1. Type prompt bình thường → Click Create
        //   2. UI gửi batchAsyncGenerateVideoText (plain T2V) với reCAPTCHA token hợp lệ
        //   3. CDP Fetch interceptor bắt request ở network level → swap URL → EditVideo
        //   4. Interceptor inject videoInput: { mediaId: videoRefMediaId } + model: abra_edit
        //   5. Request đến Google với credentials + reCAPTCHA từ UI → thành công!
        // =============================================
        if (isV2V && targetVideoRefId) {
            console.log('[Komfy Video] [V2V] ✅ CDP Fetch Interceptor mode — no Asset Picker needed. videoRefMediaId:', targetVideoRefId.substring(0, 20));
            // Stay on gallery view — CDP interceptor handles everything at network level
            isCorrectDetailView = false;
        } else if (false && isV2V && targetVideoRefId && !isCorrectDetailView) {
            // ★ OLD CODE — DISABLED. Kept for reference.
            console.log('[Komfy Video] [V2V] Opening detail view for video:', targetVideoRefId);
            let cardClicked = false;
            for (let attempt = 0; attempt < 5; attempt++) {
                const cardLoc = await send('Runtime.evaluate', {
                    expression: `(function(){
                        var targetId = ${JSON.stringify(targetVideoRefId)};
                        var card = document.querySelector('[data-generation-id="' + targetId + '"]');
                        if (card) {
                            var r = card.getBoundingClientRect();
                            return { found: true, x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) };
                        }
                        var els = document.querySelectorAll('video, img');
                        for (var i = 0; i < els.length; i++) {
                            var src = els[i].src || els[i].currentSrc || els[i].getAttribute('src') || '';
                            if (src.includes(targetId)) {
                                var p = els[i];
                                for (var j = 0; j < 5; j++) {
                                    if (p.parentElement) {
                                        p = p.parentElement;
                                        if (p.getAttribute('data-generation-id') || p.getAttribute('role') === 'option') break;
                                    }
                                }
                                var r2 = p.getBoundingClientRect();
                                return { found: true, x: Math.round(r2.left + r2.width/2), y: Math.round(r2.top + r2.height/2) };
                            }
                        }
                        return { found: false };
                    })()`,
                    returnByValue: true
                });
                const loc = cardLoc?.result?.value;
                if (loc && loc.found) {
                    console.log('[Komfy Video] [V2V] Clicking video card at:', loc.x, loc.y);
                    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: loc.x, y: loc.y, button: 'left', clickCount: 1 });
                    await sleep(80);
                    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: loc.x, y: loc.y, button: 'left', clickCount: 1 });
                    
                    // Wait for detail view URL change
                    for (let w = 0; w < 10; w++) {
                        const checkUrl = await send('Runtime.evaluate', { expression: 'window.location.href', returnByValue: true });
                        const u = checkUrl?.result?.value || '';
                        if (u.includes(targetVideoRefId)) {
                            cardClicked = true;
                            isCorrectDetailView = true;
                            console.log('[Komfy Video] [V2V] ✅ Detail view opened successfully.');
                            break;
                        }
                        await sleep(500);
                    }
                    if (cardClicked) break;
                } else {
                    console.warn('[Komfy Video] [V2V] Video card not found on page, attempt:', attempt);
                    // Scroll down a bit to load more cards
                    await send('Runtime.evaluate', { expression: 'window.scrollBy(0, 300);' });
                    await sleep(1000);
                }
            }
            if (!cardClicked) {
                console.log('[Komfy Video] [V2V] ⚠️ Video card not found in gallery DOM. Attempting direct URL navigation fallback...');
                const urlCheck = await send('Runtime.evaluate', { expression: 'window.location.href', returnByValue: true });
                const currentUrl = urlCheck?.result?.value || '';
                let targetUrl = '';
                const m = currentUrl.match(/(.*\/project\/[a-zA-Z0-9_-]+)/);
                if (m) {
                    targetUrl = m[1] + '/edit/' + targetVideoRefId;
                } else if (sessionData && sessionData.projectId) {
                    const baseDomain = currentUrl.startsWith('http') ? new URL(currentUrl).origin + '/fx/tools/flow' : 'https://labs.google/fx/tools/flow';
                    targetUrl = baseDomain + '/project/' + sessionData.projectId + '/edit/' + targetVideoRefId;
                }

                if (targetUrl) {
                    console.log('[Komfy Video] [V2V] Navigating directly to detail view:', targetUrl);
                    await send('Runtime.evaluate', {
                        expression: `window.location.href = ${JSON.stringify(targetUrl)};`,
                        awaitPromise: false,
                    });

                    // Wait for detail view to load
                    let navSuccess = false;
                    for (let w = 0; w < 20; w++) {
                        const checkUrl = await send('Runtime.evaluate', { expression: 'window.location.href', returnByValue: true });
                        const u = checkUrl?.result?.value || '';
                        if (u.includes(targetVideoRefId)) {
                            const loaded = await send('Runtime.evaluate', {
                                expression: `!!(document.querySelector('[role="textbox"],[contenteditable="true"]') || document.querySelectorAll('button,[role="button"]').length > 3)`,
                                returnByValue: true,
                            }).catch(() => null);
                            if (loaded?.result?.value) {
                                console.log('[Komfy Video] [V2V] ✅ Navigated and loaded detail view after direct URL routing.');
                                navSuccess = true;
                                isCorrectDetailView = true;
                                cardClicked = true;
                                break;
                            }
                        }
                        await sleep(500);
                    }
                    if (!navSuccess) {
                        console.warn('[Komfy Video] [V2V] Direct navigation to detail view timed out or failed to load.');
                    }
                }
            }
            if (!cardClicked) {
                throw new Error('Không tìm thấy video gốc (mediaId: ' + targetVideoRefId + ') trong gallery để thực hiện edit!');
            }
        }

        // =============================================
        // Phase I2V: Frame selection
        // =============================================
        if (i2vData) {
            if (i2vData.isV2V) {
                // ★ V2V CDP Bypass: GIỮ NGUYÊN i2vData!
                //   CDP Fetch interceptor cần data này để:
                //   1. Inject videoInput: { mediaId: videoRefMediaId } vào request body
                //   2. Swap URL: batchAsyncGenerateVideoText → batchAsyncGenerateVideoEditVideo
                //   3. Set videoModelKey = 'abra_edit'
                // KHÔNG ĐƯỢC set i2vData = null — sẽ khiến interceptor skip!
                console.log('[Komfy Video] V2V CDP Bypass: GIỮ NGUYÊN i2vData cho CDP Fetch Interceptor.');
            } else {
                // Khởi động Chiến Thuật Cài Khung Hình Lai (Hybrid Injection Strategy)
                const result = await handleI2VFrameSelection(i2vData, send, sleep);

                if (!result || !result.bypass) {
                    // DOM Injection (Local Image): XÓA cờ i2vData để ngắt mọi Fetch Interceptor!
                    // Trả lại toàn bộ luồng tạo HTTP Request gốc cho mã nguồn UI UI của Google,
                    // ngăn chặn Veo 3.1 phun ra lỗi 500 do nghi ngờ payload fake.
                    console.log('[Komfy Video] Chế độ vật lý (Local Image): ĐÃ NGẮT CDP Interceptors.');
                    i2vData = null;
                } else {
                    // API Bypass (Banana Pro): GIỮ NGUYÊN i2vData!
                    // handleI2VFrameSelection đã upload ảnh fresh + set __komfy_i2vData__ 
                    // với mediaId mới. KHÔNG được ghi đè lại bằng i2vData gốc (stale mediaId)!
                    console.log('[Komfy Video] Chế độ API Bypass (Banana Pro): GIỮ NGUYÊN Interceptors.');
                    i2vData._bypassActive = true; // ★ Flag cho downstream SKIP overwrite
                }
            }
        }

        // =============================================
        // Phase: Install Fetch Hook
        // =============================================
        // ★ Set i2vData for interceptor — interceptor se REBUILD body cho I2V endpoint
        // ★★ QUAN TRỌNG: Nếu bypass=true, __komfy_i2vData__ đã được set với FRESH mediaId
        //    bởi handleI2VFrameSelection → KHÔNG ghi đè lại bằng i2vData gốc (stale)!
        if (i2vData && i2vData.isV2V) {
            // ★ V2V: Set __komfy_i2vData__ for CDP Fetch interceptor
            const i2vBase64 = btoa(unescape(encodeURIComponent(JSON.stringify(i2vData))));
            await send('Runtime.evaluate', {
                expression: `
                (function() {
                    var i2vRaw = '${i2vBase64}';
                    window.__komfy_i2vData__ = i2vRaw
                        ? JSON.parse(decodeURIComponent(escape(atob(i2vRaw))))
                        : null;
                })()`,
                awaitPromise: false,
            });
            console.log('[Komfy Video] [V2V-PATH] Set __komfy_i2vData__ for CDP Fetch Interceptor');
        } else if (!i2vData || !i2vData._bypassActive) {
            // Trường hợp bình thường: set i2vData từ task (hoặc null nếu không phải I2V)
            const i2vBase64 = i2vData ? btoa(unescape(encodeURIComponent(JSON.stringify(i2vData)))) : '';
            await send('Runtime.evaluate', {
                expression: `
                (function() {
                    var i2vRaw = '${i2vBase64}';
                    window.__komfy_i2vData__ = i2vRaw
                        ? JSON.parse(decodeURIComponent(escape(atob(i2vRaw))))
                        : null;
                })()`,
                awaitPromise: false,
            });
        } else {
            // bypass=true: __komfy_i2vData__ đã set bởi handleI2VFrameSelection
            // với fresh mediaId → GIỮ NGUYÊN, chỉ log confirm
            console.log('[Komfy Video] [API-PATH] SKIP i2vData overwrite — fresh mediaId already set by handleI2VFrameSelection');
        }


        const currentSessionId = (requestId || '') + '_' + Date.now();
        // Set sessionId TRUOC khi install/check hook — hook se doc gia tri nay khi fetch fire
        await send('Runtime.evaluate', {
            expression: `window.__komfy_genId__ = null; window.__komfy_genSid__ = null; window.__komfy_genIdAt__ = null; window.__komfy_clickTime = null; window.__komfy_sessionId__ = ${JSON.stringify(currentSessionId)};`,
            awaitPromise: false,
        });

        // Force reinstall fetch hook moi lan generate — dam bao hook code luon
        // moi nhat (bao gom __komfy_clickTime gate). Dung __komfy_origFetch__ de
        // tranh double-wrapping khi reinstall.
        await send('Runtime.evaluate', {
            expression: `
            (function() {
                // Khoi phuc original fetch neu da wrap truoc do
                var origFetch = window.__komfy_origFetch__ || window.fetch;
                window.__komfy_origFetch__ = origFetch;
                window.__komfy_intercept__ = true;
                window.fetch = async function(...args) {
                    let url = typeof args[0]==='string'?args[0]:(args[0]?.url||'');

                    // ★ I2V: CDP Fetch handles URL swap + body rebuild at network level
                    // (bypasses CORS). JS fetch hook no longer modifies I2V requests.

                    // ★ Fetch counter — track all fetches after submit for diagnostics
                    if (window.__komfy_clickTime && url.includes('aisandbox')) {
                        window.__komfy_fetchCount__ = (window.__komfy_fetchCount__ || 0) + 1;
                        window.__komfy_fetchUrls__ = window.__komfy_fetchUrls__ || [];
                        window.__komfy_fetchUrls__.push(url.substring(url.lastIndexOf('/') + 1).substring(0, 50));
                    }

                    const res = await origFetch.apply(this, args);
                    if (url.includes('batchAsyncGenerateVideo')) {
                        try {
                            const cloned = res.clone();
                            const activeSid = window.__komfy_sessionId__;
                            // ★ CHI capture genId SAU KHI submit da click (__komfy_clickTime != null)
                            // Truoc submit, Google Flow co the fire background fetches (status check)
                            // ma response chua genId cu → gay nham video n-1
                            const isActiveSession = !!(activeSid && activeSid.length > 0 && window.__komfy_clickTime);

                            // ★ Forward response status to SW log (always, for diagnostics)
                            window.postMessage({
                                type: 'KOMFY_DEBUG_FETCH',
                                url: '[HOOK-RESPONSE] ' + url.substring(url.lastIndexOf('/') + 1) + ' status=' + res.status + ' ok=' + res.ok,
                                body: 'isActiveSession=' + isActiveSession + ' | clickTime=' + (window.__komfy_clickTime ? 'SET' : 'NULL') + ' | sid=' + (activeSid || 'none').substring(0, 20)
                            }, '*');

                            if (!res.ok && isActiveSession) {
                                window.__komfy_genError__ = 'HTTP ' + res.status + ' - ' + res.statusText;
                                console.log('[Komfy Fetch] API error: HTTP', res.status);
                                window.postMessage({
                                    type: 'KOMFY_DEBUG_FETCH',
                                    url: '[HOOK-RESPONSE-ERROR] HTTP ' + res.status,
                                    body: res.statusText || 'no status text'
                                }, '*');
                            } else if (isActiveSession) {
                                const d = await cloned.json();
                                console.log('[Komfy Fetch] batchAsyncGenerateVideo response keys:', Object.keys(d || {}));
                                const gid = d?.generationResults?.[0]?.generationId
                                    || d?.workflows?.[0]?.metadata?.primaryMediaId
                                    || d?.media?.[0]?.name
                                    || d?.generationId || d?.operationId || d?.name
                                    || (Array.isArray(d) && d[0]?.generationId)
                                    || (Array.isArray(d) && d[0]?.name);
                                if (gid) {
                                    window.__komfy_genId__    = gid;
                                    window.__komfy_genSid__   = activeSid;
                                    window.__komfy_genIdAt__  = Date.now();
                                    console.log('[Komfy Fetch] ✅ Captured genId:', gid, '| sid:', activeSid.substring(0,20), '| at:', window.__komfy_genIdAt__);
                                    window.postMessage({
                                        type: 'KOMFY_DEBUG_FETCH',
                                        url: '[HOOK-RESPONSE-OK] genId captured',
                                        body: 'genId=' + String(gid).substring(0, 40)
                                    }, '*');
                                } else {
                                    console.log('[Komfy Fetch] No genId in response:', JSON.stringify(d).substring(0, 200));
                                    window.postMessage({
                                        type: 'KOMFY_DEBUG_FETCH',
                                        url: '[HOOK-RESPONSE-NO-GENID]',
                                        body: 'keys=' + JSON.stringify(Object.keys(d || {})) + ' | data=' + JSON.stringify(d).substring(0, 300)
                                    }, '*');
                                }
                                const apiErr = d?.error?.message || d?.error?.status
                                    || (d?.generationResults?.[0]?.error?.message)
                                    || (Array.isArray(d) && d[0]?.error?.message);
                                if (apiErr) window.__komfy_genError__ = String(apiErr).substring(0, 200);
                            } else if (!isActiveSession && url.includes('batchAsyncGenerateVideo')) {
                                console.log('[Komfy Fetch] Ignored pre-submit fetch (clickTime not set)');
                            }
                        } catch(e) {
                            console.log('[Komfy Fetch] Parse error:', e.message);
                        }
                    }
                    return res;
                };
                console.log('[Komfy Fetch] Hook (re)installed, sessionId:', window.__komfy_sessionId__);
            })()`,
            awaitPromise: false,
        });

        // Force update i2vData + reset session state
        if (!i2vData || !i2vData._bypassActive) {
            const i2vBase64_2 = i2vData ? btoa(unescape(encodeURIComponent(JSON.stringify(i2vData)))) : '';
            await send('Runtime.evaluate', {
                expression: `
                (function() {
                    var i2vRaw2 = '${i2vBase64_2}';
                    window.__komfy_i2vData__ = i2vRaw2
                        ? JSON.parse(decodeURIComponent(escape(atob(i2vRaw2))))
                        : null;
                    window.__komfy_genId__  = null;
                    window.__komfy_genSid__ = window.__komfy_sessionId__;
                    window.__komfy_i2vSwapDone__ = false;
                })()`,
                awaitPromise: false,
            });
        } else {
            // bypass=true: chỉ reset session state, KHÔNG ghi đè i2vData
            await send('Runtime.evaluate', {
                expression: `
                (function() {
                    window.__komfy_genId__  = null;
                    window.__komfy_genSid__ = window.__komfy_sessionId__;
                    window.__komfy_i2vSwapDone__ = false;
                })()`,
                awaitPromise: false,
            });
        }

        // ★ FALLBACK: Lang nghe message KOMFY_GENERATION_CAPTURED tu content_fetch_interceptor
        // Sau page reload, Flow's JS co the save reference den window.fetch TRUOC khi
        // fetch hook cua chung ta duoc install → fetch hook bi bypass.
        // content_fetch_interceptor.js (run_at document_start) luon intercept duoc
        // va post message KOMFY_GENERATION_CAPTURED → listener nay capture genId.
        await send('Runtime.evaluate', {
            expression: `
            (function() {
                // Remove old listener neu co (tranh duplicate)
                if (window.__komfy_msgListener__) {
                    window.removeEventListener('message', window.__komfy_msgListener__);
                }
                window.__komfy_msgListener__ = function(event) {
                    if (event.data && event.data.type === 'KOMFY_GENERATION_CAPTURED' && event.data.generationId) {
                        // Chi capture SAU khi submit (clickTime != null)
                        if (!window.__komfy_clickTime) {
                            console.log('[Komfy Msg] Ignored pre-submit genId:', event.data.generationId.substring(0,25));
                            return;
                        }
                        // Khong ghi de neu fetch hook da capture (fetch hook co priority cao hon)
                        if (window.__komfy_genId__ && window.__komfy_genIdAt__) {
                            console.log('[Komfy Msg] genId already captured by fetch hook, skipping message');
                            return;
                        }
                        window.__komfy_genId__   = event.data.generationId;
                        window.__komfy_genSid__  = window.__komfy_sessionId__;
                        window.__komfy_genIdAt__ = Date.now();
                        console.log('[Komfy Msg] ✅ Captured genId via message fallback:', event.data.generationId.substring(0,30));
                    }
                };
                window.addEventListener('message', window.__komfy_msgListener__);
                console.log('[Komfy Msg] Message listener installed for KOMFY_GENERATION_CAPTURED');
            })()`,
            awaitPromise: false,
        });

        // Reset error capture
        const scriptEval = async (func, args = []) => {
            try {
                const results = await chrome.scripting.executeScript({
                    target: { tabId }, world: 'MAIN', func, args,
                });
                return results?.[0]?.result;
            } catch (e) {
                console.warn('[Komfy Video] scriptEval error:', e.message);
                return undefined;
            }
        };
        await scriptEval(() => { window.__komfy_genError__ = null; });

        // =============================================
        // Phase: Assert Video mode BEFORE paste (SAFETY GATE)
        // Phai chay TRUOC khi paste images — neu chay SAU, openPopover()
        // co the reset UI state va xoa tat ca images vua paste.
        // =============================================
        await assertVideoMode(send, sleep, { resolvedVideoType });

        // =============================================
        // Phase 1: Focus textbox (can truoc khi paste images)
        // =============================================
        let tbFound = false;
        for (let tb = 0; tb < 6; tb++) {
            const focusOk = (await send('Runtime.evaluate', {
                expression: `(function(){
                    var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                    if (!tb) return false;
                    tb.focus();
                    return true;
                })()`,
                returnByValue: true, awaitPromise: false,
            }))?.result?.value;
            if (focusOk) { tbFound = true; break; }
            console.log('[Komfy Video] Textbox not ready (' + (tb + 1) + '/6)');
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
            await send('Input.dispatchKeyEvent', { type: 'keyUp',   key: 'Escape', code: 'Escape' });
            await sleep(500);
        }
        if (!tbFound) throw new Error('Khong tim thay textbox sau 3s retry!');
        await sleep(200);

        // =============================================
        // Phase 2: PASTE IMAGES TRƯỚC (nếu có)
        // Thu tu dung: paste anh → doi upload → verify →
        //              type prompt → submit NGAY.
        // Neu type prompt truoc roi paste anh sau, co race condition
        // khien submit xay ra truoc khi anh san sang.
        // =============================================
        const isVideoIngredients = (resolvedVideoType === 'Ingredients');
        const expectedImageCount = (imageInputs && imageInputs.length > 0) ? imageInputs.length : 0;

        if (expectedImageCount > 0) {
            console.log('[Komfy Video] [STEP 2] Pasting', expectedImageCount, 'image(s) BEFORE typing prompt...');

            if (typeof clearExistingIngredients === 'function') {
                await clearExistingIngredients(send, sleep);
            }

            const baselineCount = isVideoIngredients ? await getIngredientCount(send) : 0;
            const targetCount = baselineCount + expectedImageCount;

            const payloads = imageInputs.map(imgData => {
                if (!imgData || !imgData.startsWith('data:')) return null;
                const imgBase64 = imgData.split(',')[1];
                const mimeMatch = imgData.match(/^data:([^;]+);/);
                const imgMime = mimeMatch ? mimeMatch[1] : 'image/png';
                return { b64: imgBase64, mime: imgMime };
            }).filter(Boolean);

            if (payloads.length === 0) {
                console.warn('[Komfy Video] [STEP 2] ⚠️ No valid image payloads! Skipping paste.');
            } else {
                // Click vat ly vao textbox truoc khi paste
                const tbCoordRes = await send('Runtime.evaluate', {
                    expression: `(function(){
                        var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                        if (tb) { var r = tb.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; }
                        return null;
                    })()`,
                    returnByValue: true
                });
                const tbCoord = tbCoordRes?.result?.value;
                if (tbCoord && tbCoord.x && tbCoord.y) {
                    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: tbCoord.x, y: tbCoord.y, button: 'left', clickCount: 1 });
                    await sleep(60);
                    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tbCoord.x, y: tbCoord.y, button: 'left', clickCount: 1 });
                    await sleep(200);
                }

                // Bulk paste tat ca images cung luc
                const pasteResult = await send('Runtime.evaluate', {
                    expression: `(async function(){
                        try {
                            var dt = new DataTransfer();
                            var payloads = ${JSON.stringify(payloads)};
                            for (var i=0; i<payloads.length; i++) {
                                var p = payloads[i];
                                var byteChars = atob(p.b64);
                                var arr = new Uint8Array(byteChars.length);
                                for (var j=0; j<byteChars.length; j++) arr[j] = byteChars.charCodeAt(j);
                                var blob = new Blob([arr], {type: p.mime});
                                var ext = p.mime.split('/')[1] || 'png';
                                var file = new File([blob], 'ingredient_' + Date.now() + '_' + i + '.' + ext, {type: p.mime, lastModified: Date.now()});
                                dt.items.add(file);
                            }
                            var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                            if (!tb) return 'no-textbox';
                            tb.focus();
                            tb.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
                            return 'pasted ' + payloads.length + ' image(s)';
                        } catch(e) { return 'error: ' + e.message; }
                    })()`,
                    returnByValue: true,
                    awaitPromise: true,
                });
                console.log('[Komfy Video] [STEP 2] Bulk paste result:', pasteResult?.result?.value);

                // Doi upload hoan tat (90s cho mang cham)
                if (typeof waitForUploadsComplete === 'function') {
                    console.log('[Komfy Video] [STEP 2] Waiting for uploads... targetCount:', targetCount);
                    const uploadOk = await waitForUploadsComplete(send, targetCount, 90000, true);
                    if (!uploadOk) {
                        // Timeout — nhung kiem tra lai: neu submit button ENABLED va khong co loading
                        // thi anh da upload xong, chi la image count detection bi miss
                        const fallbackCheck = await send('Runtime.evaluate', {
                            expression: `(function(){
                                var btns = document.querySelectorAll('button,[role="button"]');
                                for (var i = 0; i < btns.length; i++) {
                                    var label = (btns[i].getAttribute('aria-label')||'').toLowerCase();
                                    var text = (btns[i].textContent||'').toLowerCase().trim();
                                    if (label.includes('create') || label.includes('send') || label.includes('generate') ||
                                        text.includes('arrow_forward') || text.includes('send')) {
                                        var disabled = btns[i].disabled || btns[i].getAttribute('aria-disabled') === 'true';
                                        return { found: true, disabled: disabled, text: text.substring(0,30) };
                                    }
                                }
                                return { found: false };
                            })()`,
                            returnByValue: true,
                        });
                        const fb = fallbackCheck?.result?.value || {};
                        if (fb.found && !fb.disabled) {
                            console.warn('[Komfy Video] [STEP 2] ⚠️ Upload timeout but submit button ENABLED — proceeding (images likely uploaded, detection missed)');
                        } else {
                            throw new Error('Timeout: Chua upload du ' + targetCount + ' anh sau 90s. Submit button: ' +
                                (fb.found ? (fb.disabled ? 'DISABLED' : 'enabled') : 'not found') + '. Da huy phien tao.');
                        }
                    }
                    console.log('[Komfy Video] [STEP 2] ✅ All ingredient uploads complete.');
                    await sleep(500);
                } else {
                    console.warn('[Komfy Video] [STEP 2] ⚠️ Missing waitForUploadsComplete, fallback sleep.');
                    await sleep(5000);
                }

                // PRE-SUBMIT GATE: Xac nhan so anh thuc te tren UI
                let gatePass = false;
                for (let gateAttempt = 0; gateAttempt < 3 && !gatePass; gateAttempt++) {
                    const actualCount = await getIngredientCount(send);
                    console.log('[Komfy Video] [PRE-SUBMIT GATE] attempt', gateAttempt,
                        '| actual:', actualCount, '| expected:', expectedImageCount);

                    if (actualCount >= expectedImageCount) {
                        gatePass = true;
                        console.log('[Komfy Video] [PRE-SUBMIT GATE] ✅ All', expectedImageCount, 'image(s) confirmed on UI.');
                    } else {
                        console.warn('[Komfy Video] [PRE-SUBMIT GATE] ⚠️ Only', actualCount, '/', expectedImageCount,
                            'images — waiting 3s...');
                        await sleep(3000);

                        // Retry paste o lan thu 2
                        if (gateAttempt === 1) {
                            console.log('[Komfy Video] [PRE-SUBMIT GATE] Retrying bulk paste...');
                            await send('Runtime.evaluate', {
                                expression: `(function(){
                                    var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                                    if (tb) { tb.focus(); return true; } return false;
                                })()`,
                                returnByValue: true,
                            });
                            await sleep(200);
                            await send('Runtime.evaluate', {
                                expression: `(async function(){
                                    try {
                                        var dt = new DataTransfer();
                                        var payloads = ${JSON.stringify(payloads)};
                                        for (var i=0; i<payloads.length; i++) {
                                            var p = payloads[i];
                                            var byteChars = atob(p.b64);
                                            var arr = new Uint8Array(byteChars.length);
                                            for (var j=0; j<byteChars.length; j++) arr[j] = byteChars.charCodeAt(j);
                                            var blob = new Blob([arr], {type: p.mime});
                                            var ext = p.mime.split('/')[1] || 'png';
                                            var file = new File([blob], 'retry_' + Date.now() + '_' + i + '.' + ext, {type: p.mime, lastModified: Date.now()});
                                            dt.items.add(file);
                                        }
                                        var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                                        if (!tb) return 'no-textbox';
                                        tb.focus();
                                        tb.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
                                        return 'retried ' + payloads.length;
                                    } catch(e) { return 'error: ' + e.message; }
                                })()`,
                                returnByValue: true,
                                awaitPromise: true,
                            });
                            if (typeof waitForUploadsComplete === 'function') {
                                await waitForUploadsComplete(send, expectedImageCount, 30000);
                            } else {
                                await sleep(5000);
                            }
                        }
                    }
                }

                if (!gatePass) {
                    const finalCount = await getIngredientCount(send);
                    if (finalCount < expectedImageCount) {
                        // Fallback: kiem tra submit button — neu enabled thi anh da upload xong
                        const submitCheck = await send('Runtime.evaluate', {
                            expression: `(function(){
                                var btns = document.querySelectorAll('button,[role="button"]');
                                for (var i = 0; i < btns.length; i++) {
                                    var label = (btns[i].getAttribute('aria-label')||'').toLowerCase();
                                    var text = (btns[i].textContent||'').toLowerCase().trim();
                                    if (label.includes('create') || label.includes('send') || label.includes('generate') ||
                                        text.includes('arrow_forward') || text.includes('send')) {
                                        return { found: true, disabled: !!(btns[i].disabled || btns[i].getAttribute('aria-disabled') === 'true') };
                                    }
                                }
                                return { found: false };
                            })()`,
                            returnByValue: true,
                        });
                        const sc = submitCheck?.result?.value || {};
                        if (sc.found && !sc.disabled) {
                            console.warn('[Komfy Video] [PRE-SUBMIT GATE] ⚠️ Only', finalCount, '/', expectedImageCount,
                                'images detected but submit button ENABLED — proceeding anyway');
                        } else {
                            throw new Error(
                                'PRE-SUBMIT GATE FAILED: Chi co ' + finalCount + '/' + expectedImageCount +
                                ' anh tren Google Flow UI. Vui long thu lai.'
                            );
                        }
                    }
                }
            }
        }

        // =============================================
        // Phase 3: TYPE PROMPT (ngay truoc submit)
        // Type prompt CUOI CUNG — sau khi images da san sang —
        // de dam bao submit gui ca prompt + images cung luc.
        // =============================================
        // Re-focus textbox (paste co the da thay doi focus)
        await clickAndFocusTextbox();

        // Clear text + type prompt
        // ★ Khi co ingredient images: KHONG dung Ctrl+A + Backspace (se xoa ca images!)
        // Thay vao do: dung JS xoa text nodes, giu lai image elements
        if (expectedImageCount === 0) {
            // Focus, select all, delete and insert text via JS execCommand (robust in background)
            await send('Runtime.evaluate', {
                expression: `(function(){
                    var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                    if (tb) {
                        tb.focus();
                        var sel = window.getSelection();
                        var range = document.createRange();
                        range.selectNodeContents(tb);
                        sel.removeAllRanges();
                        sel.addRange(range);
                        document.execCommand('delete');
                        
                        // Dispatch beforeinput for Slate.js state synchronization
                        tb.dispatchEvent(new InputEvent('beforeinput', {
                            inputType: 'insertText',
                            data: ${JSON.stringify(prompt)},
                            bubbles: true,
                            cancelable: true,
                            composed: true
                        }));
                        
                        document.execCommand('insertText', false, ${JSON.stringify(prompt)});
                        tb.dispatchEvent(new Event('input', { bubbles: true }));
                        tb.dispatchEvent(new Event('change', { bubbles: true }));
                        return true;
                    }
                    return false;
                })()`,
                returnByValue: true
            });
            await sleep(300);
        } else {
            // Khi co ingredient images: Di chuyen cursor ve cuoi textbox (sau images) va insert text
            await send('Runtime.evaluate', {
                expression: `(function(){
                    var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                    if (tb) {
                        tb.focus();
                        var sel = window.getSelection();
                        var range = document.createRange();
                        range.selectNodeContents(tb);
                        range.collapse(false); // collapse to end
                        sel.removeAllRanges();
                        sel.addRange(range);
                        
                        // Dispatch beforeinput for Slate.js state synchronization
                        tb.dispatchEvent(new InputEvent('beforeinput', {
                            inputType: 'insertText',
                            data: ${JSON.stringify(prompt)},
                            bubbles: true,
                            cancelable: true,
                            composed: true
                        }));
                        
                        document.execCommand('insertText', false, ${JSON.stringify(prompt)});
                        tb.dispatchEvent(new Event('input', { bubbles: true }));
                        tb.dispatchEvent(new Event('change', { bubbles: true }));
                        return true;
                    }
                    return false;
                })()`,
                returnByValue: true,
            });
            await sleep(300);
        }
        await sleep(200);
        
        // ★ Verify prompt was actually typed — execCommand may not sync with Slate.js
        const promptVerify = (await send('Runtime.evaluate', {
            expression: `(function(){
                var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                return tb ? (tb.textContent || '').trim() : '';
            })()`,
            returnByValue: true,
        }))?.result?.value || '';
        
        if (promptVerify.length < 3) {
            console.log('[Komfy Video] [STEP 3] Typing prompt via trusted CDP Input.insertText fallback (textbox="' + promptVerify + '")');
            // Clear textbox first via CDP keyboard
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2 /* Ctrl */ });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
            await sleep(100);
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace' });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace' });
            await sleep(100);
            // Type via CDP Input.insertText — triggers trusted browser input events
            await send('Input.insertText', { text: prompt });
            await sleep(300);
            const verify2 = (await send('Runtime.evaluate', {
                expression: `(function(){
                    var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                    return tb ? (tb.textContent || '').trim() : '';
                })()`,
                returnByValue: true,
            }))?.result?.value || '';
            console.log('[Komfy Video] [STEP 3] CDP Input.insertText result: "' + verify2.substring(0, 40) + '" (len=' + verify2.length + ')');
        }
        
        console.log('[Komfy Video] [STEP 3] Typed prompt:', prompt.substring(0, 40),
            '| images:', expectedImageCount);

        // =============================================
        // Phase 3.5: V2V — Add uploaded video as ingredient via native UI (best-effort)
        // Flow: Click "+" → "Video" tab → Chọn video (mediaId) → "Add to Prompt"
        // =============================================
        if (isV2V && targetVideoRefId) {
            console.log('[Komfy Video] [V2V-UI] Starting best-effort video ingredient injection via native UI...');
            console.log('[Komfy Video] [V2V-UI] Target videoRefMediaId:', targetVideoRefId);

            // Step 1: Find and click the "+" button
            let plusBtnClicked = false;
            for (let attempt = 0; attempt < 3 && !plusBtnClicked; attempt++) {
                const plusResult = await send('Runtime.evaluate', {
                    expression: `(function(){
                        var btns = document.querySelectorAll('button, [role="button"], [aria-label*="add" i], [aria-label*="plus" i]');
                        var vh = window.innerHeight;
                        for (var i = 0; i < btns.length; i++) {
                            var b = btns[i];
                            var r = b.getBoundingClientRect();
                            if (r.width < 1 || r.height < 1) continue;
                            if (r.top < vh * 0.5) continue;
                            var t = (b.textContent || '').replace(/[\\n\\r\\s]+/g, '').toLowerCase();
                            var label = (b.getAttribute('aria-label') || '').toLowerCase();
                            if (t.indexOf('add_2') >= 0 || t === 'add' || t === '+' || label.includes('add') || label.includes('insert') || label.includes('plus')) {
                                return {found:true, x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), t:t.substring(0,20)};
                            }
                        }
                        return {found:false};
                    })()`,
                    returnByValue: true,
                });
                const plusBtn = plusResult?.result?.value;
                console.log('[Komfy Video] [V2V-UI] "+" button attempt', attempt, ':', JSON.stringify(plusBtn));

                if (plusBtn?.found) {
                    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: plusBtn.x, y: plusBtn.y, button: 'left', clickCount: 1 });
                    await sleep(80);
                    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: plusBtn.x, y: plusBtn.y, button: 'left', clickCount: 1 });
                    await sleep(1500);
                    plusBtnClicked = true;
                    console.log('[Komfy Video] [V2V-UI] Clicked "+" at', plusBtn.x, plusBtn.y);
                } else {
                    console.warn('[Komfy Video] [V2V-UI] "+" not found, attempt', attempt);
                    await sleep(500);
                }
            }

            if (!plusBtnClicked) {
                console.error('[Komfy Video] [V2V-UI] Could not find "+" button');
            } else {
                // Step 2 & 3: Navigate to Uploads tab → find and click the uploaded video
                // ★ Priority order: 'upload' first (video just uploaded lives here)
                const tabsToTry = [
                    { key: 'upload', match: ['upload', 'tải lên', 'tải'] },
                    { key: 'video', match: ['video'] },
                    { key: 'all', match: ['all', 'tất cả', 'tất'] }
                ];
                let videoSelected = false;
                
                for (const tab of tabsToTry) {
                    if (videoSelected) break;
                    console.log(`[Komfy Video] [V2V-UI] Trying tab: ${tab.key}...`);
                    
                    // Click the tab
                    const tabResult = await send('Runtime.evaluate', {
                        expression: `(function(){
                            var matches = ${JSON.stringify(tab.match)};
                            var tabs = document.querySelectorAll('[role="tab"]');
                            for (var i = 0; i < tabs.length; i++) {
                                var t = (tabs[i].textContent || '').toLowerCase().trim();
                                for (var m = 0; m < matches.length; m++) {
                                    if (t.includes(matches[m])) {
                                        var r = tabs[i].getBoundingClientRect();
                                        if (r.left < 200) continue;
                                        return { found: true, x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) };
                                    }
                                }
                            }
                            var els = document.querySelectorAll('button, div, span, a');
                            for (var j = 0; j < els.length; j++) {
                                var t2 = (els[j].textContent || '').toLowerCase().trim();
                                var r2 = els[j].getBoundingClientRect();
                                if (r2.width === 0 || r2.height === 0) continue;
                                if (r2.left < 200) continue;
                                if (r2.width > 200) continue;
                                for (var m = 0; m < matches.length; m++) {
                                    if (t2.includes(matches[m]) && r2.height < 60) {
                                        return { found: true, x: Math.round(r2.left + r2.width/2), y: Math.round(r2.top + r2.height/2) };
                                    }
                                }
                            }
                            return { found: false };
                        })()`,
                        returnByValue: true,
                    });
                    
                    if (tabResult?.result?.value?.found) {
                        const vt = tabResult.result.value;
                        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: vt.x, y: vt.y, button: 'left', clickCount: 1 });
                        await sleep(80);
                        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: vt.x, y: vt.y, button: 'left', clickCount: 1 });
                        console.log(`[Komfy Video] [V2V-UI] ✅ Tab clicked: ${tab.key}`);
                    } else {
                        console.warn(`[Komfy Video] [V2V-UI] Tab not found: ${tab.key}`);
                        continue;
                    }
                    
                    // ★ Retry loop — wait for picker content to load (thumbnails can be slow)
                    const videoMediaId = targetVideoRefId;
                    for (let retryAttempt = 0; retryAttempt < 6 && !videoSelected; retryAttempt++) {
                        await sleep(retryAttempt === 0 ? 2000 : 1500); // First attempt 2s, then 1.5s
                        
                        const selectResult = await send('Runtime.evaluate', {
                            expression: `(function(){
                                var targetId = ${JSON.stringify(videoMediaId)};
                                
                                // ★ DIAGNOSTIC: Log all visible items in picker area (right side)
                                var allItems = document.querySelectorAll('[role="option"], [role="listitem"], [role="gridcell"]');
                                var visibleItems = [];
                                for (var d = 0; d < allItems.length && d < 20; d++) {
                                    var dr = allItems[d].getBoundingClientRect();
                                    if (dr.width > 0 && dr.height > 0 && dr.left > 200) {
                                        var text = (allItems[d].textContent || '').trim().substring(0, 40);
                                        var html = (allItems[d].innerHTML || '').substring(0, 100);
                                        visibleItems.push({role: allItems[d].getAttribute('role'), text: text, hasImg: !!allItems[d].querySelector('img'), hasVideo: !!allItems[d].querySelector('video'), left: Math.round(dr.left)});
                                    }
                                }
                                
                                // Strategy 0: Find role='option' items in picker modal (left > 200)
                                var options = Array.from(document.querySelectorAll('[role="option"]')).filter(function(o) {
                                    var r = o.getBoundingClientRect();
                                    return r.width > 0 && r.height > 0 && r.left > 200;
                                });
                                
                                // Strategy 0a: Match by mediaId in innerHTML
                                for (var k = 0; k < options.length; k++) {
                                    var opt = options[k];
                                    var r = opt.getBoundingClientRect();
                                    var html = opt.innerHTML || '';
                                    if (html.includes(targetId)) {
                                        return { found: true, method: 'role-option-mediaId', x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), tag: 'option', diag: visibleItems };
                                    }
                                }
                                
                                // Strategy 1: Find by mediaId in src/attributes
                                var allMedia = document.querySelectorAll('img, video, [data-media-id]');
                                for (var i = 0; i < allMedia.length; i++) {
                                    var el = allMedia[i];
                                    var r = el.getBoundingClientRect();
                                    if (r.left < 200) continue;
                                    var src = el.src || el.getAttribute('data-media-id') || '';
                                    if (src.includes(targetId)) {
                                        var target = el;
                                        for (var p = 0; p < 8; p++) {
                                            if (!target.parentElement) break;
                                            var role = target.parentElement.getAttribute('role');
                                            var cursor = window.getComputedStyle(target.parentElement).cursor;
                                            if (role === 'option' || role === 'listitem' || role === 'button' || cursor === 'pointer') {
                                                target = target.parentElement;
                                                break;
                                            }
                                            target = target.parentElement;
                                        }
                                        var r2 = target.getBoundingClientRect();
                                        return { found: true, method: 'mediaId-match', x: Math.round(r2.left + r2.width/2), y: Math.round(r2.top + r2.height/2), tag: target.tagName, diag: visibleItems };
                                    }
                                }
                                
                                // Strategy 2: Click first visible video/media thumbnail in picker area
                                var thumbs = document.querySelectorAll('img[src*="media.getMediaUrlRedirect"], img[src*="aisandbox"], img[src*="googleusercontent"]');
                                for (var t = 0; t < thumbs.length; t++) {
                                    var thumb = thumbs[t];
                                    var r = thumb.getBoundingClientRect();
                                    if (r.left < 200) continue;
                                    if (r.width > 40 && r.width < 350 && r.height > 40 && r.height < 350 && r.top > 0) {
                                        var clickTarget = thumb;
                                        for (var pp = 0; pp < 8; pp++) {
                                            if (!clickTarget.parentElement) break;
                                            var cs = window.getComputedStyle(clickTarget.parentElement).cursor;
                                            if (cs === 'pointer' || clickTarget.parentElement.getAttribute('role')) {
                                                clickTarget = clickTarget.parentElement;
                                                break;
                                            }
                                            clickTarget = clickTarget.parentElement;
                                        }
                                        var cr = clickTarget.getBoundingClientRect();
                                        return { found: true, method: 'first-thumbnail', x: Math.round(cr.left + cr.width/2), y: Math.round(cr.top + cr.height/2), src: thumb.src.substring(0, 60), diag: visibleItems };
                                    }
                                }
                                
                                // Strategy 3: First role='option' with Video type indicator
                                for (var v = 0; v < options.length; v++) {
                                    var vopt = options[v];
                                    var vtext = (vopt.textContent || '').toLowerCase();
                                    if (vtext.includes('video') || vtext.includes('untitled') || vopt.querySelector('video') || vopt.querySelector('img')) {
                                        var vr = vopt.getBoundingClientRect();
                                        return { found: true, method: 'option-video-type', x: Math.round(vr.left + vr.width/2), y: Math.round(vr.top + vr.height/2), text: vtext.substring(0, 30), diag: visibleItems };
                                    }
                                }
                                
                                // Strategy 4: Absolute fallback — first visible option item
                                if (options.length > 0) {
                                    var first = options[0];
                                    var fr = first.getBoundingClientRect();
                                    return { found: true, method: 'first-role-option', x: Math.round(fr.left + fr.width/2), y: Math.round(fr.top + fr.height/2), count: options.length, diag: visibleItems };
                                }
                                
                                return { found: false, diag: visibleItems, optionCount: options.length, thumbCount: thumbs.length };
                            })()`,
                            returnByValue: true,
                        });
                        
                        const selVal = selectResult?.result?.value;
                        console.log(`[Komfy Video] [V2V-UI] Video select result under ${tab.key} (attempt ${retryAttempt}):`, JSON.stringify(selVal));
                        
                        if (selVal?.found) {
                            await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: selVal.x, y: selVal.y, button: 'left', clickCount: 1 });
                            await sleep(80);
                            await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: selVal.x, y: selVal.y, button: 'left', clickCount: 1 });
                            console.log(`[Komfy Video] [V2V-UI] ✅ Video item clicked (${selVal.method}) under tab: ${tab.key}`);
                            videoSelected = true;
                        } else if (selVal?.diag?.length > 0) {
                            console.log(`[Komfy Video] [V2V-UI] Picker has ${selVal.diag.length} items but no video match`);
                            break; 
                        }
                    }
                }
                
                if (videoSelected) {
                    await sleep(2000); 

                    // Fallback/Confirm: Click "Add to Prompt" button
                    let addBtnClicked = false;
                    for (let checkAttempt = 0; checkAttempt < 10 && !addBtnClicked; checkAttempt++) {
                        const addBtnCheck = await send('Runtime.evaluate', {
                            expression: `(function(){
                                var els = document.querySelectorAll('button, [role="button"], div, span');
                                for (var i = 0; i < els.length; i++) {
                                    var text = (els[i].textContent || '').trim().toLowerCase();
                                    text = text.replace(/[\\n\\r\\t]/g, ' ').replace(/\\s+/g, ' ');
                                    if (text.includes('add to prompt') || text.includes('add to creation') ||
                                        text.includes('thêm vào câu lệnh') || text.includes('thêm vào lời nhắc') ||
                                        text.includes('thêm vào') || text.includes('sử dụng') || text.includes('add to') ||
                                        text.includes('thêm')) {
                                        var r = els[i].getBoundingClientRect();
                                        if (r.width > 5 && r.height > 5 && r.left > 200) {
                                            return { found: true, x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) };
                                        }
                                    }
                                }
                                return { found: false };
                            })()`,
                            returnByValue: true,
                        });
                        
                        if (addBtnCheck?.result?.value?.found) {
                            const ab = addBtnCheck.result.value;
                            console.log(`[Komfy Video] [V2V-UI] Click "Add to Prompt" at (${ab.x}, ${ab.y}), attempt ${checkAttempt}`);
                            await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ab.x, y: ab.y, button: 'left', clickCount: 1 });
                            await sleep(80);
                            await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ab.x, y: ab.y, button: 'left', clickCount: 1 });
                            addBtnClicked = true;
                            await sleep(1500);
                        } else {
                            await sleep(500);
                        }
                    }
                } else {
                    console.warn('[Komfy Video] [V2V-UI] ⚠️ Could not find/select video in asset picker via UI');
                }

                // Verify video was added to prompt
                await sleep(500);
                const verifyResult = await send('Runtime.evaluate', {
                    expression: `(function(){
                        var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                        if (!tb) return { verified: false, reason: 'no-textbox' };
                        var parent = tb;
                        for (var p = 0; p < 8 && parent; p++) {
                            var imgs = parent.querySelectorAll('img');
                            var vids = parent.querySelectorAll('video');
                            if (imgs.length > 0 || vids.length > 0) {
                                return { verified: true, imgs: imgs.length, vids: vids.length };
                            }
                            parent = parent.parentElement;
                        }
                        return { verified: false, reason: 'no-media-in-prompt' };
                    })()`,
                    returnByValue: true,
                });
                console.log('[Komfy Video] [V2V-UI] Verification:', JSON.stringify(verifyResult?.result?.value));
            }
        }

        // =============================================
        // Phase 4: Submit (prompt + images da san sang)
        // =============================================

        // ★ INSTALL MutationObserver TRUOC submit — approach robust nhat de detect video moi.
        // Khong phu thuoc vao fetch hook hay beforeIds.
        // Observer ghi lai src cua video elements moi duoc add vao DOM SAU submit.
        // ★ SESSION ISOLATION: Moi task dung key rieng (__komfy_newVideoSrc_{sessionId})
        //   de tranh cross-task interference khi 2 task chay tren cung 1 page.
        const obsInstall = await send('Runtime.evaluate', {
            expression: `(function(){
                try {
                    var sessionKey = ${JSON.stringify(currentSessionId)};
                    var refId = ${JSON.stringify(targetVideoRefId || '')};
                    // Snapshot tat ca video src hien tai truoc submit
                    var existingVideoSrcs = new Set();
                    document.querySelectorAll('video').forEach(function(v) {
                        [v.src, v.currentSrc, v.getAttribute('src')].forEach(function(s) {
                            if (s && s.length > 10) existingVideoSrcs.add(s);
                        });
                        v.querySelectorAll('source').forEach(function(src) {
                            var ss = src.getAttribute('src');
                            if (ss && ss.length > 10) existingVideoSrcs.add(ss);
                        });
                    });
                    // Cung snapshot media IDs tu src URLs (de so sanh du format khac nhau)
                    var existingMediaIds = new Set();
                    existingVideoSrcs.forEach(function(s) {
                        var m1 = s.match(/name=([^&]+)/);
                        if (m1) existingMediaIds.add(m1[1]);
                        var m2 = s.match(/ai-sandbox-videofx\\/(?:image|video)\\/([a-f0-9-]{32,36})/);
                        if (m2) existingMediaIds.add(m2[1]);
                    });
                    window.__komfy_preSubmitVideoSrcs__ = existingVideoSrcs;
                    window.__komfy_preSubmitMediaIds__ = existingMediaIds;
                    // Session-specific result keys
                    window['__komfy_newVideoSrc_' + sessionKey] = null;
                    window['__komfy_newVideoAt_' + sessionKey] = null;
                    // Also clear legacy shared key (backward compat)
                    window.__komfy_newVideoSrc__ = null;
                    window.__komfy_newVideoAt__ = null;

                    // Disconnect old observers
                    if (window.__komfy_videoObserver__) window.__komfy_videoObserver__.disconnect();
                    if (window.__komfy_videoAttrObserver__) window.__komfy_videoAttrObserver__.disconnect();

                    // Helper: check if a video src is NEW (not in pre-submit snapshot)
                    function isNewVideoSrc(src) {
                        if (!src || src.length < 10) return false;
                        if (refId && src.includes(refId)) return false;
                        if (existingVideoSrcs.has(src)) return false;
                        // Check media ID extraction
                        var m1 = src.match(/name=([^&]+)/);
                        if (m1 && existingMediaIds.has(m1[1])) return false;
                        var m2 = src.match(/ai-sandbox-videofx\\/(?:image|video)\\/([a-f0-9-]{32,36})/);
                        if (m2 && existingMediaIds.has(m2[1])) return false;
                        return true;
                    }

                    // Helper: check video/source elements for new src
                    function checkVideoElement(vid) {
                        var srcs = [vid.src, vid.currentSrc, vid.getAttribute('src')];
                        vid.querySelectorAll('source').forEach(function(s) { srcs.push(s.getAttribute('src')); });
                        for (var i = 0; i < srcs.length; i++) {
                            if (isNewVideoSrc(srcs[i])) return srcs[i];
                        }
                        return null;
                    }

                    // Helper: set result for THIS session (session-isolated)
                    function setResult(src) {
                        window['__komfy_newVideoSrc_' + sessionKey] = src;
                        window['__komfy_newVideoAt_' + sessionKey] = Date.now();
                        // Also set shared key for backward compat (last-write-wins)
                        window.__komfy_newVideoSrc__ = src;
                        window.__komfy_newVideoAt__ = Date.now();
                    }

                    // Observe new elements added to DOM
                    window.__komfy_videoObserver__ = new MutationObserver(function(mutations) {
                        if (window['__komfy_newVideoSrc_' + sessionKey]) return;
                        for (var m = 0; m < mutations.length; m++) {
                            var nodes = mutations[m].addedNodes;
                            for (var n = 0; n < nodes.length; n++) {
                                var node = nodes[n];
                                if (!node.querySelectorAll) continue;
                                var videos = node.tagName === 'VIDEO' ? [node] : Array.from(node.querySelectorAll('video'));
                                for (var v = 0; v < videos.length; v++) {
                                    var newSrc = checkVideoElement(videos[v]);
                                    if (newSrc) {
                                        setResult(newSrc);
                                        console.log('[Komfy Observer] ✅ New video element [' + sessionKey.substring(0,15) + ']:', newSrc.substring(0, 80));
                                        return;
                                    }
                                }
                                var sources = node.tagName === 'SOURCE' ? [node] : Array.from(node.querySelectorAll('source'));
                                for (var s = 0; s < sources.length; s++) {
                                    var ssrc = sources[s].getAttribute('src');
                                    if (isNewVideoSrc(ssrc)) {
                                        setResult(ssrc);
                                        console.log('[Komfy Observer] ✅ New source element [' + sessionKey.substring(0,15) + ']:', ssrc.substring(0, 80));
                                        return;
                                    }
                                }
                            }
                        }
                    });
                    window.__komfy_videoObserver__.observe(document.body, { childList: true, subtree: true });

                    // Observe src attribute changes on video AND source elements
                    window.__komfy_videoAttrObserver__ = new MutationObserver(function(mutations) {
                        if (window['__komfy_newVideoSrc_' + sessionKey]) return;
                        for (var m = 0; m < mutations.length; m++) {
                            var mut = mutations[m];
                            if (mut.type !== 'attributes' || mut.attributeName !== 'src') continue;
                            var tag = mut.target.tagName;
                            if (tag !== 'VIDEO' && tag !== 'SOURCE') continue;
                            var src = mut.target.src || mut.target.getAttribute('src');
                            if (isNewVideoSrc(src)) {
                                setResult(src);
                                console.log('[Komfy Observer] ✅ New src attr on ' + tag + ' [' + sessionKey.substring(0,15) + ']:', src.substring(0, 80));
                                return;
                            }
                        }
                    });
                    window.__komfy_videoAttrObserver__.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['src'] });

                    console.log('[Komfy Observer] Installed. Pre-submit videos:', existingVideoSrcs.size, '| mediaIds:', existingMediaIds.size);
                    return { ok: true, videoCount: existingVideoSrcs.size };
                } catch(e) {
                    console.error('[Komfy Observer] Install ERROR:', e.message);
                    return { ok: false, error: e.message };
                }
            })()`,
            returnByValue: true,
            awaitPromise: false,
        });
        console.log('[Komfy Video] Observer install result:', JSON.stringify(obsInstall?.result?.value));

        // ★ CDP Fetch interception: V2V network-level intercept
        // Bắt request ở BROWSER network level — piggyback trên session + reCAPTCHA của UI.
        // Flow: UI gửi batchAsyncGenerateVideoText → CDP intercept → swap URL + inject videoInput.
        let cdpFetchListener = null;
        if (i2vData && i2vData.isV2V && i2vData.videoRefMediaId) {
            const v2vRefId = i2vData.videoRefMediaId;
            console.log('[Komfy Video] [CDP-Fetch] 🔧 Installing V2V NETWORK interceptor. videoRef:', v2vRefId.substring(0, 25));
            const _cdpLog = (msg) => { fetch('http://127.0.0.1:3120/debug/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg }) }).catch(() => {}); };

            await send('Fetch.enable', {
                patterns: [
                    { urlPattern: '*batchAsyncGenerateVideo*', requestStage: 'Request' }
                ]
            });
            _cdpLog('[CDP-Fetch] ✅ Fetch.enable OK | pattern: *batchAsyncGenerateVideo* | tabId: ' + tabId);

            cdpFetchListener = (source, method, params) => {
                if (source.tabId !== tabId) return;
                if (method !== 'Fetch.requestPaused') return;

                const reqId = params.requestId;
                const url = params.request.url;

                // Only modify batchAsyncGenerateVideoText or batchAsyncGenerateVideoReferenceImages → EditVideo
                if (url.includes('batchAsyncGenerateVideoText') || url.includes('batchAsyncGenerateVideoReferenceImages')) {
                    console.log('[Komfy Video] [CDP-Fetch] ✅ INTERCEPTED V2V request!', url.substring(url.lastIndexOf('/') + 1).substring(0, 50));
                    _cdpLog('[CDP-Fetch] ✅ INTERCEPTED! URL: ' + url.substring(0, 100));

                    const newUrl = url.includes('batchAsyncGenerateVideoText')
                        ? url.replace('batchAsyncGenerateVideoText', 'batchAsyncGenerateVideoEditVideo')
                        : url.replace('batchAsyncGenerateVideoReferenceImages', 'batchAsyncGenerateVideoEditVideo');
                    const postDataRaw = params.request.postData || '';

                    let newPostDataB64 = '';
                    try {
                        if (postDataRaw) {
                            const bodyObj = JSON.parse(postDataRaw);
                            if (bodyObj.requests && bodyObj.requests[0]) {
                                bodyObj.requests[0].videoInput = { mediaId: v2vRefId };
                                bodyObj.requests[0].videoModelKey = 'abra_edit';
                                // V2V EditVideo does not support useV2ModelConfig
                                delete bodyObj.useV2ModelConfig;

                                // Inject reference images if present in i2vData
                                if (i2vData.referenceMediaIds && i2vData.referenceMediaIds.length > 0) {
                                    const imgRefs = i2vData.referenceMediaIds.filter(id => 
                                        id !== i2vData.videoRefMediaId && id !== i2vData.audioRefMediaId
                                    );
                                    if (imgRefs.length > 0) {
                                        bodyObj.requests[0].referenceImages = imgRefs.map(id => ({
                                            mediaId: id, imageUsageType: 'IMAGE_USAGE_TYPE_ASSET'
                                        }));
                                    }
                                }
                            }
                            const newPostData = JSON.stringify(bodyObj);
                            // CDP Fetch.continueRequest requires base64-encoded postData
                            newPostDataB64 = btoa(unescape(encodeURIComponent(newPostData)));
                            console.log('[Komfy Video] [CDP-Fetch] Body modified: videoInput=' + v2vRefId.substring(0, 15) + '... | model=abra_edit | URL→EditVideo');
                        }
                    } catch (e) {
                        console.error('[Komfy Video] [CDP-Fetch] Body parse error:', e.message, '— continuing with URL swap only');
                    }

                    // Continue with modified request (URL swap + body injection)
                    const continueParams = { requestId: reqId, url: newUrl };
                    if (newPostDataB64) {
                        continueParams.postData = newPostDataB64;
                    }
                    send('Fetch.continueRequest', continueParams).catch(e => {
                        console.error('[Komfy Video] [CDP-Fetch] continueRequest error:', e.message);
                    });

                    // Set swap done flag on the page for POST-SUBMIT check
                    send('Runtime.evaluate', {
                        expression: 'window.__komfy_i2vSwapDone__ = true; window.__komfy_i2vData__ = null;',
                        awaitPromise: false
                    }).catch(() => {});

                    console.log('[Komfy Video] [CDP-Fetch] ✅ V2V request MODIFIED and CONTINUED.');
                } else {
                    // Pass through all other video generation requests unchanged
                    _cdpLog('[CDP-Fetch] ⏭️ PASS-THROUGH (not VideoText): ' + url.substring(0, 100));
                    send('Fetch.continueRequest', { requestId: reqId }).catch(() => {});
                }
            };

            chrome.debugger.onEvent.addListener(cdpFetchListener);
            console.log('[Komfy Video] [CDP-Fetch] ✅ V2V network interceptor ACTIVE — waiting for submit...');
        } else if (i2vData) {
            console.log('[Komfy Video] [CDP-Fetch] I2V mode — JS interceptor handles it (content_fetch_interceptor.js)');
        }

        // ★★★ DEBUG_STOP: Tam dung de user kiem tra input ★★★
        // Set to false to re-enable auto-submit
        const DEBUG_STOP_BEFORE_SUBMIT = false;
        if (DEBUG_STOP_BEFORE_SUBMIT) {
            console.log('[Komfy Video] ★★★ DEBUG_STOP: Paused before submit. Check prompt area on Flow tab. ★★★');
            console.log('[Komfy Video] ★★★ V2V video added?', i2vData?.isV2V ? 'YES (V2V mode)' : 'NO', '★★★');
            // Release mutexes and return early
            releaseMutex();
            console.log('[Komfy Video] [UI-Mutex] Released (DEBUG_STOP).');
            releaseCdpMutex();
            console.log('[Komfy Video] [CDP-Mutex] Released (DEBUG_STOP).');
            return { status: 'DEBUG_STOP', message: 'Paused before submit for inspection' };
        }

        const submitTimestamp = Date.now(); // Capture TRUOC submit de dung lam temporal gate

        // ★ PRE-SUBMIT: Confirm __komfy_i2vData__ is set before submit
        if (i2vData) {
            const i2vVerify = await send('Runtime.evaluate', {
                expression: `(function(){
                    var d = window.__komfy_i2vData__;
                    if (!d) return { set: false };
                    return {
                        set: true,
                        startImage: (d.startImage || 'MISSING').substring(0, 25),
                        endImage: (d.endImage || 'MISSING').substring(0, 25),
                        videoModelKey: d.videoModelKey || 'MISSING',
                        isV2V: !!d.isV2V,
                        videoRefMediaId: (d.videoRefMediaId || 'MISSING').substring(0, 25),
                    };
                })()`,
                returnByValue: true,
            });
            const v = i2vVerify?.result?.value;
            console.log('[Komfy Video] [PRE-SUBMIT I2V CHECK]', JSON.stringify(v));
            if (!v?.set) {
                console.error('[Komfy Video] __komfy_i2vData__ is NULL before submit!');
            }
        }

        await send('Runtime.evaluate', {
            expression: `window.__komfy_genId__ = null; window.__komfy_genSid__ = null; window.__komfy_genIdAt__ = null; window.__komfy_clickTime = Date.now();`,
            awaitPromise: false,
        });

        const submitBtnInfo = await send('Runtime.evaluate', {
            expression: `(function(){
                var allClickable = Array.from(document.querySelectorAll('button,[role="button"]'));

                function isExcluded(text) {
                    var t = text.toLowerCase().trim();
                    if (t.startsWith('add_2') || t.startsWith('add_circle') || t === 'add' || t === 'add create' || t === 'add_2create') return true;
                    if (t === 'close' || t.startsWith('close') || t === '\u2715' || t === 'cancel' || t === 'x') return true;
                    if (t.includes('clear prompt') || t.includes('clear_all') || t.includes('delete') || t.includes('remove')) return true;
                    return false;
                }
                function getCenter(r) { return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2) }; }

                // Step 0: Add-Button Anchor
                var addBtnEl = null, addBtnR = null;
                for (var i = 0; i < allClickable.length; i++) {
                    var t0 = (allClickable[i].textContent || '').trim().toLowerCase();
                    var r0 = allClickable[i].getBoundingClientRect();
                    if (r0.width === 0 || r0.height === 0) continue;
                    if (t0.startsWith('add_2') || t0.startsWith('add_circle') || t0 === 'add' || t0 === 'add create' || t0 === 'add_2create') {
                        addBtnEl = allClickable[i]; addBtnR = r0; break;
                    }
                }
                if (addBtnEl && addBtnR) {
                    var addCY = addBtnR.top + addBtnR.height / 2;
                    var yTol = addBtnR.height + 30;
                    var best0 = null, bestX0 = -Infinity;
                    for (var j = 0; j < allClickable.length; j++) {
                        var r0j = allClickable[j].getBoundingClientRect();
                        if (r0j.width === 0 || r0j.height === 0) continue;
                        // ★ Gioi han height: submit button nho, gallery thumbnail lon
                        if (r0j.height > 80) continue;
                        if (Math.abs(r0j.top + r0j.height/2 - addCY) > yTol) continue;
                        if (r0j.left <= addBtnR.right) continue;
                        var t0j = (allClickable[j].textContent || '').trim();
                        if (isExcluded(t0j)) continue;
                        if (r0j.left > bestX0) { bestX0 = r0j.left; best0 = { r: r0j, text: t0j.substring(0,20) }; }
                    }
                    if (best0) { var c0 = getCenter(best0.r); return { found: true, method: 'add-anchor', text: best0.text, x: c0.x, y: c0.y }; }
                }

                // Step 1: Submit icon text
                for (var i = 0; i < allClickable.length; i++) {
                    var text = (allClickable[i].textContent || '').trim();
                    var r = allClickable[i].getBoundingClientRect();
                    if (r.width === 0 || r.height === 0 || r.height > 80 || r.top < window.innerHeight * 0.3) continue;
                    if (isExcluded(text)) continue;
                    if (text.includes('arrow_forward') || text.includes('send') || text.includes('chevron_right') || text === '>') {
                        return { found: true, method: 'submit-icon', text: text.substring(0,30), ...getCenter(r) };
                    }
                }

                // Step 2: aria-label
                for (var i = 0; i < allClickable.length; i++) {
                    var label = (allClickable[i].getAttribute('aria-label')||'').toLowerCase();
                    var text = (allClickable[i].textContent||'').trim();
                    var r = allClickable[i].getBoundingClientRect();
                    if (r.width === 0 || r.height === 0 || r.height > 80 || r.top < window.innerHeight * 0.3) continue;
                    if (isExcluded(text)) continue;
                    if (label.includes('create')||label.includes('send')||label.includes('generate')||label.includes('submit')) {
                        return { found: true, method: 'aria-label', text: text.substring(0,30), label, ...getCenter(r) };
                    }
                }

                // Step 3: Rightmost in bottom bar area (height < 80 de tranh gallery thumbnail)
                var best = null, bestX = -Infinity;
                for (var j = 0; j < allClickable.length; j++) {
                    var r = allClickable[j].getBoundingClientRect();
                    if (r.width === 0 || r.height === 0 || r.height > 80 || r.top < window.innerHeight * 0.3) continue;
                    // ★ Chi xet button o bottom bar (120px cuoi viewport)
                    if (r.bottom < window.innerHeight - 120) continue;
                    var text = (allClickable[j].textContent||'').trim();
                    if (isExcluded(text)) continue;
                    if (r.left > bestX) { bestX = r.left; best = { r, text: text.substring(0,20) }; }
                }
                if (best) { return { found: true, method: 'proximity-rightmost', text: best.text, ...getCenter(best.r) }; }

                var debugBtns = allClickable
                    .filter(function(b){ var r=b.getBoundingClientRect(); return r.top > window.innerHeight*0.3 && r.width > 0; })
                    .map(function(b){ var r=b.getBoundingClientRect(); return { tag: b.tagName.toLowerCase(), role: b.getAttribute('role')||'', text:(b.textContent||'').trim().substring(0,25), label:(b.getAttribute('aria-label')||'').substring(0,20), x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), w:Math.round(r.width) }; });
                return { found: false, debugBtns };
            })()`,
            returnByValue: true,
        });

        let submitBtn = submitBtnInfo?.result?.value;
        if ((!submitBtn || !submitBtn.found) && typeof findElementViaJev === 'function') {
            console.log('[Komfy Video] ⚠️ Heuristic submit lookup failed. Engaging JEV Self-Healing...');
            const jevSubmit = await findElementViaJev(send, "Find and click the submit or create button to generate the video");
            if (jevSubmit && jevSubmit.found) {
                submitBtn = {
                    found: true,
                    method: 'jev-self-healing',
                    text: jevSubmit.label || 'Submit',
                    x: jevSubmit.x,
                    y: jevSubmit.y
                };
                console.log(`[Komfy Video] 🌟 [JEV Self-Healing] Successfully salvaged submit button: "${submitBtn.text}" at (${submitBtn.x}, ${submitBtn.y})!`);
            }
        }
        console.log('[Komfy Video] Submit btn:', JSON.stringify(submitBtn));

        // ★ V2V PRE-SUBMIT: Verify prompt still in textbox (can be lost due to UI re-render)
        const preSubmitPromptCheck = (await send('Runtime.evaluate', {
            expression: `(function(){
                var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                return tb ? (tb.textContent || '').trim() : '';
            })()`,
            returnByValue: true,
        }))?.result?.value || '';
        console.log('[Komfy Video] [PRE-SUBMIT] Prompt in textbox:', JSON.stringify(preSubmitPromptCheck.substring(0, 50)), '(len=' + preSubmitPromptCheck.length + ')');

        if (!preSubmitPromptCheck || preSubmitPromptCheck.length < 2) {
            console.warn('[Komfy Video] [PRE-SUBMIT] ⚠️ Prompt LOST! Re-typing...');
            await clickAndFocusTextbox();
            await sleep(300);
            // Clear any stale content first
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp',   key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
            await sleep(100);
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp',   key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
            await sleep(200);
            await send('Input.insertText', { text: prompt });
            await sleep(500);
            const recheck = (await send('Runtime.evaluate', {
                expression: `(function(){
                    var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                    return tb ? (tb.textContent || '').trim() : '';
                })()`,
                returnByValue: true,
            }))?.result?.value || '';
            console.log('[Komfy Video] [PRE-SUBMIT] Re-typed prompt:', JSON.stringify(recheck.substring(0, 50)));
        }

        // ★ I2V: content_fetch_interceptor.js injects startImage/endImage vào body.
        // CDP Fetch swaps URL at Request stage (browser sends with cookies),
        // then injects CORS headers at Response stage so page can read it.

        // ★ Install fetch counter BEFORE submit — detect if ANY fetch was fired
        await send('Runtime.evaluate', {
            expression: `window.__komfy_fetchCount__ = 0; window.__komfy_fetchUrls__ = [];`,
            awaitPromise: false,
        });

        // Submit click — try CDP mouse event first, verify, then fallback if needed
        let submitMethod = 'none';

        // ★ DRY-RUN DEBUG: Khi BẬT, dừng trước submit và log toàn bộ state I2V
        // → Dùng để test upload ảnh + interceptor mà không tạo video
        // → Tắt bằng cách đổi DRY_RUN_I2V = false
        const DRY_RUN_I2V = false;
        if (DRY_RUN_I2V && i2vData) {
            const dryRunState = await send('Runtime.evaluate', {
                expression: `JSON.stringify({
                    i2vData: window.__komfy_i2vData__,
                    interceptActive: typeof window.__komfy_origFetch__ === 'function',
                    sessionId: window.__komfy_sessionId__,
                    clickTime: window.__komfy_clickTime,
                    url: location.href.substring(0, 100),
                })`,
                returnByValue: true,
            });
            const stateStr = dryRunState?.result?.value || '{}';
            const state = JSON.parse(stateStr);
            console.log('[Komfy Video] 🧪 DRY-RUN I2V STATE:', stateStr);
            console.log('[Komfy Video] 🧪 i2vData from extension:', JSON.stringify(i2vData));
            console.log('[Komfy Video] 🧪 Submit button:', JSON.stringify(submitBtn));

            // Log chi tiết để debug
            const hasI2vOnPage = !!(state.i2vData && (state.i2vData.startImage || state.i2vData.endImage));
            const summary = [
                '=== DRY-RUN I2V REPORT ===',
                'Page i2vData: ' + (hasI2vOnPage ? '✅ CÓ' : '❌ NULL/EMPTY'),
                'startImage: ' + (state.i2vData?.startImage || 'NONE'),
                'endImage: ' + (state.i2vData?.endImage || 'NONE'),
                'videoModelKey: ' + (state.i2vData?.videoModelKey || 'NONE'),
                'startCrop: ' + JSON.stringify(state.i2vData?.startCrop || null),
                'endCrop: ' + JSON.stringify(state.i2vData?.endCrop || null),
                'Interceptor active: ' + (state.interceptActive ? '✅' : '❌'),
                'Submit btn found: ' + (submitBtn?.found ? '✅ ' + submitBtn.method : '❌'),
                'Extension i2vData.startImage: ' + (i2vData.startImage || 'NONE'),
                'Extension i2vData.endImage: ' + (i2vData.endImage || 'NONE'),
                '=== END REPORT ===',
            ].join('\n');
            console.log('[Komfy Video] 🧪\n' + summary);

            throw new Error('DRY_RUN_I2V: Submit SKIPPED.\n' + summary);
        }
        // ★ CRITICAL: Detach CDP debugger BEFORE clicking Create.
        // Google reCAPTCHA Enterprise detects CDP debugger attachment and gives LOW scores
        // to ALL requests from the tab while debugger is attached → 403 UNUSUAL_ACTIVITY.
        // We must detach first, then click Create via chrome.scripting (non-CDP).
        if (cdpFetchListener) {
            try { await send('Fetch.disable'); } catch (e) {}
            chrome.debugger.onEvent.removeListener(cdpFetchListener);
            cdpFetchListener = null;
            console.log('[Komfy Video] [CDP-Fetch] Disabled before submit.');
        }
        chrome.debugger.detach({ tabId }).catch(() => {});
        await sleep(500); // Allow detach to settle
        console.log('[Komfy Video] [CDP] Detached before submit to avoid reCAPTCHA penalty.');

        if (submitBtn?.found) {
            // Click via chrome.scripting.executeScript (non-CDP, doesn't trigger bot detection)
            const clickResults = await chrome.scripting.executeScript({
                target: { tabId },
                world: 'MAIN',
                func: (btnX, btnY) => {
                    var el = document.elementFromPoint(btnX, btnY);
                    if (!el) return 'no-element-at-point';
                    // Walk up to find clickable parent (button)
                    var clickTarget = el;
                    for (var i = 0; i < 5; i++) {
                        if (clickTarget.tagName === 'BUTTON' || clickTarget.getAttribute('role') === 'button') break;
                        if (clickTarget.parentElement) clickTarget = clickTarget.parentElement;
                        else break;
                    }
                    // Full PointerEvent + MouseEvent pipeline for native-like click
                    var rect = clickTarget.getBoundingClientRect();
                    var cx = rect.left + rect.width / 2;
                    var cy = rect.top + rect.height / 2;
                    var evtOpts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, buttons: 1, view: window };
                    clickTarget.dispatchEvent(new PointerEvent('pointerdown', evtOpts));
                    clickTarget.dispatchEvent(new MouseEvent('mousedown', evtOpts));
                    clickTarget.dispatchEvent(new PointerEvent('pointerup', evtOpts));
                    clickTarget.dispatchEvent(new MouseEvent('mouseup', evtOpts));
                    clickTarget.dispatchEvent(new MouseEvent('click', evtOpts));
                    return 'clicked:' + clickTarget.tagName + ':' + (clickTarget.textContent || '').trim().substring(0, 25);
                },
                args: [submitBtn.x, submitBtn.y],
            });
            submitMethod = 'dom-click';
            console.log('[Komfy Video] Submit via DOM click (post-CDP-detach):', clickResults?.[0]?.result);
        } else {
            // Button not found → Ctrl+Enter fallback via chrome.scripting
            console.warn('[Komfy Video] ⚠️ Submit btn not found! Fallback: dispatchEvent Enter key.');
            await chrome.scripting.executeScript({
                target: { tabId },
                world: 'MAIN',
                func: () => {
                    var tb = document.querySelector('[role="textbox"],[contenteditable="true"]');
                    if (tb) {
                        tb.focus();
                        tb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }));
                        tb.dispatchEvent(new KeyboardEvent('keyup',   { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }));
                    }
                },
            });
            submitMethod = 'dom-ctrl-enter';
        }
        console.log('[Komfy Video] ✅ Submit via:', submitMethod);

        await sleep(10000); // Doi page fire fetch + server response

        // ★ POST-SUBMIT: Check API response status (genId, error, i2vData state)
        const postSubmitCheck = await (async () => {
            try {
                const results = await chrome.scripting.executeScript({
                    target: { tabId }, world: 'MAIN',
                    func: () => {
                        return {
                            genId: window.__komfy_genId__ ? String(window.__komfy_genId__).substring(0, 40) : null,
                            genSid: window.__komfy_genSid__ ? String(window.__komfy_genSid__).substring(0, 30) : null,
                            genIdAt: window.__komfy_genIdAt__ || null,
                            genError: window.__komfy_genError__ || null,
                            i2vSwapDone: !!window.__komfy_i2vSwapDone__,
                            i2vDataCleared: window.__komfy_i2vData__ === null || window.__komfy_i2vData__ === undefined,
                            clickTime: window.__komfy_clickTime || null,
                            fetchHookActive: !!(window.__komfy_origFetch__ && window.__komfy_intercept__),
                        };
                    },
                });
                return results?.[0]?.result;
            } catch (e) {
                return { error: 'scriptEval failed: ' + e.message };
            }
        })();
        console.log('[Komfy Video] [POST-SUBMIT CHECK]', JSON.stringify(postSubmitCheck));
        if (postSubmitCheck?.genError) {
            console.error('[Komfy Video] ⚠️ API returned error after submit:', postSubmitCheck.genError);
        }
        if (!postSubmitCheck?.genId) {
            console.warn('[Komfy Video] ⚠️ No genId captured 15s after submit — API response may still be pending (normal for I2V)');
        }
        if (i2vData && !postSubmitCheck?.i2vSwapDone && !postSubmitCheck?.i2vDataCleared) {
            console.error('[Komfy Video] I2V REBUILD DID NOT FIRE! Interceptor did not rebuild the request.');
        } else if (i2vData && (postSubmitCheck?.i2vSwapDone || postSubmitCheck?.i2vDataCleared)) {
            console.log('[Komfy Video] I2V rebuild confirmed (swapDone:', postSubmitCheck?.i2vSwapDone, '| dataCleared:', postSubmitCheck?.i2vDataCleared, ')');
        }

        console.log('[Komfy Video] ✅ Generation submitted! Polling...');

        // CDP already detached before submit (to avoid reCAPTCHA penalty)
        // Just release mutexes here.

        // === RELEASE UI MUTEX sau khi submit ===
        releaseMutex();
        releaseMutex = null;
        console.log('[Komfy Video] [UI-Mutex] 🔓 Released.');

        // === RELEASE CDP MUTEX ===
        // CDP already detached before submit, just release the mutex
        if (releaseCdpMutex) {
            releaseCdpMutex();
            releaseCdpMutex = null;
            console.log('[Komfy Video] [CDP-Mutex] 🔓 Released after submit.');
        }

        // =============================================
        // Phase: Poll ket qua
        // =============================================
        // ★ SAFETY NET: Add uploaded videoRefMediaId to beforeIds
        // Khi V2V, video upload có thể xuất hiện trong gallery → new-card scan pick nhầm
        if (targetVideoRefId) {
            beforeIds.add(targetVideoRefId);
            beforeIds.add('MEDIA:' + targetVideoRefId);
            beforeVideoSrcs.add(targetVideoRefId);
            beforeVideoSrcs.add('MEDIA:' + targetVideoRefId);
            console.log('[Komfy Video] [V2V-SAFETY] Added videoRefMediaId to beforeIds:', targetVideoRefId.substring(0, 20));
        }
        const generationId = await pollForGenerationResult(scriptEval, {
            requestId,
            currentSessionId,
            beforeIds,
            beforeVideoSrcs,
            beforeVideoCount,
            beforeContainerCount,
            submitTimestamp,
            projectId: sessionData.projectId, // ★ For API-based polling fallback
        });

        return { ok: true, status: 200, body: JSON.stringify({ generationResults: [{ generationId }] }) };

    } finally {
        if (tabId) {
            await chrome.scripting.executeScript({
                target: { tabId }, world: 'MAIN',
                func: () => { window.__komfy_automation_active__ = false; }
            }).catch(() => {});
        }
        // Safety: release mutexes neu chua release (loi xay ra truoc submit)
        if (releaseMutex) {
            releaseMutex();
            releaseMutex = null;
            console.log('[Komfy Video] [UI-Mutex] 🔓 Released in finally.');
        }
        chrome.debugger.detach({ tabId }).catch(() => {});
        if (releaseCdpMutex) {
            releaseCdpMutex();
            releaseCdpMutex = null;
            console.log('[Komfy Video] [CDP-Mutex] 🔓 Released in finally.');
        }
    }
}
