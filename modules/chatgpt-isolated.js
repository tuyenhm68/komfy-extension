/**
 * ChatGPT Web DOM Automation
 * Injected into chatgpt.com via ISOLATED world
 */

window.komfyChatGPTMutex = window.komfyChatGPTMutex || new class {
    constructor() { this.locked = false; this.queue = []; }
    async acquire() {
        if (!this.locked) { this.locked = true; return; }
        return new Promise(resolve => this.queue.push(resolve));
    }
    release() {
        if (this.queue.length > 0) { const next = this.queue.shift(); next(); }
        else { this.locked = false; }
    }
}();

if (!window.komfyChatgptInjected) {
    window.komfyChatgptInjected = true;
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.action === 'GENERATE_IMAGE_CHATGPT') {
            // DEBUG: Log what we receive
            const imgs = message.imageInputs || [];
            console.log(`[Komfy ChatGPT] Received task | imageInputs count: ${imgs.length}`);
            
            // Execute in order using Mutex to prevent overlapping prompts
            (async () => {
                await window.komfyChatGPTMutex.acquire();
                try {
                    const result = await generateImage(message.prompt, message.aspectRatio, imgs);
                    sendResponse({ ok: true, imageUrl: result.imageUrl });
                } catch (err) {
                    sendResponse({ ok: false, error: err.message });
                } finally {
                    window.komfyChatGPTMutex.release();
                }
            })();
            
            return true; // Keep message channel open for async sendResponse
        }
    });
}

async function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

async function simulateClick(element) {
    const events = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
    for (const evt of events) {
        element.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window }));
        await sleep(20);
    }
}

async function simulateType(inputElement, text) {
    inputElement.focus();
    if (inputElement.isContentEditable) {
        // ChatGPT new UI uses a ProseMirror contenteditable div (#prompt-textarea)
        document.execCommand('selectAll', false, null);
        document.execCommand('insertText', false, text);
        inputElement.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
        // Fallback for native textarea
        const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
        if (nativeInputValueSetter) {
            try { nativeInputValueSetter.call(inputElement, text); } catch(e) {}
        } else {
            inputElement.value = text;
        }
        inputElement.dispatchEvent(new Event('input', { bubbles: true }));
        inputElement.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await sleep(500); // Wait for React to re-render the Send button
}

async function waitForElement(selector, timeoutMs = 10000, context = document) {
    return new Promise((resolve, reject) => {
        const el = context.querySelector(selector);
        if (el) return resolve(el);

        let observer;
        const timer = setTimeout(() => {
            if (observer) observer.disconnect();
            reject(new Error(`Timeout waiting for ${selector}`));
        }, timeoutMs);

        observer = new MutationObserver(() => {
            const el = context.querySelector(selector);
            if (el) {
                clearTimeout(timer);
                observer.disconnect();
                resolve(el);
            }
        });

        observer.observe(context, { childList: true, subtree: true });
    });
}

/**
 * Upload reference images to ChatGPT.
 * Finds ChatGPT's hidden <input type="file"> element and injects files via DataTransfer.
 * This approach does NOT require document focus (unlike clipboard API).
 */
async function uploadImages(imageDataUrls) {
    if (!imageDataUrls || imageDataUrls.length === 0) return;
    console.log(`[Komfy ChatGPT] Uploading ${imageDataUrls.length} reference image(s) via file input...`);

    // Convert all data URLs to File objects first
    const files = [];
    for (let idx = 0; idx < imageDataUrls.length; idx++) {
        const dataUrl = imageDataUrls[idx];
        if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
            console.error(`[Komfy ChatGPT] Image ${idx+1} is not a valid data URL, skipping.`);
            continue;
        }
        const [header, b64] = dataUrl.split(',');
        const mime = header.match(/:(.*?);/)?.[1] || 'image/png';
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        files.push(new File([bytes], `ref_image_${idx}.png`, { type: mime }));
        console.log(`[Komfy ChatGPT] Image ${idx+1} ready: ${bytes.length} bytes`);
    }
    if (files.length === 0) return;

    // --- Step 1: Try to find an existing hidden <input type="file"> in the DOM ---
    let fileInput = document.querySelector('input[type="file"]');
    console.log(`[Komfy ChatGPT] Hidden file input found before menu: ${!!fileInput}`);

    if (!fileInput) {
        // Step 2: Open + menu and click "Add photos & files" to create the file input
        const attachBtn = document.querySelector('#composer-plus-btn') ||
                          document.querySelector('button[data-testid="composer-plus-btn"]');
        if (!attachBtn) {
            console.warn('[Komfy ChatGPT] + button not found for file upload.');
            return;
        }

        attachBtn.click();
        await sleep(600);

        // Find "Add photos & files" menu item (role="menuitem", not "menuitemradio")
        const menuItems = Array.from(document.querySelectorAll('div[role="menuitem"]'))
                               .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0);
        console.log(`[Komfy ChatGPT] menuitem count: ${menuItems.length}`);
        
        const addPhotosItem = menuItems.find(el => {
            const txt = el.textContent.trim().toLowerCase();
            // "Add photos & files" | Vietnamese: "Thêm ảnh và tệp" | etc.
            return txt.includes('photo') || txt.includes('file') || 
                   txt.includes('ảnh') || txt.includes('tệp') || txt.includes('thêm') ||
                   txt.includes('imagen') || txt.includes('archivo') || txt.includes('datei') ||
                   txt.includes('写真') || txt.includes('ファイル');
        });

        if (addPhotosItem) {
            console.log(`[Komfy ChatGPT] Clicking: "${addPhotosItem.textContent.trim()}"`);
            addPhotosItem.click();
        } else {
            // Click first menuitem as fallback (usually "Add photos & files")
            if (menuItems[0]) {
                console.log(`[Komfy ChatGPT] Clicking first menuitem: "${menuItems[0].textContent.trim()}"`);
                menuItems[0].click();
            }
        }
        await sleep(500);

        // Wait up to 3s for file input to appear
        for (let i = 0; i < 30; i++) {
            fileInput = document.querySelector('input[type="file"]');
            if (fileInput) break;
            await sleep(100);
        }
        console.log(`[Komfy ChatGPT] Hidden file input found after menu: ${!!fileInput}`);
    }

    if (!fileInput) {
        console.error('[Komfy ChatGPT] Could not find file input. Upload skipped.');
        return;
    }

    // Step 3: Inject files via DataTransfer natively
    console.log(`[Komfy ChatGPT] Injecting ${files.length} file(s) into input[type=file]...`);
    const dt = new DataTransfer();
    files.forEach(f => dt.items.add(f));
    
    // Modern browsers allow setting input.files directly to a FileList
    fileInput.files = dt.files;
    
    // Dispatch events to notify React
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    
    console.log('[Komfy ChatGPT] Files injected via DataTransfer. Waiting for ChatGPT to process...');
    await sleep(3000); // Wait for thumbnail previews to appear
}

