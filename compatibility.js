'use strict';

// Safari exposes browser.*; Chromium exposes chrome.*. Identify the build from
// its manifest: content scripts cannot inspect privileged APIs like downloads,
// and iPad desktop-mode user agents do not reliably identify Safari.
var webext = globalThis.browser ?? globalThis.chrome;
var LL = {
    safari: Boolean(webext.runtime.getManifest().browser_specific_settings?.safari),
    trustedOrigins: new Set(['https://www.locoloader.com', 'https://www.locoloader.test']),
    trustedSender(sender) {
        try {
            return this.trustedOrigins.has(new URL(sender.url || sender.tab?.url || sender.origin).origin) &&
                (sender.frameId === undefined || sender.frameId === 0);
        } catch {
            return false;
        }
    },
    httpURL(value) {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS links are supported.');
        if (url.username || url.password) throw new Error('Links containing credentials are not supported.');
        return url;
    },
    errorResponse(message, error) {
        return {
            event: 'PRE_EXTRACTION', target: 'app', url: message.url || '',
            headers: {}, html: '', dom: '', xhr: [],
            actions: { err: [error.message || String(error)], result: [] },
            windowURL: message.windowURL,
        };
    },
};
