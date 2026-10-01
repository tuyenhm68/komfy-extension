/**
 * jev-snapshot.js — High-performance DOM Snapshotting for JEV Agent
 *
 * Scans the active page for interactive DOM elements, assigns stable node IDs,
 * extracts computed accessibility labels, bounding rectangles, and returns
 * structured action candidates for TypeSafe JEV SystemOne decision engine.
 */

const JEV_SNAPSHOT_SCRIPT = `
(function() {
    if (!document.body) return null;

    var cache = window.__jevFast = window.__jevFast || { ids: new WeakMap(), nodes: new Map(), next: 1 };
    function identity(e) {
        if (!cache.ids.has(e)) cache.ids.set(e, cache.next++);
        var id = cache.ids.get(e);
        cache.nodes.set(id, e);
        return id;
    }

    for (var entry of cache.nodes.entries()) {
        if (!entry[1].isConnected) cache.nodes.delete(entry[0]);
    }

    function safe(e) {
        return !['password', 'file', 'hidden'].includes(e.type);
    }

    function visible(e) {
        if (e.closest('[aria-hidden="true"],[inert]')) return false;
        if (typeof e.checkVisibility === 'function') {
            return e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        }
        var style = window.getComputedStyle(e);
        return style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity || '1') > 0;
    }

    function name(e, seen) {
        seen = seen || new Set();
        if (!e || seen.has(e)) return '';
        seen.add(e);

        var refIds = (e.getAttribute('aria-labelledby') || '').split(/\\s+/);
        var referenced = refIds.map(function(id) {
            return id ? name(document.getElementById(id), seen) : '';
        }).filter(Boolean).join(' ');

        if (referenced) return referenced;
        var ariaLabel = e.getAttribute('aria-label');
        if (ariaLabel) return ariaLabel;

        if (e.labels && e.labels.length > 0) {
            var labelText = Array.from(e.labels).map(function(l) { return name(l, seen); }).filter(Boolean).join(' ');
            if (labelText) return labelText;
        }

        if (['button', 'submit', 'reset'].includes(e.type) && e.value) return e.value;
        if (e.getAttribute('alt')) return e.getAttribute('alt');

        if (e.tagName !== 'INPUT') {
            var childTexts = [];
            for (var i = 0; i < e.childNodes.length; i++) {
                var n = e.childNodes[i];
                if (n.nodeType === 3) childTexts.push(n.textContent);
                else if (n.nodeType === 1) {
                    if (n.getAttribute('data-slate-placeholder') === 'true') {
                        childTexts.push(n.textContent);
                    } else if (n.getAttribute('aria-hidden') !== 'true') {
                        childTexts.push(name(n, seen));
                    }
                }
            }
            var text = childTexts.join(' ').replace(/\\s+/g, ' ').trim();
            if (text) return text;
        }

        return e.getAttribute('title') || e.getAttribute('placeholder') || e.getAttribute('data-placeholder') || '';
    }

    var roles = ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem',
                 'menuitemradio', 'option', 'gridcell', 'combobox', 'textbox', 'searchbox', 'spinbutton'];
    var selector = 'a[href],button,input,textarea,select,summary,[contenteditable="true"],' +
                   roles.map(function(r) { return '[role="' + r + '"]'; }).join(',');

    function getRole(e) {
        var explicit = e.getAttribute('role');
        if (explicit && roles.includes(explicit)) return explicit;
        if (e.tagName === 'BUTTON' || e.tagName === 'SUMMARY') return 'button';
        if (e.tagName === 'A') return 'link';
        if (e.tagName === 'SELECT') return 'combobox';
        if (e.tagName === 'TEXTAREA' || e.isContentEditable) return 'textbox';
        if (e.tagName === 'INPUT') {
            if (['checkbox', 'radio'].includes(e.type)) return e.type;
            if (['button', 'submit', 'reset', 'image'].includes(e.type)) return 'button';
            if (e.type === 'search') return 'searchbox';
            if (e.type === 'number') return 'spinbutton';
            if (['text', 'email', 'url', 'tel'].includes(e.type)) return 'textbox';
        }
        return null;
    }

    var actions = [];
    var allElements = document.querySelectorAll(selector);
    var vw = window.innerWidth;
    var vh = window.innerHeight;

    for (var i = 0; i < allElements.length; i++) {
        var el = allElements[i];
        if (!safe(el) || !visible(el) || el.matches(':disabled') || el.closest('[aria-disabled="true"]')) continue;

        var r = el.getBoundingClientRect();
        var cx = r.left + r.width / 2;
        var cy = r.top + r.height / 2;
        var rname = getRole(el);

        if (!rname || r.width <= 0 || r.height <= 0 || cx < 0 || cy < 0 || cx >= vw || cy >= vh) continue;
        if (rname === 'gridcell' && el.querySelector('button,[role="button"]')) continue;

        var labelText = name(el) || rname;
        if (rname === 'textbox' && (!labelText || labelText === 'textbox')) {
            var ph = el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || (el.querySelector ? el.querySelector('[data-slate-placeholder]')?.textContent : '') || '';
            labelText = ph ? (ph + ' (prompt input)') : 'prompt input textbox';
        }
        var node = identity(el);
        var base = {
            node: node,
            role: rname,
            label: labelText.substring(0, 100),
            rect: {
                x: Math.round(r.left),
                y: Math.round(r.top),
                w: Math.round(r.width),
                h: Math.round(r.height)
            }
        };

        if (['checkbox', 'radio'].includes(el.type)) {
            base.checked = String(el.checked);
        }

        if (el.tagName === 'SELECT') {
            for (var j = 0; j < el.options.length; j++) {
                var o = el.options[j];
                if (!o.disabled && !o.closest('optgroup[disabled]')) {
                    actions.push(Object.assign({}, base, {
                        kind: 'select',
                        value: o.value,
                        label: (o.text || o.value || '').trim()
                    }));
                }
            }
        } else if (rname === 'textbox' || rname === 'searchbox' || el.tagName === 'TEXTAREA' || el.isContentEditable) {
            var val = el.value !== undefined ? el.value : (el.textContent || '');
            actions.push(Object.assign({}, base, {
                kind: 'fill',
                value: val.substring(0, 200)
            }));
            actions.push(Object.assign({}, base, { kind: 'click' }));
        } else {
            actions.push(Object.assign({}, base, { kind: 'click' }));
        }
    }

    return {
        url: window.location.href,
        title: document.title,
        text: (document.body.innerText || '').substring(0, 2000),
        actions: actions
    };
})()
`;

// Export for Service Worker
if (typeof self !== 'undefined') {
    self.JEV_SNAPSHOT_SCRIPT = JEV_SNAPSHOT_SCRIPT;
}
