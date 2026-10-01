/**
 * Grok Video Generation — Content Script (ISOLATED world)
 * Injected into grok.com via manifest or chrome.scripting.executeScript
 *
 * Handles endpoint: 'grokGenerateVideo'
 * Strategy:
 *   1. Use grok.com's internal REST API directly (hidden API via session cookies)
 *   2. Fallback: DOM automation (type prompt → click generate → poll result)
 *
 * Internal API flow (from captured payloads):
 *   Step 1: Upload start image (if I2V)
 *     POST https://grok.com/rest/app-chat/upload-file
 *     Body: { fileName, fileMimeType, fileSource: "IMAGINE_SELF_UPLOAD_FILE_SOURCE", content: base64 }
 *     Response: { fileMetadata: { fileId: "uuid", ... } }
 *
 *   Step 2: Create video conversation
 *     POST https://grok.com/rest/app-chat/conversations/new
 *     Body: {
 *       temporary: true,
 *       modelName: "imagine-video-gen",
 *       message: "prompt --mode=custom",            // or "imageUrl prompt --mode=custom" for I2V
 *       fileAttachments: ["fileId"],                 // only for I2V
 *       enableSideBySide: true,
 *       responseMetadata: {
 *         experiments: [],
 *         modelConfigOverride: { modelMap: { videoGenModelConfig: {
 *           parentPostId: "fileId",                  // only for I2V
 *           aspectRatio: "16:9",
 *           videoLength: 6,
 *           resolutionName: "720p"
 *         }}}
 *       }
 *     }
 *     Response: SSE stream with video result
 */

