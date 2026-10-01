// Content script chay tai document_start de intercept fetch TRUOC khi Flow load
// Muc dich: Bat ket qua API (generationId) tu chinh Flow UI gui di

(function() {
    const RESULTS_KEY = '__komfy_results__';
    window[RESULTS_KEY] = [];

    // Store captured video download URLs (GCS signed URLs)
    window.__komfy_video_urls__ = window.__komfy_video_urls__ || {};

    /* Nhung URL bat duoc la URL THAT ma chinh trang Flow vua dung — thu duy nhat
     * chac chan tai duoc. Truoc day chung chi nam trong __komfy_video_urls__ va
     * khong ai doc, nen download hong thi khong biet Flow da goi cai gi. */
    function _reportVideoUrl(kind, foundUrl) {
        try {
            window.postMessage({
                type: 'KOMFY_DEBUG_FETCH',
                url: '[VIDEO_URL_CAPTURED]',
                body: kind + ' | ' + String(foundUrl).substring(0, 400),
            }, '*');
        } catch (e) {}
    }

    const originalFetch = window.fetch;
    // ★ Store native fetch reference for Direct API (callApiFromPage)
    // Direct API needs unmodified fetch for cross-origin requests
    window.__komfy_nativeFetch__ = window.__komfy_nativeFetch__ || originalFetch;
    console.log('[Komfy Interceptor] Initialized. nativeFetch stored:', !!window.__komfy_nativeFetch__);

    // Helper to resolve preset voices using React Fiber node or localStorage cache
    function resolveVoiceMediaId(voiceName) {
        if (!voiceName || voiceName === 'None') return null;
        var nameLower = voiceName.toLowerCase();
        
        // 1. Try from localStorage cache
        try {
            var cache = JSON.parse(localStorage.getItem('komfy_system_voices') || '{}');
            if (cache[nameLower]) return cache[nameLower];
        } catch(e) {}

        // 2. Try from React fiber tree
        try {
            var root = document.getElementById('root') || document.body;
            var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
            var node;
            while (node = walker.nextNode()) {
                var key = Object.keys(node).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
                if (!key) continue;
                var fiber = node[key];
                var curr = fiber;
                while (curr) {
                    // Check memoizedProps
                    if (curr.memoizedProps) {
                        var props = curr.memoizedProps;
                        var lists = [props.voices, props.items, props.options, props.data];
                        for (var i = 0; i < lists.length; i++) {
                            var list = lists[i];
                            if (Array.isArray(list)) {
                                for (var j = 0; j < list.length; j++) {
                                    var item = list[j];
                                    if (item && typeof item === 'object') {
                                        var name = item.displayName || item.name || item.label;
                                        var mediaId = item.mediaId || item.resourceName || item.id;
                                        if (name && typeof name === 'string' && mediaId && typeof mediaId === 'string') {
                                            if (name.toLowerCase() === nameLower) {
                                                // Save to cache
                                                try {
                                                    var cache = JSON.parse(localStorage.getItem('komfy_system_voices') || '{}');
                                                    cache[nameLower] = mediaId;
                                                    localStorage.setItem('komfy_system_voices', JSON.stringify(cache));
                                                } catch(e) {}
                                                return mediaId;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    curr = curr.return;
                }
            }
        } catch(e) {
            console.error('[Komfy Interceptor] Error resolving voice from React tree:', e);
        }
        
        return null;
    }

    // Helper to fetch system voices via Google Flow API
    function fetchSystemVoices(bearerToken, projectId) {
        if (!bearerToken || !projectId) return;
        var url = 'https://aisandbox-pa.googleapis.com/v1/projects/' + projectId + '/voices';
        originalFetch(url, {
            headers: {
                'Authorization': bearerToken,
                'Content-Type': 'application/json'
            }
        }).then(r => r.json()).then(data => {
            var voices = data.voices || [];
            var mapping = {};
            voices.forEach(function(v) {
                var name = v.displayName || v.name;
                var mediaId = v.mediaId || v.resourceName || v.id;
                if (name && mediaId) {
                    mapping[name.toLowerCase()] = mediaId;
                }
            });
            if (Object.keys(mapping).length > 0) {
                localStorage.setItem('komfy_system_voices', JSON.stringify(mapping));
                console.log('[Komfy Interceptor] Direct API fetched and saved system voices:', mapping);
            }
        }).catch(function(err) {
            // Try fallback endpoint /v1/voices
            originalFetch('https://aisandbox-pa.googleapis.com/v1/voices', {
                headers: { 'Authorization': bearerToken }
            }).then(r => r.json()).then(data => {
                var voices = data.voices || [];
                var mapping = {};
                voices.forEach(function(v) {
                    var name = v.displayName || v.name;
                    var mediaId = v.mediaId || v.resourceName || v.id;
                    if (name && mediaId) {
                        mapping[name.toLowerCase()] = mediaId;
                    }
                });
                if (Object.keys(mapping).length > 0) {
                    localStorage.setItem('komfy_system_voices', JSON.stringify(mapping));
                    console.log('[Komfy Interceptor] Direct API fetched (fallback) system voices:', mapping);
                }
            }).catch(function(e) {});
        });
    }

    // ★ reCAPTCHA enterprise execute hook
    function hookRecaptcha(grecaptchaObj) {
        if (!grecaptchaObj) return;
        if (grecaptchaObj.enterprise) {
            hookEnterprise(grecaptchaObj.enterprise);
        }
        let actualEnterprise = grecaptchaObj.enterprise;
        try {
            Object.defineProperty(grecaptchaObj, 'enterprise', {
                configurable: true,
                enumerable: true,
                get() { return actualEnterprise; },
                set(val) {
                    actualEnterprise = val;
                    if (actualEnterprise) hookEnterprise(actualEnterprise);
                }
            });
        } catch (e) {
            console.warn('[Komfy Interceptor] Could not redefine grecaptcha.enterprise:', e.message);
        }
    }

    function hookEnterprise(enterpriseObj) {
        if (!enterpriseObj) return;
        if (enterpriseObj.execute) {
            wrapExecute(enterpriseObj);
        }
        let actualExecute = enterpriseObj.execute;
        try {
            Object.defineProperty(enterpriseObj, 'execute', {
                configurable: true,
                enumerable: true,
                get() { return actualExecute; },
                set(val) {
                    if (val && val.__komfy_hooked) {
                        actualExecute = val;
                        return;
                    }
                    actualExecute = val;
                    if (actualExecute) wrapExecute(enterpriseObj);
                }
            });
        } catch (e) {
            console.warn('[Komfy Interceptor] Could not redefine enterprise.execute:', e.message);
        }
    }

    function wrapExecute(enterpriseObj) {
        if (!enterpriseObj || !enterpriseObj.execute || enterpriseObj.execute.__komfy_hooked) return;
        const originalExecute = enterpriseObj.execute;
        const wrapper = async function(siteKey, options) {
            console.log('[Komfy Interceptor] Intercepted grecaptcha.enterprise.execute call:', siteKey, options);
            
            // Rate limit forwarding of reCAPTCHA log to Electron to once every 5 minutes to avoid console log spam
            const now = Date.now();
            if (!window.__komfy_lastRecaptchaLog || (now - window.__komfy_lastRecaptchaLog > 300000)) {
                window.__komfy_lastRecaptchaLog = now;
                window.postMessage({
                    type: 'KOMFY_DEBUG_FETCH',
                    url: '[RECAPTCHA_INTERCEPTED]',
                    body: `siteKey: ${siteKey} | action: ${options?.action || 'none'} (rate limited)`
                }, '*');
            }
            
            const token = await originalExecute.apply(this, arguments);
            // ★ Cache token for Direct API — keyed by action for correct lookup
            if (token && !window.__komfy_skip_cache__) {
                window.__komfy_cachedRecaptchaToken__ = token;
                window.__komfy_cachedRecaptchaAt__ = Date.now();
                window.__komfy_cachedRecaptchaAction__ = options?.action || 'unknown';
                window.postMessage({ type: 'KOMFY_ORGANIC_RECAPTCHA', token }, '*');

                // ★ image_generation tokens: also cache in dedicated slot so Direct API can use them.
                // These come from React's own submit handler (CDP click) — better score than scripting.
                if ((options?.action || '') === 'image_generation') {
                    window.__komfy_image_gen_token__ = token;
                    window.__komfy_image_gen_token_at__ = Date.now();
                    window.postMessage({ type: 'KOMFY_IMAGE_GEN_RECAPTCHA', token }, '*');
                    console.log('[Komfy Interceptor] ★ image_generation token cached (from React submit handler)');
                }

                // ★ DUAL-ACTION CAPTURE: for non-image_generation organic calls, also fetch
                // an image_generation token in the same user-gesture context (high-score window).
                if ((options?.action || '') !== 'image_generation' && !window.__komfy_dual_fetching__) {
                    window.__komfy_dual_fetching__ = true;
                    const _capturedSiteKey = siteKey;
                    const _capturedThis = this;
                    originalExecute.call(_capturedThis, _capturedSiteKey, { action: 'image_generation' })
                        .then(imgToken => {
                            window.__komfy_dual_fetching__ = false;
                            if (imgToken) {
                                window.__komfy_image_gen_token__ = imgToken;
                                window.__komfy_image_gen_token_at__ = Date.now();
                                window.postMessage({ type: 'KOMFY_IMAGE_GEN_RECAPTCHA', token: imgToken }, '*');
                                console.log('[Komfy Interceptor] ★ Dual-action: image_generation token captured');
                            }
                        })
                        .catch(e => {
                            window.__komfy_dual_fetching__ = false;
                        });
                }
            }
            return token;
        };
        wrapper.__komfy_hooked = true;
        enterpriseObj.execute = wrapper;
        console.log('[Komfy Interceptor] grecaptcha.enterprise.execute successfully wrapped.');
    }

    // ★ ON-DEMAND TOKEN: background can request a token via content script context
    // Better score than chrome.scripting.executeScript because this is the SAME persistent
    // script context that has been running since document_start (not a one-shot injection).
    window.addEventListener('message', function(event) {
        if (event.source !== window || !event.data) return;
        if (event.data.type === 'KOMFY_REQUEST_TOKEN') {
            const requestId = event.data.requestId;
            const action = event.data.action || 'image_generation';
            const siteKey = '6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV';

            // ★ First check if we already have a cached token (avoid unnecessary execute call)
            if (action === 'image_generation' && window.__komfy_image_gen_token__) {
                const age = Date.now() - (window.__komfy_image_gen_token_at__ || 0);
                if (age < 110000) {
                    const tok = window.__komfy_image_gen_token__;
                    window.__komfy_image_gen_token__ = null;
                    window.postMessage({ type: 'KOMFY_TOKEN_READY', requestId, token: tok, source: 'cs-img-cache' }, '*');
                    return;
                }
            }
            if (window.__komfy_cachedRecaptchaToken__) {
                const age = Date.now() - (window.__komfy_cachedRecaptchaAt__ || 0);
                if (age < 110000) {
                    const tok = window.__komfy_cachedRecaptchaToken__;
                    window.__komfy_cachedRecaptchaToken__ = null;
                    window.postMessage({ type: 'KOMFY_TOKEN_READY', requestId, token: tok, source: 'cs-organic-cache' }, '*');
                    return;
                }
            }

            // Call execute from THIS content script context — better score than chrome.scripting.executeScript
            if (!window.grecaptcha?.enterprise?.execute) {
                window.postMessage({ type: 'KOMFY_TOKEN_READY', requestId, token: null, error: 'grecaptcha not ready' }, '*');
                return;
            }
            window.__komfy_skip_cache__ = true;
            window.grecaptcha.enterprise.execute(siteKey, { action })
                .then(function(token) {
                    window.__komfy_skip_cache__ = false;
                    window.postMessage({ type: 'KOMFY_TOKEN_READY', requestId, token: token || null, source: 'cs-execute' }, '*');
                })
                .catch(function(e) {
                    window.__komfy_skip_cache__ = false;
                    window.postMessage({ type: 'KOMFY_TOKEN_READY', requestId, token: null, error: e.message }, '*');
                });
        }
    });

    let actualGrecaptcha = window.grecaptcha;
    try {
        Object.defineProperty(window, 'grecaptcha', {
            configurable: true,
            enumerable: true,
            get() { return actualGrecaptcha; },
            set(val) {
                actualGrecaptcha = val;
                if (actualGrecaptcha) hookRecaptcha(actualGrecaptcha);
            }
        });
        if (actualGrecaptcha) hookRecaptcha(actualGrecaptcha);
    } catch (e) {
        console.error('[Komfy Interceptor] Could not redefine window.grecaptcha:', e.message);
    }
    window.fetch = async function(...args) {
        let url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';

        // ★ UNCONDITIONAL MODEL KEY FIX FOR VEO 3.1 (All variants including Lite)
        // Google Flow's UI is broken and natively injects `_landscape_` or `_portrait_` into the videoModelKey, causing 500 errors.
        // We must strip this out unconditionally for ALL video generation operations natively triggered by the UI.
        // Known valid keys:
        //   veo_3_1_t2v_fast_ultra              (Text-to-Video Fast)
        //   veo_3_1_t2v_quality_ultra           (Text-to-Video Quality)
        //   veo_3_1_i2v_s_fast_ultra            (Start Frame I2V Fast)
        //   veo_3_1_i2v_s_fast_ultra_fl         (Start+End Frame I2V Fast)
        //   veo_3_1_i2v_s_quality_ultra_fl      (Start+End Frame I2V Quality)
        //   veo_3_1_interpolation_lite          ★ NEW: Veo 3.1 Lite (Start+End interpolation)
        if (url.includes('batchAsyncGenerateVideo')) {
            try {
                var reqInit = args[1] || {};
                var bodyStr = typeof reqInit.body === 'string' ? reqInit.body : null;
                if (bodyStr) {
                    var bodyObj = JSON.parse(bodyStr);
                    var modifiedBody = false;
                    if (bodyObj.flowVoice) {
                        if (bodyObj.flowVoice !== 'None') {
                            var audioId = resolveVoiceMediaId(bodyObj.flowVoice) || bodyObj.flowVoice.toLowerCase();
                            if (audioId && bodyObj.requests && bodyObj.requests[0]) {
                                var req0 = bodyObj.requests[0];
                                req0.referenceAudio = [
                                    { mediaId: audioId }
                                ];
                                console.log('[Komfy Interceptor] Resolved and injected preset voice ' + bodyObj.flowVoice + ' to: ' + audioId);
                            }
                        }
                        delete bodyObj.flowVoice;
                        modifiedBody = true;
                    }
                    if (bodyObj.requests && bodyObj.requests[0] && bodyObj.requests[0].videoModelKey) {
                        var originalKey = bodyObj.requests[0].videoModelKey;
                        // Strip injected orientation substrings (Flow UI bug)
                        // e.g. veo_3_1_interpolation_lite_landscape_ → veo_3_1_interpolation_lite_
                        // e.g. veo_3_1_i2v_s_fast_ultra_fl_portrait_ → veo_3_1_i2v_s_fast_ultra_fl_
                        var sanitizedKey = originalKey
                            .replace(/_landscape_/g, '_')
                            .replace(/_portrait_/g, '_')
                            // Clean up double-underscore artifacts after strip
                            .replace(/__+/g, '_')
                            // Trim trailing underscore
                            .replace(/_$/, '');

                        // ★ LITE FRAMES REMAP (theo golden payload đã xác nhận)
                        // - Tất cả Lite I2V endpoints đều dùng: 'veo_3_1_i2v_lite'
                        //   (bao gồm cả StartAndEndImage — KHÔNG phải interpolation_lite)
                        var isLiteKey2 = sanitizedKey.includes('lite');
                        if (isLiteKey2) {
                            if ((url.includes('StartImage') || url.includes('EndImage') || url.includes('StartAndEndImage')) && sanitizedKey !== 'veo_3_1_i2v_lite') {
                                console.log('[Komfy Interceptor] Lite I2V REMAPPED:', sanitizedKey, '->', 'veo_3_1_i2v_lite');
                                sanitizedKey = 'veo_3_1_i2v_lite';
                            }
                        }

                        // ★ VEO 3.1 REFERENCE IMAGES REMAP
                        // Google Flow UI bug: selecting "Veo 3.1 - Fast" or "Veo 3.1 - Quality" with reference images sends
                        // veo_3_1_r2v_fast_ultra/veo_3_1_r2v_quality_ultra, which causes HTTP 500. Force it to veo_3_1_r2v_lite.
                        if (url.includes('batchAsyncGenerateVideoReferenceImages') && sanitizedKey.indexOf('veo_3_1_r2v_') !== -1) {
                            console.log('[Komfy Interceptor] Veo 3.1 R2V REMAPPED:', sanitizedKey, '->', 'veo_3_1_r2v_lite');
                            sanitizedKey = 'veo_3_1_r2v_lite';
                        }

                        if (originalKey !== sanitizedKey) {
                            bodyObj.requests[0].videoModelKey = sanitizedKey;
                            modifiedBody = true;
                            // Inject V2 model config just in case it's missing
                            bodyObj.useV2ModelConfig = true;
                            console.log('[Komfy Interceptor] Native UI Model Key PATCHED:', originalKey, '->', sanitizedKey);
                        }
                    }
                    if (modifiedBody) {
                        var stringifiedBody = JSON.stringify(bodyObj);
                        args[1] = Object.assign({}, reqInit, { body: stringifiedBody });
                        // SHADOW PAYLOAD: Emit to background for self-healing
                        window.postMessage({
                            type: 'KOMFY_SHADOW_PAYLOAD_VIDEO',
                            url: url,
                            bodyObj: bodyObj
                        }, '*');
                        console.log('[Komfy Interceptor] Extracted Shadow Payload for self-healing.');
                    } else {
                        // Even if not modified, emit the shadow payload
                        window.postMessage({
                            type: 'KOMFY_SHADOW_PAYLOAD_VIDEO',
                            url: url,
                            bodyObj: bodyObj
                        }, '*');
                        console.log('[Komfy Interceptor] Extracted Shadow Payload for self-healing (unmodified).');
                    }
                }
            } catch (err) {
                console.warn('[Komfy Interceptor] Native UI Model Key Fix Error:', err);
            }
        }

        // ★ I2V Frame Injection Bypass (NẾU bypass UI được chọn)
        // Giữ nguyên logic bypass nếu bạn muốn bật lại vào lúc khác
        if (window.__komfy_i2vData__ && url.includes('batchAsyncGenerateVideo')) {
            var i2v = window.__komfy_i2vData__;
            if (i2v.isOmni) {
                try {
                    var reqInit = args[1] || {};
                    var bodyStr = typeof reqInit.body === 'string' ? reqInit.body : null;
                    if (bodyStr) {
                        var bodyObj = JSON.parse(bodyStr);
                        if (bodyObj.requests && bodyObj.requests[0]) {
                            var req0 = bodyObj.requests[0];
                            var baseModelKey = i2v.videoModelKey || 'omni_flash_t2v';
                            
                            // Inject videoRefMediaId
                             if (i2v.videoRefMediaId) {
                                 req0.metadata = req0.metadata || {};
                                 req0.metadata.referenceVideos = [
                                     { mediaId: i2v.videoRefMediaId }
                                 ];
                             }
                            
                            // Swap URL + model key + referenceImages if image inputs are present
                            var newUrl = url;
                            if (i2v.referenceMediaIds && i2v.referenceMediaIds.length > 0) {
                                if (url.includes('batchAsyncGenerateVideoText')) {
                                    newUrl = url.replace('batchAsyncGenerateVideoText', 'batchAsyncGenerateVideoReferenceImages');
                                }
                                req0.videoModelKey = baseModelKey.replace('t2v', 'r2v');
                                req0.referenceImages = i2v.referenceMediaIds.map(function(id) {
                                    return { mediaId: id, imageUsageType: 'IMAGE_USAGE_TYPE_ASSET' };
                                });
                                // delete req0.aspectRatio; // Keep aspect ratio to prevent HTTP 400 Bad Request
                            } else {
                                req0.videoModelKey = baseModelKey;
                            }

                            // Resolve and inject audio/voice reference
                            var audioId = i2v.audioRefMediaId;
                            if (!audioId && i2v.flowVoice && i2v.flowVoice !== 'None') {
                                audioId = resolveVoiceMediaId(i2v.flowVoice) || i2v.flowVoice.toLowerCase();
                            }
                            if (audioId) {
                                req0.referenceAudio = [
                                    { mediaId: audioId }
                                ];
                                bodyObj.mediaGenerationContext = bodyObj.mediaGenerationContext || {};
                                bodyObj.mediaGenerationContext.audioFailurePreference = 'BLOCK_SILENCED_VIDEOS';
                            }
                        }
                        
                        bodyObj.useV2ModelConfig = true;
                        
                        // Clean up temp field flowVoice if present so API doesn't reject it
                        delete bodyObj.flowVoice;
                        
                        var newBody = JSON.stringify(bodyObj);
                        
                        console.log('[Komfy Interceptor] Omni INJECT: videoRef:', i2v.videoRefMediaId, '| audioRef:', audioId, '| model:', req0 ? req0.videoModelKey : 'unknown');
                        window.postMessage({
                            type: 'KOMFY_DEBUG_FETCH',
                            url: '[Omni-INJECT] ' + (newUrl !== url ? 'SWAPPED→' : '') + newUrl.substring(newUrl.lastIndexOf('/') + 1),
                            body: 'videoRef=' + (i2v.videoRefMediaId || 'none') + ' | audioRef=' + (audioId || 'none') + ' | model=' + (req0 ? req0.videoModelKey : 'unknown') + ' | bodyLen=' + newBody.length
                        }, '*');
                        
                        if (newUrl !== url) {
                            args[0] = newUrl;
                        }
                        args[1] = Object.assign({}, reqInit, { body: newBody });
                        window.__komfy_i2vData__ = null;
                        window.__komfy_i2vSwapDone__ = true; // ★ Flag cho video-gen.js post-submit check
                    }
                } catch(swapErr) {
                    console.error('[Komfy Interceptor] Omni inject error:', swapErr.message);
                }
            } else if (i2v.startImage || i2v.endImage) {
                try {
                    var reqInit = args[1] || {};
                    var bodyStr = typeof reqInit.body === 'string' ? reqInit.body : null;
                    if (bodyStr) {
                        var bodyObj = JSON.parse(bodyStr);
                        if (bodyObj.requests && bodyObj.requests[0]) {
                            var req0 = bodyObj.requests[0];
                            // Thêm startImage/endImage vào body với cropCoordinates (bắt buộc theo API mới)
                            var defaultCrop = { top: 0, left: 0, bottom: 1, right: 1 };
                            if (i2v.startImage) req0.startImage = { mediaId: i2v.startImage, cropCoordinates: i2v.startCrop || defaultCrop };
                            if (i2v.endImage) req0.endImage = { mediaId: i2v.endImage, cropCoordinates: i2v.endCrop || defaultCrop };
                            // Đổi videoModelKey sang I2V model
                            if (i2v.videoModelKey) {
                                // Google Flow API requires removing aspect ratio from key for I2V 3.1
                                var sanitizedModelKey = i2v.videoModelKey;
                                sanitizedModelKey = sanitizedModelKey.replace('_landscape_', '_');
                                sanitizedModelKey = sanitizedModelKey.replace('_portrait_', '_');
                                req0.videoModelKey = sanitizedModelKey;
                            }
                            // Resolve and inject audio/voice reference
                            var audioId = i2v.audioRefMediaId;
                            if (!audioId && i2v.flowVoice && i2v.flowVoice !== 'None') {
                                audioId = resolveVoiceMediaId(i2v.flowVoice) || i2v.flowVoice.toLowerCase();
                            }
                            if (audioId) {
                                req0.referenceAudio = [
                                    { mediaId: audioId }
                                ];
                                bodyObj.mediaGenerationContext = bodyObj.mediaGenerationContext || {};
                                bodyObj.mediaGenerationContext.audioFailurePreference = 'BLOCK_SILENCED_VIDEOS';
                                console.log('[Komfy Interceptor] I2V INJECT preset voice: ' + i2v.flowVoice + ' -> ' + audioId);
                            }
                        }
                        // Thêm useV2ModelConfig=true bắt buộc theo chuẩn API mới nhất
                        bodyObj.useV2ModelConfig = true;
                        var newBody = JSON.stringify(bodyObj);
                        // ★ SWAP URL: Đổi endpoint từ T2V → I2V tương ứng
                        // Google API batchAsyncGenerateVideoText KHÔNG chấp nhận startImage/endImage
                        // Phải đổi sang endpoint đúng: StartImage / EndImage / StartAndEndImage
                        var newUrl = url;
                        if (url.includes('batchAsyncGenerateVideoText')) {
                            if (i2v.startImage && i2v.endImage) {
                                newUrl = url.replace('batchAsyncGenerateVideoText', 'batchAsyncGenerateVideoStartAndEndImage');
                            } else if (i2v.startImage) {
                                newUrl = url.replace('batchAsyncGenerateVideoText', 'batchAsyncGenerateVideoStartImage');
                            } else if (i2v.endImage) {
                                newUrl = url.replace('batchAsyncGenerateVideoText', 'batchAsyncGenerateVideoEndImage');
                            }
                        }
                        console.log('[Komfy Interceptor] I2V INJECT:',
                            newUrl !== url ? ('URL SWAPPED → ' + newUrl.substring(newUrl.lastIndexOf('/') + 1)) : ('same URL: ' + url.substring(url.lastIndexOf('/') + 1)),
                            '| start:', (i2v.startImage || 'none').substring(0, 15),
                            '| end:', (i2v.endImage || 'none').substring(0, 15),
                            '| model:', i2v.videoModelKey || 'unchanged');
                        window.postMessage({
                            type: 'KOMFY_DEBUG_FETCH',
                            url: '[I2V-INJECT] ' + (newUrl !== url ? 'SWAPPED→' : '') + newUrl.substring(newUrl.lastIndexOf('/') + 1),
                            body: 'startImage=' + (i2v.startImage || 'none').substring(0, 25)
                                + ' | endImage=' + (i2v.endImage || 'none').substring(0, 25)
                                + ' | model=' + (i2v.videoModelKey || 'unchanged')
                                + ' | bodyLen=' + newBody.length
                        }, '*');
                        // Swap cả URL lẫn body
                        if (newUrl !== url) {
                            args[0] = newUrl;
                        }
                        args[1] = Object.assign({}, reqInit, { body: newBody });
                        window.__komfy_i2vData__ = null;
                        window.__komfy_i2vSwapDone__ = true; // ★ Flag cho video-gen.js post-submit check
                    }
                } catch(swapErr) {
                    console.error('[Komfy Interceptor] I2V inject error:', swapErr.message);
                    window.postMessage({
                        type: 'KOMFY_DEBUG_FETCH',
                        url: '[I2V-INTERCEPTOR-ERROR]',
                        body: 'inject error: ' + swapErr.message
                    }, '*');
                }
            } else if (i2v.isV2V) {
                try {
                    var reqInit = args[1] || {};
                    var bodyStr = typeof reqInit.body === 'string' ? reqInit.body : null;
                    if (bodyStr) {
                        var bodyObj = JSON.parse(bodyStr);
                        if (bodyObj.requests && bodyObj.requests[0]) {
                            var req0 = bodyObj.requests[0];
                            // Inject videoInput
                            if (i2v.videoRefMediaId) {
                                req0.videoInput = { mediaId: i2v.videoRefMediaId };
                            }
                            // Inject reference images (for Omni+video: image reference passed alongside video ref)
                            if (i2v.referenceMediaIds && i2v.referenceMediaIds.length > 0) {
                                var imgRefs = i2v.referenceMediaIds.filter(function(id) {
                                    return id !== i2v.videoRefMediaId && id !== i2v.audioRefMediaId;
                                });
                                if (imgRefs.length > 0) {
                                    req0.referenceImages = imgRefs.map(function(id) {
                                        return { mediaId: id, imageUsageType: 'IMAGE_USAGE_TYPE_ASSET' };
                                    });
                                }
                            }
                            // Inject audioInput
                            var audioId = i2v.audioRefMediaId;
                            if (!audioId && i2v.flowVoice && i2v.flowVoice !== 'None') {
                                audioId = resolveVoiceMediaId(i2v.flowVoice) || i2v.flowVoice.toLowerCase();
                            }
                            if (audioId) {
                                req0.referenceAudio = [
                                    { mediaId: audioId }
                                ];
                                bodyObj.mediaGenerationContext = bodyObj.mediaGenerationContext || {};
                                bodyObj.mediaGenerationContext.audioFailurePreference = 'BLOCK_SILENCED_VIDEOS';
                            }
                            req0.videoModelKey = 'abra_edit';
                        }
                        // V2V Edit video does not support useV2ModelConfig
                        delete bodyObj.useV2ModelConfig;
                        var newBody = JSON.stringify(bodyObj);
                        
                        // Swap URL from Text/ReferenceImages to EditVideo
                        var newUrl = url;
                        if (url.includes('batchAsyncGenerateVideoText')) {
                            newUrl = url.replace('batchAsyncGenerateVideoText', 'batchAsyncGenerateVideoEditVideo');
                        } else if (url.includes('batchAsyncGenerateVideoReferenceImages')) {
                            newUrl = url.replace('batchAsyncGenerateVideoReferenceImages', 'batchAsyncGenerateVideoEditVideo');
                        }
                        console.log('[Komfy Interceptor] V2V INJECT:',
                            newUrl !== url ? ('URL SWAPPED → ' + newUrl.substring(newUrl.lastIndexOf('/') + 1)) : ('same URL: ' + url.substring(url.lastIndexOf('/') + 1)),
                            '| videoRef:', (i2v.videoRefMediaId || 'none').substring(0, 15),
                            '| refImages:', (i2v.referenceMediaIds || []).length,
                            '| model: abra_edit');
                        window.postMessage({
                            type: 'KOMFY_DEBUG_FETCH',
                            url: '[V2V-INJECT] ' + (newUrl !== url ? 'SWAPPED→' : '') + newUrl.substring(newUrl.lastIndexOf('/') + 1),
                            body: 'videoRefMediaId=' + (i2v.videoRefMediaId || 'none').substring(0, 25)
                                + ' | refImages=' + (i2v.referenceMediaIds || []).length
                                + ' | model=abra_edit'
                                + ' | bodyLen=' + newBody.length
                        }, '*');
                        
                        if (newUrl !== url) {
                            args[0] = newUrl;
                        }
                        args[1] = Object.assign({}, reqInit, { body: newBody });
                        window.__komfy_i2vData__ = null;
                        window.__komfy_i2vSwapDone__ = true; // ★ Flag cho video-gen.js post-submit check
                    }
                } catch(swapErr) {
                    console.error('[Komfy Interceptor] V2V inject error:', swapErr.message);
                }
            } else {
                // Standard T2V/Ingredients with voice/audio preset
                try {
                    var reqInit = args[1] || {};
                    var bodyStr = typeof reqInit.body === 'string' ? reqInit.body : null;
                    if (bodyStr) {
                        var bodyObj = JSON.parse(bodyStr);
                        if (bodyObj.requests && bodyObj.requests[0]) {
                            var req0 = bodyObj.requests[0];
                            var audioId = i2v.audioRefMediaId;
                            if (!audioId && i2v.flowVoice && i2v.flowVoice !== 'None') {
                                audioId = resolveVoiceMediaId(i2v.flowVoice) || i2v.flowVoice.toLowerCase();
                            }
                            if (audioId) {
                                req0.referenceAudio = [
                                    { mediaId: audioId }
                                ];
                                bodyObj.mediaGenerationContext = bodyObj.mediaGenerationContext || {};
                                bodyObj.mediaGenerationContext.audioFailurePreference = 'BLOCK_SILENCED_VIDEOS';
                                console.log('[Komfy Interceptor] T2V/Ingredients INJECT: audioRef:', audioId);
                            }
                        }
                        var newBody = JSON.stringify(bodyObj);
                        args[1] = Object.assign({}, reqInit, { body: newBody });
                        window.__komfy_i2vData__ = null;
                        window.__komfy_i2vSwapDone__ = true; // ★ Flag cho video-gen.js post-submit check
                    }
                } catch(swapErr) {
                    console.error('[Komfy Interceptor] T2V inject error:', swapErr.message);
                }
            }
        }
        // ★ Log khi URL la batchAsyncGenerateVideoText nhung KHONG co i2vData
        else if (!window.__komfy_i2vData__ && url.includes('batchAsyncGenerateVideoText')) {
            window.postMessage({
                type: 'KOMFY_DEBUG_FETCH',
                url: '[I2V-INTERCEPTOR-NO-DATA] batchAsyncGenerateVideoText called but __komfy_i2vData__ is NULL!',
                body: 'This means I2V swap did NOT happen — request sent as plain Text-to-Video'
            }, '*');
        }

        // ★ Fetch counter — track all aisandbox fetches after submit for diagnostics
        if (window.__komfy_clickTime && url.includes('aisandbox')) {
            window.__komfy_fetchCount__ = (window.__komfy_fetchCount__ || 0) + 1;
            window.__komfy_fetchUrls__ = window.__komfy_fetchUrls__ || [];
            window.__komfy_fetchUrls__.push(url.substring(url.lastIndexOf('/') + 1).substring(0, 50));
        }

        // ★ Capture Bearer token from ANY googleapis/Google API request
        // OAuth2 access token (ya29.xxx) works across Google APIs — capture from any source
        if (url.includes('googleapis.com') || url.includes('google.com/') || url.includes('labs.google/')) {
            try {
                const reqInit = args[1] || {};
                const headers = reqInit.headers || {};
                // Headers can be Headers object, array, or plain object
                let authValue = null;
                if (headers instanceof Headers) {
                    authValue = headers.get('authorization') || headers.get('Authorization');
                } else if (Array.isArray(headers)) {
                    const entry = headers.find(h => h[0]?.toLowerCase() === 'authorization');
                    if (entry) authValue = entry[1];
                } else {
                    authValue = headers['authorization'] || headers['Authorization'];
                }
                if (authValue && authValue.startsWith('Bearer ')) {
                    // Extract projectId from URL (e.g., /projects/{id}/locations/)
                    const projMatch = url.match(/projects\/([^\/]+)\/locations/);
                    const projectId = projMatch ? projMatch[1] : null;
                    
                    window.__komfy_bearerToken__ = authValue;
                    if (projectId) {
                        window.__komfy_projectId__ = projectId;
                    }
                    
                    window.postMessage({
                        type: 'KOMFY_TOKEN_CAPTURED',
                        token: authValue,
                        projectId: projectId
                    }, '*');

                    // Trigger async fetch of voices if not already cached
                    if (!localStorage.getItem('komfy_system_voices')) {
                        setTimeout(function() {
                            fetchSystemVoices(authValue, projectId);
                        }, 1000);
                    }
                }
            } catch(e) {}
        }

        if (url.includes('aisandbox') && (url.includes('video') || url.includes('image') || url.includes('batchGenerate'))) {
            try {
                const reqInit = args[1];
                let bodyStr = reqInit?.body ? (typeof reqInit.body === 'string' ? reqInit.body : 'Non-string body') : 'No body';
                // Strip recaptcha token (rat dai) de thay body structure that
                bodyStr = bodyStr.replace(/"token":"[^"]{50,}"/, '"token":"[RECAPTCHA_STRIPPED]"');

                // ★ DEBUG: Extract frame info from original body for I2V diagnosis
                let frameInfo = '';
                try {
                    const parsedBody = JSON.parse(reqInit?.body || '{}');
                    const req0 = parsedBody?.requests?.[0];
                    if (req0) {
                        frameInfo = ' | startImage:' + (req0.startImage ? JSON.stringify(req0.startImage) : 'NONE')
                                  + ' | endImage:' + (req0.endImage ? JSON.stringify(req0.endImage) : 'NONE')
                                  + ' | modelKey:' + (req0.videoModelKey || 'N/A');
                    }
                } catch(pe) {}

                // ★ DEBUG: Capture request OPTIONS (credentials/mode/method/header names) to compare
                //   how the genuine Flow app calls the endpoint vs our injected fetch.
                let optsInfo = '';
                try {
                    let headerNames = [];
                    const h = reqInit?.headers;
                    if (h instanceof Headers) { headerNames = [...h.keys()]; }
                    else if (Array.isArray(h)) { headerNames = h.map(e => e[0]); }
                    else if (h && typeof h === 'object') { headerNames = Object.keys(h); }
                    optsInfo = ' | OPTS: credentials=' + (reqInit?.credentials || 'default')
                             + ' mode=' + (reqInit?.mode || 'default')
                             + ' method=' + (reqInit?.method || 'GET')
                             + ' headers=[' + headerNames.join(',') + ']';
                } catch(oe) {}

                window.postMessage({
                    type: 'KOMFY_DEBUG_FETCH',
                    url: url,
                    body: '[ORIGINAL PRE-CDP]' + frameInfo + optsInfo + '\n' + (bodyStr.length > 4000 ? bodyStr.substring(0, 4000) + '...[truncated]' : bodyStr)
                }, '*');
            } catch(e) {}
        }

        const result = await originalFetch.apply(this, args);

        // Intercept response video generation
        // Match BOTH batchAsyncGenerateVideoText AND batchAsyncGenerateVideoReferenceImages
        // (Ingredients mode uses ReferenceImages endpoint)
        if (url.includes('aisandbox-pa.googleapis.com') &&
            url.includes('batchAsyncGenerateVideo')) {
            try {
                const clone = result.clone();
                const data = await clone.json();
                const generationId = data.generationResults?.[0]?.generationId
                    || data.workflows?.[0]?.metadata?.primaryMediaId
                    || data.media?.[0]?.name
                    || data.generationId || data.operationId || data.name
                    || (Array.isArray(data) && data[0]?.generationId)
                    || (Array.isArray(data) && data[0]?.name);

                const apiError = data?.error?.message || data?.error?.status
                    || data?.generationResults?.[0]?.error?.message
                    || (Array.isArray(data) && data[0]?.error?.message);

                const shortData = JSON.stringify(data).substring(0, 400);
                const keys = JSON.stringify(Object.keys(data || {}));

                // ★ Forward ALL response info via postMessage → SW log file
                window.postMessage({
                    type: 'KOMFY_DEBUG_FETCH',
                    url: url + ' [RESPONSE status=' + result.status + ']',
                    body: 'genId=' + (generationId || 'none') + ' | error=' + (apiError || 'none') + ' | keys=' + keys + ' | data=' + shortData
                }, '*');

                if (generationId) {
                    // ★ Store genId for V2V-NoCDP path to read
                    window.__komfy_genId__ = generationId;
                    window.__komfy_genIdAt__ = Date.now();
                    window.postMessage({
                        type: 'KOMFY_GENERATION_CAPTURED',
                        generationId,
                        timestamp: Date.now()
                    }, '*');
                }
            } catch(e) {
                window.postMessage({
                    type: 'KOMFY_DEBUG_FETCH',
                    url: url + ' [RESPONSE_PARSE_ERROR status=' + result.status + ']',
                    body: 'parseError=' + e.message
                }, '*');
            }
        }

        // ★ Capture GCS video URLs from any response (when Flow loads project media)
        // Flow fetches video data via tRPC or aisandbox API → response contains GCS signed URL
        if (url.includes('storage.googleapis.com') || url.includes('googleusercontent.com')) {
            // Direct fetch to GCS — the URL itself is the video URL
            if (!url.includes('gstatic.com') && !url.includes('/website/flow/')) {
                window.__komfy_video_urls__['_direct_gcs_' + Date.now()] = url;
                _reportVideoUrl('direct-gcs', url);
            }
        }
        // Capture video URLs from tRPC/API responses
        if ((url.includes('trpc') && url.includes('media')) ||
            (url.includes('aisandbox') && !url.includes('batchAsyncGenerateVideo') && !url.includes('batchCheckAsync'))) {
            try {
                const clone = result.clone();
                const txt = await clone.text();
                // Find GCS URLs in response
                const gcsMatches = txt.matchAll(/"(https:\/\/[^"]*storage\.googleapis\.com[^"]*)"/g);
                for (const m of gcsMatches) {
                    window.__komfy_video_urls__['_resp_' + Date.now()] = m[1];
                    _reportVideoUrl('resp-gcs via ' + url.substring(0, 120), m[1]);
                }
                const ucMatches = txt.matchAll(/"(https:\/\/[^"]*googleusercontent\.com\/[^"]*video[^"]*)"/gi);
                for (const m of ucMatches) {
                    window.__komfy_video_urls__['_uc_' + Date.now()] = m[1];
                    _reportVideoUrl('resp-uc via ' + url.substring(0, 120), m[1]);
                }
            } catch(e) {}
        }

        return result;
    };

    // ★ Also intercept XMLHttpRequest (some media loads may use XHR)
    const origXHROpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
        this.__komfy_url = url;
        return origXHROpen.call(this, method, url, ...rest);
    };
    const origXHRSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function(...args) {
        this.addEventListener('load', function() {
            const url = this.__komfy_url || '';
            if (url.includes('storage.googleapis.com') || url.includes('googleusercontent.com')) {
                if (!url.includes('gstatic.com')) {
                    window.__komfy_video_urls__['_xhr_' + Date.now()] = url;
                    _reportVideoUrl('xhr', url);
                }
            }
        });
        return origXHRSend.apply(this, args);
    };
})();
