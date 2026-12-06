(() => {
    // iOS Safari has no externally_connectable transport. The site already
    // supports a window-message transport (named "firefox" in its protocol).
    if (LL.safari) {
        let port;
        let tabUUID;
        const forward = (message) => {
            if (message?.target === 'app' && tabUUID) {
                window.postMessage({ ...message, tabUUID }, location.origin);
            }
        };
        const connect = () => {
            if (!port) {
                port = webext.runtime.connect({ name: 'locoloader' });
                port.onMessage.addListener(forward);
                port.onDisconnect.addListener(() => { port = null; });
            }
            return port;
        };
        webext.runtime.onMessage.addListener(forward);
        window.addEventListener('message', async (event) => {
            if (event.source !== window || event.origin !== location.origin ||
                !LL.trustedOrigins.has(event.origin)) return;
            const message = event.data;
            if (!message || message.target !== 'ext' || typeof message.tabUUID !== 'string' ||
                message.tabUUID.length > 200) return;
            tabUUID = message.tabUUID;
            try {
                if (message.type === 'ext-fetch' || message.type === 'ext-tab') {
                    forward(await webext.runtime.sendMessage(message));
                } else if (['START_DOWNLOAD', 'START_BATCH_DOWNLOAD', 'STOP_BATCH_DOWNLOAD', 'STOP_FETCHER', 'PREVIEW'].includes(message.event)) {
                    connect().postMessage(message);
                }
            } catch (error) {
                if (message.type?.startsWith('ext-')) forward(LL.errorResponse(message, error));
                else forward({ target: 'app', event: 'DOWNLOAD_PROGRESS', finished: true, remainingLinks: message.links?.length || 0 });
            }
        });
        window.addEventListener('pagehide', () => { port?.disconnect(); port = null; });
    }

    const announce = () => {
        if (document.getElementById('extension')) return;
        const el = document.createElement('div');
        el.id = 'extension';
        el.hidden = true;
        el.dataset.extensionVersion = webext.runtime.getManifest().version.replaceAll('.', '');
        el.dataset.extensionId = webext.runtime.id;
        el.dataset.extensionType = LL.safari ? 'firefox' : 'chrome';
        el.dataset.extensionBrowser = LL.safari ? 'safari' : 'chrome';
        document.body.appendChild(el);
    };
    if (document.body) announce();
    else document.addEventListener('DOMContentLoaded', announce, { once: true });
})();