// Guard against double injection
if (typeof window.__komfyGrokVideoInjected === 'undefined') {
    window.__komfyGrokVideoInjected = true;

    // ═══════════════════════════════════════════════════
    // MESSAGE HANDLER
    // ═══════════════════════════════════════════════════
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.action === 'GENERATE_VIDEO_GROK') {
            console.log('[Komfy Grok] Received video task:', message.prompt?.substring(0, 50));
            (async () => {
                try {
                    const result = await generateGrokVideo(message);
                    sendResponse({ ok: true, ...result });
                } catch (err) {
                    console.error('[Komfy Grok] Error:', err);
                    sendResponse({ ok: false, error: err.message });
                }
            })();
            return true; // Keep channel open for async response
        }
    });

    // ═══════════════════════════════════════════════════
    // HELPERS
    // ═══════════════════════════════════════════════════
    function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

    /**
     * Extract cookies from the current page context for API requests.
     * grok.com uses httpOnly cookies, but fetch() from page context includes them automatically.
     */
    async function grokFetch(url, options = {}) {
        const defaultHeaders = {
            'accept': '*/*',
            'content-type': 'application/json',
            'origin': 'https://grok.com',
            'referer': 'https://grok.com/',
        };
        return fetch(url, {
            ...options,
            headers: { ...defaultHeaders, ...options.headers },
            credentials: 'include', // Include cookies for authentication
        });
    }

    // ═══════════════════════════════════════════════════
    // STEP 1: UPLOAD IMAGE (for I2V)
    // ═══════════════════════════════════════════════════
    async function uploadImageToGrok(imageDataUrl) {
        if (!imageDataUrl || !imageDataUrl.startsWith('data:')) {
            throw new Error('Invalid image data for upload');
        }

        const [header, b64] = imageDataUrl.split(',');
        const mime = header.match(/:(.*?);/)?.[1] || 'image/jpeg';
        const ext = mime.includes('png') ? 'png' : 'jpg';
        const fileName = `komfy_${Date.now()}.${ext}`;

        console.log('[Komfy Grok] Uploading image...', fileName, 'size:', (b64.length * 0.75 / 1024).toFixed(0), 'KB');

        const uploadRes = await grokFetch('https://grok.com/rest/app-chat/upload-file', {
            method: 'POST',
            body: JSON.stringify({
                fileName,
                fileMimeType: mime,
                fileSource: 'IMAGINE_SELF_UPLOAD_FILE_SOURCE',
                content: b64,
            }),
        });

        if (!uploadRes.ok) {
            const errText = await uploadRes.text().catch(() => '');
            throw new Error(`Image upload failed: HTTP ${uploadRes.status} - ${errText.substring(0, 200)}`);
        }

        const data = await uploadRes.json();
        const fileId = data?.fileMetadata?.fileId || data?.fileId || data?.id;

        if (!fileId) {
            console.error('[Komfy Grok] Upload response:', JSON.stringify(data).substring(0, 300));
            throw new Error('Upload succeeded but no fileId returned');
        }

        console.log('[Komfy Grok] Upload done! fileId:', fileId);
        return fileId;
    }

    // ═══════════════════════════════════════════════════
    // STEP 2: GENERATE VIDEO (Internal API)
    // ═══════════════════════════════════════════════════
    async function generateViaInternalAPI(prompt, options = {}) {
        const {
            fileId = null,
            aspectRatio = '16:9',
            duration = 6,
            resolution = '720p',
        } = options;

        const ASSETS_BASE = 'https://assets.grok.com/';

        // Step A: Create media post to get parentPostId (T2V only)
        let parentPostId = fileId; // I2V: fileId IS the parentPostId
        if (!fileId) {
            console.log('[Komfy Grok] Creating media post...');
            const postRes = await grokFetch('https://grok.com/rest/media/post/create', {
                method: 'POST',
                body: JSON.stringify({ mediaType: 'MEDIA_POST_TYPE_VIDEO', prompt }),
            });
            if (!postRes.ok) {
                const t = await postRes.text().catch(() => '');
                throw new Error(`post/create failed: HTTP ${postRes.status} - ${t.substring(0, 200)}`);
            }
            const postData = await postRes.json();
            parentPostId = postData?.post?.id;
            if (!parentPostId) throw new Error('post/create returned no post.id');
            console.log('[Komfy Grok] parentPostId:', parentPostId);
        }

        // Step B: Start video generation via conversations/new
        const body = {
            temporary: true,
            modelName: 'imagine-video-gen',
            message: `${prompt} --mode=custom`,
            enableSideBySide: true,
            responseMetadata: {
                experiments: [],
                modelConfigOverride: { modelMap: { videoGenModelConfig: {
                    parentPostId, aspectRatio,
                    videoLength: parseInt(duration, 10),
                    resolutionName: resolution,
                }}}
            }
        };
        if (fileId) body.fileAttachments = [fileId];

        console.log('[Komfy Grok] POST /conversations/new | parentPostId:', parentPostId);
        const genRes = await grokFetch('https://grok.com/rest/app-chat/conversations/new', {
            method: 'POST',
            body: JSON.stringify(body),
        });

        if (!genRes.ok) {
            const errText = await genRes.text().catch(() => '');
            throw new Error(`Video generation failed: HTTP ${genRes.status} - ${errText.substring(0, 200)}`);
        }

        // Parse concatenated JSON stream: {...}{...}{...}
        const reader = genRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let videoUrl = null;
        let lastError = null;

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
                try {
                    const data = JSON.parse(trimmed);
                    const svr = data?.result?.response?.streamingVideoGenerationResponse;
                    if (svr) {
                        if (typeof svr.progress === 'number') {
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
        // Process remaining buffer
        if (buffer.trim()) {
            try {
                const data = JSON.parse(buffer.trim());
                const svr = data?.result?.response?.streamingVideoGenerationResponse;
                if (svr?.videoUrl) {
                    videoUrl = svr.videoUrl.startsWith('http') ? svr.videoUrl : ASSETS_BASE + svr.videoUrl;
                }
            } catch (_) {}
        }

        if (videoUrl) return { videoUrl };
        if (lastError) throw new Error(`Grok error: ${typeof lastError === 'string' ? lastError : JSON.stringify(lastError)}`);
        throw new Error('No video URL found in Grok response stream');
    }

    // ═══════════════════════════════════════════════════
    // MAIN: ORCHESTRATOR
    // ═══════════════════════════════════════════════════
    async function generateGrokVideo(params) {
        const {
            prompt,
            duration = 6,
            aspectRatio = '16:9',
            resolution = '720p',
            startImage = null, // base64 data URL for I2V
        } = params;

        let fileId = null;

        // Step 1: Upload start image if provided (I2V mode)
        if (startImage && startImage.startsWith('data:')) {
            console.log('[Komfy Grok] I2V mode: uploading start image...');
            fileId = await uploadImageToGrok(startImage);
        }

        // Step 2: Try internal API first
        try {
            console.log('[Komfy Grok] Strategy 1: Internal API...');
            const result = await generateViaInternalAPI(prompt, {
                fileId,
                aspectRatio,
                duration,
                resolution,
            });

            if (result.videoUrl) {
                // Download video to base64
                console.log('[Komfy Grok] Downloading video...', result.videoUrl.substring(0, 80));
                const videoBase64 = await downloadVideoAsBase64(result.videoUrl);
                if (videoBase64) {
                    return { base64: videoBase64, mimeType: 'video/mp4' };
                }
                // Fallback: return the URL directly
                return { videoUrl: result.videoUrl };
            }
        } catch (apiErr) {
            console.warn('[Komfy Grok] Internal API failed:', apiErr.message);
            console.log('[Komfy Grok] Strategy 2: DOM Automation fallback...');
        }

        // Step 3: DOM Automation fallback
        return await generateViaDOM(prompt, aspectRatio, duration, startImage);
    }

    // ═══════════════════════════════════════════════════
    // DOWNLOAD VIDEO AS BASE64
    // ═══════════════════════════════════════════════════
    async function downloadVideoAsBase64(url) {
        try {
            const res = await fetch(url, { credentials: 'include', redirect: 'follow' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const buf = await res.arrayBuffer();
            const u8 = new Uint8Array(buf);
            let binary = '';
            const chunkSize = 8192;
            for (let i = 0; i < u8.length; i += chunkSize) {
                binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunkSize));
            }
            return btoa(binary);
        } catch (e) {
            console.error('[Komfy Grok] Video download failed:', e.message);
            return null;
        }
    }

    // ═══════════════════════════════════════════════════
    // DOM AUTOMATION FALLBACK
    // ═══════════════════════════════════════════════════
    async function generateViaDOM(prompt, aspectRatio, duration, startImage) {
        console.log('[Komfy Grok] DOM fallback: navigating to Imagine...');

        // Ensure we're on the imagine page
        if (!window.location.pathname.includes('/imagine')) {
            window.location.href = 'https://grok.com/imagine';
            await sleep(3000);
        }

        // Find the prompt textarea
        const textarea = document.querySelector('textarea') ||
                          document.querySelector('[contenteditable="true"]') ||
                          document.querySelector('input[type="text"]');

        if (!textarea) {
            throw new Error('Prompt input not found on grok.com/imagine');
        }

        // Clear and type prompt
        if (textarea.tagName === 'TEXTAREA' || textarea.tagName === 'INPUT') {
            const nativeSetter = Object.getOwnPropertyDescriptor(
                textarea.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
                'value'
            )?.set;
            if (nativeSetter) nativeSetter.call(textarea, prompt);
            else textarea.value = prompt;
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
            // ContentEditable
            textarea.focus();
            document.execCommand('selectAll', false, null);
            document.execCommand('insertText', false, prompt);
        }
        await sleep(500);

        // TODO: Set aspect ratio, duration via UI dropdowns
        // This depends on grok.com's actual UI structure which we couldn't inspect

        // Find and click Generate/Submit button
        const submitBtn = Array.from(document.querySelectorAll('button')).find(btn => {
            const txt = btn.textContent.trim().toLowerCase();
            return txt.includes('generate') || txt.includes('create') || txt.includes('tạo') ||
                   txt.includes('submit') || txt.includes('send') || txt.includes('gửi');
        }) || document.querySelector('button[type="submit"]');

        if (submitBtn) {
            submitBtn.click();
        } else {
            // Try Enter key
            textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        }
        await sleep(2000);

        // Poll for video result in DOM
        console.log('[Komfy Grok] Waiting for video result in DOM...');
        return await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                observer.disconnect();
                reject(new Error('Video generation timed out after 300s'));
            }, 300000); // 5 min timeout

            const checkForVideo = () => {
                // Look for video elements
                const videos = document.querySelectorAll('video');
                for (const video of videos) {
                    const src = video.src || video.querySelector('source')?.src;
                    if (src && src.includes('assets.grok.com')) {
                        clearTimeout(timeout);
                        observer.disconnect();
                        console.log('[Komfy Grok] Found video element:', src.substring(0, 80));
                        resolve({ videoUrl: src });
                        return;
                    }
                }

                // Look for video links
                const links = document.querySelectorAll('a[href*="assets.grok.com"]');
                for (const link of links) {
                    if (link.href.includes('video') || link.href.includes('.mp4')) {
                        clearTimeout(timeout);
                        observer.disconnect();
                        resolve({ videoUrl: link.href });
                        return;
                    }
                }
            };

            const observer = new MutationObserver(checkForVideo);
            observer.observe(document.body, { childList: true, subtree: true, attributes: true });
            checkForVideo(); // Initial check
        });
    }

    console.log('[Komfy Grok Video] Content script loaded ✅');
}
