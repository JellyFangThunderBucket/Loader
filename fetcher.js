(async () => {
    // An IIFE allows repeated injections without redeclaring page globals.
    const early = location.hash.startsWith('#fetcher-arg=');
    let message;
    let response;
    const errors = [];
    const scraped = [];
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    const select = selector => {
        if (typeof selector !== 'string') throw new Error('Element selector must be a string.');
        const node = document.querySelector(selector);
        if (!node) throw new Error(`Element not found: ${selector}`);
        return node;
    };
    const actions = {
        element: selector => { scraped.push(select(selector).outerHTML); },
        elements: selector => {
            if (typeof selector !== 'string') throw new Error('Element selector must be a string.');
            const nodes = document.querySelectorAll(selector);
            if (!nodes.length) throw new Error(`Elements not found: ${selector}`);
            scraped.push(...Array.from(nodes, node => node.outerHTML));
        },
        click: selector => select(selector).click(),
        fill: input => {
            if (!Array.isArray(input) || typeof input[0] !== 'string' ||
                !['string', 'number'].includes(typeof input[1])) throw new Error('Fill requires a selector and a string or number.');
            const node = select(input[0]);
            if (!['INPUT', 'TEXTAREA'].includes(node.tagName)) throw new Error('Fill element must be an input or textarea.');
            const prototype = node.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
            Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, input[1]);
            node.dispatchEvent(new Event('input', { bubbles: true }));
            node.dispatchEvent(new Event('change', { bubbles: true }));
        },
        scrollX: offset => {
            if (!Number.isFinite(offset)) throw new Error('ScrollX requires a finite number.');
            window.scrollTo(offset, window.scrollY);
        },
        scrollY: offset => {
            if (!Number.isFinite(offset)) throw new Error('ScrollY requires a finite number.');
            window.scrollTo(window.scrollX, offset);
        },
        scrollTo: selector => select(selector).scrollIntoView({ block: 'center', inline: 'center' }),
        wait: ms => {
            if (!Number.isFinite(ms)) throw new Error('Wait requires a finite number.');
            return delay(Math.max(0, Math.min(ms, 20000)));
        },
        waitFor: input => {
            const [selector, duration = 30000] = Array.isArray(input) ? input : [input];
            if (typeof selector !== 'string' || !Number.isFinite(duration)) throw new Error('WaitFor requires a selector and an optional timeout.');
            if (document.querySelector(selector)) return;
            return new Promise(resolve => {
                const finish = () => { observer.disconnect(); clearTimeout(timer); resolve(); };
                const observer = new MutationObserver(() => { if (document.querySelector(selector)) finish(); });
                const timer = setTimeout(finish, Math.max(0, Math.min(duration, 30000)));
                observer.observe(document, { childList: true, subtree: true });
            });
        },
        eval: async code => {
            if (typeof code !== 'string') throw new Error('Code to evaluate must be a string.');
            const AsyncFunction = (async () => {}).constructor;
            // Pass the extraction payload as a parameter, never splice it into code.
            return new AsyncFunction('lejp', code + '\nreturn await SB_go(lejp);')(message.lejp || '');
        },
    };
    const request = async (url, options = {}) => {
        const parsed = new URL(url, location.href);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS requests are supported.');
        return fetch(parsed.href, { ...options, signal: AbortSignal.timeout(30000) });
    };
    try {
        if (early) {
            message = JSON.parse(decodeURIComponent(atob(location.hash.slice('#fetcher-arg='.length))));
            history.replaceState(null, '', location.href.split('#')[0]);
        } else {
            message = document.LLmessage;
            delete document.LLmessage;
        }
        if (!message || typeof message.url !== 'string') throw new Error('Missing extraction configuration.');
        response = {
            event: 'PRE_EXTRACTION', target: 'app', url: message.url, headers: {},
            html: '', dom: '', actions: { err: errors, result: [] }, xhr: [], windowURL: message.windowURL,
        };
        // Header overrides belong to extension DNR rules. Page fetch cannot set
        // forbidden Cookie/Referer headers, and the old header shape was invalid.
        try {
            const result = await request(message.url);
            if ([403, 503].includes(result.status) && !message.doNotReFetch) {
                response.reFetch = true;
            } else {
                response.html = await result.text();
                response.headers = Object.fromEntries(result.headers.entries());
            }
        } catch (error) { errors.push(`Page fetch failed: ${error.message}`); }
        if (!response.reFetch) {
            for (const [name, input] of Object.entries(message.actions || {})) {
                if (!Object.hasOwn(actions, name)) continue;
                try {
                    const result = await actions[name](input);
                    if (result !== undefined) response.actions.result.push(result);
                } catch (error) { errors.push(`${name}: ${error.message}`); }
            }
            if (scraped.length) response.dom = scraped;
            else response.dom = (document.doctype ? new XMLSerializer().serializeToString(document.doctype) : '') +
                (document.documentElement?.outerHTML || '');
            for (const xhr of Array.isArray(message.xhr) ? message.xhr : []) {
                try {
                    const result = await request(xhr.url, xhr.fetchOptions);
                    response.xhr.push({ url: xhr.url, html: await result.text() });
                } catch (error) { errors.push(`XHR failed: ${error.message}`); }
            }
        }
    } catch (error) {
        response = response || { event: 'PRE_EXTRACTION', target: 'app', url: message?.url || '',
            headers: {}, html: '', dom: '', xhr: [], actions: { err: errors, result: [] } };
        errors.push(error.message);
    }
    if (early) document.dispatchEvent(new CustomEvent('ll-fetcher-done', { detail: response }));
    return response;
})();
