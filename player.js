(async () => {
    const video = document.getElementById('video');
    const status = document.getElementById('status');
    const play = document.getElementById('play');
    const retry = document.getElementById('retry');
    const params = new URLSearchParams(location.search);
    const previewId = params.get('previewId');
    const linkType = params.get('data');
    let blobURL;
    let hls;
    let source;
    let useHls = false;
    let isHls = false;
    let networkRetries = 0;
    let mediaRetries = 0;
    let loadTimer;
    const showError = message => {
        clearTimeout(loadTimer);
        status.textContent = message;
        retry.hidden = false;
        play.hidden = true;
    };
    async function startPlayback() {
        try {
            await video.play();
            status.textContent = '';
            play.hidden = true;
        } catch (error) {
            if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
                status.textContent = 'Tap Play to start the preview.';
                play.hidden = false;
            } else showError('Safari could not play this media. The link may have expired or the format may be unsupported.');
        }
    }
    play.addEventListener('click', startPlayback);
    retry.addEventListener('click', () => location.reload());
    video.addEventListener('loadedmetadata', () => { clearTimeout(loadTimer); startPlayback(); });
    video.addEventListener('playing', () => { clearTimeout(loadTimer); status.textContent = ''; play.hidden = true; retry.hidden = true; });
    video.addEventListener('error', () => {
        // Safari's native HLS can reject blob manifests; newer iOS versions can
        // fall back to hls.js using Managed Media Source for those streams.
        if (isHls && !useHls && source && globalThis.Hls?.isSupported()) {
            startHls();
        } else showError('This preview could not be loaded. Check website permissions, your connection, or extract a fresh link.');
    });
    function startHls() {
        useHls = true;
        video.removeAttribute('src');
        video.load();
        video.disableRemotePlayback = true; // Required for iOS Managed Media Source.
        hls = new Hls({ enableWorker: true, workerPath: 'libs/hls.worker.js' });
        hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries++ < 2) hls.startLoad();
            else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries++ < 1) hls.recoverMediaError();
            else {
                hls.destroy();
                showError('The stream could not be played. It may have expired, require website access, or use an unsupported format.');
            }
        });
        hls.on(Hls.Events.MANIFEST_PARSED, startPlayback);
        hls.loadSource(source);
        hls.attachMedia(video);
    }
    function cleanup() {
        clearTimeout(loadTimer);
        hls?.destroy();
        hls = null;
        video.pause();
        video.removeAttribute('src');
        video.load();
        if (blobURL) URL.revokeObjectURL(blobURL);
        blobURL = null;
    }
    window.addEventListener('pagehide', cleanup);
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
    try {
        if (!previewId) throw new Error('Missing preview session. Open the preview again from Locoloader.');
        if (!['raw', 'url'].includes(linkType)) throw new Error('Invalid preview type. Open the preview again from Locoloader.');
        const result = await webext.storage.session.get(previewId);
        const value = result?.[previewId];
        if (typeof value !== 'string' || !value) throw new Error('This preview session has expired. Open it again from Locoloader.');
        // Do not delete the source on first read: reload/retry must keep working.
        isHls = linkType === 'raw';
        if (isHls) {
            const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
            const manifest = new TextDecoder().decode(bytes);
            if (!manifest.trimStart().startsWith('#EXTM3U')) throw new Error('This preview does not contain a valid HLS playlist.');
            blobURL = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.apple.mpegurl' }));
            source = blobURL;
        } else {
            source = LL.httpURL(value).href;
            isHls = /\.m3u8?(?:[?#]|$)|\/hls\//i.test(source);
        }
        loadTimer = setTimeout(() => showError('The preview is taking too long to load. Check website access or try again.'), 45000);
        const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
        // Native HLS first on Apple devices: AirPlay, fullscreen and inline
        // playback keep working without relying on Media Source Extensions.
        if (!isHls || nativeHls) video.src = source;
        else if (globalThis.Hls?.isSupported()) startHls();
        else throw new Error('HLS playback is not supported by this browser.');
    } catch (error) {
        showError(error.message || 'The preview could not be opened.');
    }
})();
