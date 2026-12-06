(() => {
    const relay = event => {
        if (!event.detail || event.detail.event !== 'PRE_EXTRACTION') return;
        document.removeEventListener('ll-fetcher-done', relay);
        (globalThis.browser ?? globalThis.chrome).runtime.sendMessage({
            target: 'ext', event: 'FETCHER_RESULT', data: event.detail,
        }).catch(() => {});
    };
    document.addEventListener('ll-fetcher-done', relay);
})();
