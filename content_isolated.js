// ISOLATED world - bridge giua MAIN world va background.js

window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;

    // XBV token tu page
    if (event.data.type === 'KOMFY_XBV_TOKEN') {
        try { chrome.runtime.sendMessage({ action: 'UPDATE_XBV', xbv: event.data.xbv, projectId: event.data.projectId }); } catch(e) {}
    }

    // ★ Bearer token captured from fetch interceptor
    if (event.data.type === 'KOMFY_TOKEN_CAPTURED') {
        try { chrome.runtime.sendMessage({ action: 'TOKEN_CAPTURED', token: event.data.token, projectId: event.data.projectId }); } catch(e) {}
    }

    // State (projectId)
    if (event.data.type === 'KOMFY_STATE') {
        try { chrome.runtime.sendMessage({ action: 'UPDATE_STATE', projectId: event.data.projectId }); } catch(e) {}
    }

    // Ket qua UI automation (generationId)
    if (event.data.type === 'KOMFY_UI_RESULT') {
        try { chrome.runtime.sendMessage({ action: 'UI_RESULT', requestId: event.data.requestId, success: event.data.success, generationId: event.data.generationId, error: event.data.error }); } catch(e) {}
    }

    if (event.data.type === 'KOMFY_ORGANIC_RECAPTCHA') {
        try { chrome.runtime.sendMessage({ action: 'CACHE_RECAPTCHA_TOKEN', token: event.data.token }); } catch(e) {}
    }

    if (event.data.type === 'KOMFY_IMAGE_GEN_RECAPTCHA') {
        try { chrome.runtime.sendMessage({ action: 'CACHE_IMAGE_GEN_TOKEN', token: event.data.token }); } catch(e) {}
    }

    // Debug logs tu content_main.js
    if (event.data.type === 'KOMFY_DEBUG') {
        console.log('[Komfy DEBUG]', event.data.msg);
        try { chrome.runtime.sendMessage({ action: 'DEBUG_LOG', msg: event.data.msg }); } catch(e) {}
    }

    if (event.data.type === 'KOMFY_DEBUG_FETCH') {
        try { chrome.runtime.sendMessage({ action: 'DEBUG_LOG', msg: `FETCH: ${event.data.url}\nBODY: ${event.data.body}` }); } catch(e) {}
    }

    // Shadow Payload for Self-Healing Architecture
    if (event.data.type === 'KOMFY_SHADOW_PAYLOAD_VIDEO') {
        try {
            chrome.runtime.sendMessage({
                action: 'SAVE_SHADOW_PAYLOAD',
                url: event.data.url,
                bodyObj: event.data.bodyObj
            });
        } catch(e) {
            console.warn('[Komfy] Shadow payload forward error:', e);
        }
    }
});

// Nhan lenh tu background.js de thuc hien UI automation
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // ★ On-demand reCAPTCHA token from content script MAIN world context
    // (better score than background's chrome.scripting.executeScript)
    if (message.action === 'REQUEST_RECAPTCHA_TOKEN') {
        const requestId = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
        window.postMessage({ type: 'KOMFY_REQUEST_TOKEN', requestId, action: message.action_type || 'image_generation' }, '*');
        const handler = function(event) {
            if (!event.data || event.data.type !== 'KOMFY_TOKEN_READY') return;
            if (event.data.requestId !== requestId) return;
            window.removeEventListener('message', handler);
            sendResponse({ token: event.data.token, source: event.data.source, error: event.data.error });
        };
        window.addEventListener('message', handler);
        setTimeout(function() {
            window.removeEventListener('message', handler);
            sendResponse({ token: null, error: 'timeout' });
        }, 12000);
        return true; // async
    }

    if (message.action === 'GENERATE_UI') {
        window.postMessage({
            type: 'KOMFY_GENERATE_UI',
            requestId: message.requestId,
            prompt: message.prompt,
        }, '*');

        // Lang nghe ket qua
        const handler = (event) => {
            if (!event.data || event.data.type !== 'KOMFY_UI_RESULT') return;
            if (event.data.requestId !== message.requestId) return;
            window.removeEventListener('message', handler);
            sendResponse({ generationId: event.data.generationId, error: event.data.error, success: event.data.success });
        };
        window.addEventListener('message', handler);
        return true; // async
    }
});