window.komfyLastTask = window.komfyLastTask || { prompt: null, imageSignature: null };

async function generateImage(prompt, aspectRatio = '1:1', imageInputs = []) {
    console.log('[Komfy ChatGPT] Starting image generation task...');

    const imageSignature = imageInputs?.length ? imageInputs.map(u => String(u).substring(0, 50)).join('|') : null;
    
    // Only force a New Chat if the IMAGE inputs have changed. 
    // If only text changes (or if it's text-only), keep the same chat to avoid cluttering the sidebar.
    const isSameImageContext = window.komfyLastTask.imageSignature === imageSignature;

    if (!isSameImageContext) {
        console.log('[Komfy ChatGPT] Image inputs changed. Attempting to start a New Chat...');
        // Try to click "New chat" button (usually the top-left sidebar link with href="/")
        const newChatBtn = document.querySelector('a[href="/"]');
        if (newChatBtn) {
            console.log('[Komfy ChatGPT] Clicking "New chat" button...');
            newChatBtn.click(); // Native click is reliable for <a> tags
            await sleep(1500); // Wait for the SPA to reset the chat context
        } else {
            console.log('[Komfy ChatGPT] "New chat" button not found. Continuing in current conversation.');
        }
    } else {
        console.log('[Komfy ChatGPT] Image inputs are identical to the last run (or no images). Continuing in the SAME conversation.');
    }

    // Save current task for next time
    window.komfyLastTask.prompt = prompt;
    window.komfyLastTask.imageSignature = imageSignature;

    try {
        // Step 0: Upload reference images first (before switching to Image mode)
        if (imageInputs && imageInputs.length > 0) {
            await uploadImages(imageInputs);
        }

        // Always try to click + and Create image to ensure we are in the correct state
        console.log('[Komfy ChatGPT] Looking for + button...');

        const attachBtn = document.querySelector('#composer-plus-btn') || 
                          document.querySelector('button[data-testid="composer-plus-btn"]');
        
        if (attachBtn) {
            console.log('[Komfy ChatGPT] Clicking Attach (+) button...');
            await sleep(300); // Wait for potential UI stabilization
            await simulateClick(attachBtn);
            await sleep(500); // Wait for menu to fully open

            // 2. Wait for the menu to open and find 'Create image'
            let createImageItem = null;
            // Keywords for Create Image in multiple languages
            const createImageKeywords = [
                'create image', 'tạo hình ảnh', 'tạo ảnh',
                'crear imagen', 'bild erstellen', '画像を作成', '画像生成', '圖片創建', '创建图片',
                'image', 'imagen', 'bild', '画像', '图片'
            ];

            for (let i = 0; i < 50; i++) {  // up to 5 seconds
                // Target the specific Radix menu radio items (from DOM analysis)
                const radioItems = Array.from(document.querySelectorAll('div[role="menuitemradio"]'))
                                        .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0);
                createImageItem = radioItems.find(el => {
                    // Get the label text from the .truncate div inside (avoids full group text)
                    const label = el.querySelector('.truncate, [class*="truncate"]');
                    const txt = (label ? label.textContent : el.textContent).trim().toLowerCase();
                    return createImageKeywords.some(k => txt === k || txt.startsWith(k));
                });
                if (createImageItem) {
                    await sleep(200);
                    break;
                }
                await sleep(100);
            }

            if (createImageItem) {
                console.log('[Komfy ChatGPT] Clicking "Create image" menu item: ', createImageItem.textContent.trim());
                createImageItem.click();
                await sleep(700); // Wait for Image mode UI to fully load
            } else {
                console.warn('[Komfy ChatGPT] "Create image" menu item not found. Proceeding with prompt directly.');
                document.body.click(); // Dismiss menu
                await sleep(200);
            }
        } else {
            console.warn('[Komfy ChatGPT] + button not found.');
        }

        // 2.5 Select aspect ratio if provided
        if (aspectRatio) {
            console.log(`[Komfy ChatGPT] Setting aspect ratio to ${aspectRatio}...`);
            let ratioBtn = null;
            // Wait up to 5 seconds for the ratio button to appear
            for (let i = 0; i < 50; i++) {
                ratioBtn = document.querySelector('button[aria-label="Choose image aspect ratio"]');
                if (!ratioBtn) {
                    // Language-agnostic fallback: button containing ratio text in its span
                    const buttons = Array.from(document.querySelectorAll('button[aria-haspopup="menu"]'))
                                        .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0);
                    ratioBtn = buttons.find(btn => {
                        const txt = btn.textContent.trim().toLowerCase();
                        return txt.includes('16:9') || txt.includes('1:1') || txt.includes('4:3') || 
                               txt.includes('3:4') || txt.includes('9:16') || 
                               txt === 'auto' || txt === 'tự động' || txt === 'automático' || txt === 'automatisch';
                    });
                }
                if (ratioBtn) {
                    console.log(`[Komfy ChatGPT] Ratio button found: "${ratioBtn.textContent.trim()}" | aria-label="${ratioBtn.getAttribute('aria-label')}"`);
                    await sleep(300);
                    break;
                }
                if (i % 10 === 0) console.log(`[Komfy ChatGPT] Waiting for ratio button... (${i*100}ms)`);
                await sleep(100);
            }
            
            if (ratioBtn) {
                // Use simulateClick to ensure the dropdown opens (native click may be blocked)
                console.log(`[Komfy ChatGPT] Clicking ratio button...`);
                await simulateClick(ratioBtn);
                await sleep(800); // Give plenty of time for dropdown to open
                
                // Log all visible menuitemradio elements to debug
                const allRadioItems = Array.from(document.querySelectorAll('div[role="menuitemradio"]'))
                                           .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0);
                console.log(`[Komfy ChatGPT] Visible menuitemradio count: ${allRadioItems.length}`);
                allRadioItems.forEach((el, idx) => {
                    console.log(`  [${idx}] aria-label="${el.getAttribute('aria-label')}" text="${el.textContent.trim().substring(0, 30)}"`);
                });

                // Find the matching ratio item by aria-label (language-agnostic)
                let targetRatioItem = null;
                if (aspectRatio.toLowerCase() === 'auto') {
                    // Auto item has no aria-label
                    targetRatioItem = allRadioItems.find(el => !el.getAttribute('aria-label'));
                } else {
                    targetRatioItem = allRadioItems.find(el => {
                        const lbl = (el.getAttribute('aria-label') || '').toLowerCase();
                        return lbl.includes(aspectRatio.toLowerCase());
                    });
                }

                if (targetRatioItem) {
                    const lbl = targetRatioItem.getAttribute('aria-label') || targetRatioItem.textContent.trim();
                    console.log(`[Komfy ChatGPT] Selecting aspect ratio: ${lbl}`);
                    targetRatioItem.click();
                    await sleep(500);
                } else {
                    console.warn(`[Komfy ChatGPT] Aspect ratio ${aspectRatio} not found in menu. Dismissing.`);
                    document.body.click();
                    await sleep(200);
                }
            } else {
                console.warn('[Komfy ChatGPT] Aspect ratio button not found after 5s. Proceeding without setting it.');
            }
        }

        const textarea = document.querySelector('#prompt-textarea') || document.querySelector('textarea');
        if (!textarea) throw new Error('Prompt textarea not found');

        // 3. Enter the prompt
        // If we successfully clicked "Create image", the prompt might just be the user's prompt.
        // If not, we might need to prepend "Create an image of: " to force image generation.
        console.log('[Komfy ChatGPT] Entering prompt...');
        await simulateType(textarea, prompt);
        await sleep(500);

        // Count existing generated images before sending
        const getGeneratedImages = () => Array.from(document.querySelectorAll('img')).filter(img => {
            // 1. Ignore images in user messages (this is where uploaded reference images go)
            if (img.closest('[data-message-author-role="user"]')) return false;
            
            // 2. Ignore images in the composer textarea area
            if (img.closest('#prompt-textarea') || img.closest('form')) return false;

            // 3. Ignore avatars and UI icons
            if (img.naturalWidth > 0 && img.naturalWidth < 150) return false;
            if (img.width > 0 && img.width < 150) return false;
            if (img.className && typeof img.className === 'string' && img.className.includes('avatar')) return false;
            
            // 4. Ignore base64 placeholders
            if (img.src && img.src.startsWith('data:image')) return false;

            // If it passes all exclusions, it is an image generated by the assistant!
            return true;
        });
        const initialImageSrcs = new Set(getGeneratedImages().map(img => img.src).filter(Boolean));

        // 4. Wait for the Send button to become enabled (images might still be processing/uploading)
        console.log('[Komfy ChatGPT] Waiting for Send button to be ready...');
        let sendBtn = null;
        for (let i = 0; i < 150; i++) { // Wait up to 30 seconds (150 * 200ms)
            sendBtn = document.querySelector('button[data-testid="send-button"]') || 
                      document.querySelector('button[aria-label="Send prompt"]') ||
                      document.querySelector('button[aria-label="Send message"]');
            
            // Check if button exists and is NOT disabled
            if (sendBtn && !sendBtn.disabled && !sendBtn.hasAttribute('disabled')) {
                break;
            }
            await sleep(200);
        }
                        
        if (sendBtn && !sendBtn.disabled && !sendBtn.hasAttribute('disabled')) {
            console.log('[Komfy ChatGPT] Clicking Send button...');
            sendBtn.click();
        } else {
            console.warn('[Komfy ChatGPT] Send button not ready after 30s! Simulating Enter key as fallback...');
            textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
            textarea.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
            textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        }
        
        await sleep(2000); // Wait for generation to start

        // 5. Wait for generation to finish and find the generated image
        console.log('[Komfy ChatGPT] Waiting for image generation...');
        
        return await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                observer.disconnect();
                reject(new Error('Image generation timed out after 180s'));
            }, 180000);

            let lastFoundImage = null;

            const checkFinished = () => {
                const images = getGeneratedImages();
                const newImages = images.filter(img => img.src && !img.src.includes('data:image') && !initialImageSrcs.has(img.src));
                if (newImages.length > 0) {
                    lastFoundImage = newImages[newImages.length - 1].src;
                }

                // ChatGPT often generates the image first, then types a text description.
                // We do NOT need to wait for the typing to finish (stop button to disappear).
                // As soon as the image URL is present, we can return it.
                if (lastFoundImage) {
                    clearTimeout(timeout);
                    observer.disconnect();
                    console.log('[Komfy ChatGPT] Image generation completed:', lastFoundImage);
                    resolve({ imageUrl: lastFoundImage });
                }
            };

            const observer = new MutationObserver(checkFinished);
            observer.observe(document.body, { childList: true, subtree: true, attributes: true });
        });


    } catch (err) {
        console.error('[Komfy ChatGPT] Error:', err);
        throw err;
    }
}
