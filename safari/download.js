(() => {
    const jobId = new URLSearchParams(location.search).get('job');
    const el = id => document.getElementById(id);
    let job;
    let index;
    let rawURL;
    const request = async (event, extra = {}) => {
        const response = await webext.runtime.sendMessage({ target: 'ext', event, jobId, ...extra });
        if (!response || response.error) throw new Error(response?.error || 'The extension did not respond. Please reload this tab.');
        return response;
    };
    function releaseBlob() {
        if (rawURL) URL.revokeObjectURL(rawURL);
        rawURL = null;
    }
    function render() {
        releaseBlob();
        const count = job.items.filter(item => item.saved).length;
        el('status').textContent = `${count} of ${job.items.length} files confirmed saved${job.finished ? '. Queue ended.' : '.'}`;
        index = job.items.findIndex(item => !item.saved);
        el('current').hidden = job.finished || index < 0;
        el('stop').hidden = job.finished;
        if (job.finished || index < 0) return;
        const item = job.items[index];
        const name = `${item.link.file_name}.${item.link.file_ext}`;
        el('filename').textContent = name;
        el('folder').textContent = job.folder ? `Suggested folder: ${job.folder}` : '';
        el('confirm').disabled = !item.opened;
        el('open').hidden = item.link.download === 'raw';
        el('raw-save').hidden = item.link.download !== 'raw';
        if (item.link.download === 'raw') {
            const bytes = Uint8Array.from(atob(item.link.link_raw), char => char.charCodeAt(0));
            rawURL = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
            el('raw-save').href = rawURL;
            el('raw-save').download = name.replace(/[\\/\u0000-\u001f]/g, '-');
            el('raw-save').textContent = 'Save file';
        }
    }
    const showError = error => {
        el('error').textContent = error.message;
        el('error').hidden = false;
    };
    async function act(event) {
        el('error').hidden = true;
        for (const id of ['open', 'confirm', 'stop']) el(id).disabled = true;
        try {
            job = await request(event, { index });
            // Keep the Blob URL alive through the anchor's default action.
            if (event !== 'SAFARI_DOWNLOAD_RAW_OPENED') render();
        }
        catch (error) { showError(error); }
        finally {
            el('open').disabled = false;
            el('stop').disabled = false;
            el('confirm').disabled = !job?.items[index]?.opened;
        }
    }
    el('open').addEventListener('click', () => act('SAFARI_DOWNLOAD_OPEN'));
    el('confirm').addEventListener('click', () => act('SAFARI_DOWNLOAD_CONFIRM'));
    el('stop').addEventListener('click', () => act('SAFARI_DOWNLOAD_STOP'));
    el('raw-save').addEventListener('click', () => {
        // The anchor's default action happens in the original user gesture.
        act('SAFARI_DOWNLOAD_RAW_OPENED');
    });
    window.addEventListener('pagehide', releaseBlob);
    window.addEventListener('pageshow', () => { if (job) render(); });
    document.addEventListener('visibilitychange', async () => {
        if (!document.hidden && job) {
            try { job = await request('SAFARI_DOWNLOAD_GET'); render(); } catch (error) { showError(error); }
        }
    });
    request('SAFARI_DOWNLOAD_GET').then(result => { job = result; render(); }).catch(showError);
})();
