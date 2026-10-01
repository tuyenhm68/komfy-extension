/**
 * jev-client.js — Extension Client for JEV Self-Healing Automation
 *
 * Bridges the Extension's CDP execution with FlowBroker's JEV SystemOne Engine.
 * Allows video-gen and other automation modules to dynamically locate elements
 * when hardcoded selectors fail due to Google Flows UI changes.
 */

const JEV_BROKER_BASE = 'http://127.0.0.1:3120';

/**
 * Check if Jev engine is configured and ready on FlowBroker
 */
async function checkJevEngineStatus() {
    try {
        const resp = await fetch(`${JEV_BROKER_BASE}/api/internal/jev/status`);
        if (!resp.ok) return { available: false };
        return await resp.json();
    } catch (_) {
        return { available: false };
    }
}

/**
 * Send DOM snapshot to FlowBroker to decide next action
 */
async function queryJevDecision(goal, actions, pageInfo = {}, history = []) {
    try {
        const resp = await fetch(`${JEV_BROKER_BASE}/api/internal/jev/decide`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                goal,
                actions,
                page: pageInfo,
                history
            })
        });

        if (!resp.ok) {
            const err = await resp.json().catch(() => ({}));
            throw new Error(err.error || `HTTP ${resp.status}`);
        }

        return await resp.json();
    } catch (e) {
        console.warn(`[JevClient] Decision request failed: ${e.message}`);
        return { ok: false, error: e.message };
    }
}

/**
 * High-level helper: Capture page snapshot via CDP and use JEV to find the target element.
 *
 * @param {Function} send - CDP sendCommand function
 * @param {String} goal - Plain-English goal (e.g. "Find and click the submit button to generate video")
 * @param {Object} options - Optional filters (role, actionKind)
 * @returns {Promise<Object>} { found: true, x, y, label, role, operation, rect } or { found: false }
 */
async function findElementViaJev(send, goal, options = {}) {
    try {
        console.log(`[JevClient] 🔍 Self-healing lookup: "${goal}"...`);
        const snapResult = await send('Runtime.evaluate', {
            expression: self.JEV_SNAPSHOT_SCRIPT || JEV_SNAPSHOT_SCRIPT,
            returnByValue: true,
            awaitPromise: false
        });

        const snapData = snapResult?.result?.value;
        if (!snapData || !Array.isArray(snapData.actions) || snapData.actions.length === 0) {
            console.warn('[JevClient] ⚠️ Snapshot returned 0 actions:', snapResult);
            return {
                found: false,
                reason: 'empty-snapshot',
                rawSnapResult: snapResult,
                scriptLength: (self.JEV_SNAPSHOT_SCRIPT || JEV_SNAPSHOT_SCRIPT || '').length
            };
        }

        console.log(`[JevClient] Captured ${snapData.actions.length} interactive elements. Consulting JEV...`);

        const decision = await queryJevDecision(goal, snapData.actions, {
            url: snapData.url,
            title: snapData.title,
            text: snapData.text
        });

        if (!decision || !decision.ok || !decision.target) {
            console.warn(`[JevClient] ⚠️ JEV could not determine target: ${decision?.error || decision?.operation || 'no target'}`);
            return {
                found: false,
                reason: decision?.error || `operation-${decision?.operation || 'none'}-no-target`,
                decision,
                capturedCount: snapData.actions.length,
                sampleLabels: snapData.actions.slice(0, 8).map(a => `[${a.role}] ${a.label}`)
            };
        }

        const target = decision.target;
        const rect = target.rect;
        if (!rect || rect.w <= 0 || rect.h <= 0) {
            console.warn(`[JevClient] ⚠️ JEV target has invalid rect:`, target);
            return { found: false, reason: 'invalid-rect' };
        }

        const cx = Math.round(rect.x + rect.w / 2);
        const cy = Math.round(rect.y + rect.h / 2);

        console.log(`[JevClient] 🎯 [SUCCESS] JEV located "${target.label || target.role}" at (${cx}, ${cy}) | confidence: ${decision.confidence} | latency: ${decision.latencyMs}ms`);

        return {
            found: true,
            method: 'jev-self-healing',
            x: cx,
            y: cy,
            rect: rect,
            label: target.label,
            role: target.role,
            node: target.node,
            operation: decision.operation,
            confidence: decision.confidence,
            latencyMs: decision.latencyMs
        };
    } catch (e) {
        console.error(`[JevClient] Error during JEV element lookup:`, e.message);
        return { found: false, error: e.message };
    }
}
