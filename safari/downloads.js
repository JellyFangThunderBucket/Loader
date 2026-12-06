'use strict';

// Safari has no downloads API. Keep the queue in session storage, open remote
// files in Safari itself (no video-sized Blob in RAM), and require confirmation
// from the user before reporting a saved file to the website.
var SafariDownloads = (() => {
    let operations = Promise.resolve();
    const serial = job => {
        const result = operations.then(job);
        operations = result.catch(() => {});
        return result;
    };
    const key = 'safari-download-job';
    const get = async () => (await webext.storage.session.get(key))[key];
    const put = job => webext.storage.session.set({ [key]: job });
    async function notify(job, index, saved = false) {
        await webext.tabs.sendMessage(job.sourceTabId, {
            target: 'app', event: 'DOWNLOAD_PROGRESS', tabUUID: job.tabUUID,
            remainingLinks: job.items.filter(item => !item.saved).length,
            finished: job.finished, finalUrlIndex: index ?? '', isDownloaded: saved,
        }).catch(() => {});
    }
    async function fromApp(message, port) {
        return serial(async () => {
            let job = await get();
            if (message.event === 'STOP_BATCH_DOWNLOAD') {
                if (job?.sourceTabId === port.sender.tab.id) {
                    job.finished = true;
                    await put(job);
                    await notify(job);
                }
                return;
            }
            if (job && !job.finished) {
                const existing = await webext.tabs.get(job.tabId).catch(() => null);
                if (existing) {
                    port.postMessage({ target: 'app', event: 'ERROR_ALREADY_DOWNLOADING' });
                    await webext.tabs.update(job.tabId, { active: true });
                    return;
                }
            }
            const items = (message.links || []).slice().reverse().filter(data => data.url !== 'exceeded').map(data => {
                const link = data.link;
                if (!link || !['raw', 'url'].includes(link.download)) throw new Error('Invalid download link.');
                if (link.download === 'url') LL.httpURL(link.link_url);
                return { ...data, saved: false, opened: false };
            });
            if (!items.length) throw new Error('There are no files to save.');
            job = {
                id: crypto.randomUUID(), sourceTabId: port.sender.tab.id, tabUUID: message.tabUUID,
                items, extActions: message.extActions, folder: message.folder || '', finished: false,
            };
            await put(job);
            try {
                const tab = await webext.tabs.create({ url: webext.runtime.getURL(`safari/download.html?job=${job.id}`), active: true });
                job.tabId = tab.id;
                await put(job);
                await notify(job);
            } catch (error) {
                await webext.storage.session.remove(key);
                throw error;
            }
        });
    }
    async function handle(message, sender) {
        return serial(async () => {
            const job = await get();
            if (!job || job.id !== message.jobId || job.tabId !== sender.tab?.id ||
                !sender.url?.startsWith(webext.runtime.getURL('safari/download.html'))) throw new Error('This download session has expired.');
            if (message.event === 'SAFARI_DOWNLOAD_GET') return job;
            if (job.finished) throw new Error('This download queue has ended.');
            const item = job.items[message.index];
            if (message.event === 'SAFARI_DOWNLOAD_OPEN') {
                if (!item || item.link.download !== 'url') throw new Error('Invalid file.');
                const url = LL.httpURL(item.link.link_url).href;
                const tab = await webext.tabs.create({ active: false });
                const rules = [];
                try {
                    const headers = job.extActions?.headers;
                    for (const header of (headers?.download?.length ? headers.download : headers?.both) || []) {
                        const copy = structuredClone(header);
                        decodeCookies(copy);
                        const info = await setHeaders(copy.action, { ...copy.condition, tabIds: [tab.id] }, url);
                        if (info) rules.push(info);
                    }
                    const name = normalizeFilename(item.link.file_name, item.link.file_ext);
                    const info = await setHeaders({ type: 'modifyHeaders', responseHeaders: [{
                        header: 'content-disposition', operation: 'set',
                        value: `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(name)}`,
                    }] }, { resourceTypes: ['main_frame'], tabIds: [tab.id] }, url);
                    if (info) rules.push(info);
                    await webext.tabs.update(tab.id, { url, active: true });
                } catch (error) {
                    await Promise.all(rules.map(rule => removeHeaders(rule.UUID)));
                    await webext.tabs.remove(tab.id).catch(() => {});
                    throw error;
                }
                item.ruleIds = rules.map(rule => rule.UUID);
                item.opened = true;
            } else if (message.event === 'SAFARI_DOWNLOAD_RAW_OPENED') {
                if (!item || item.link.download !== 'raw') throw new Error('Invalid file.');
                item.opened = true;
            } else if (message.event === 'SAFARI_DOWNLOAD_CONFIRM') {
                if (!item?.opened || item.saved) throw new Error('Open and save the file first.');
                await Promise.all((item.ruleIds || []).map(id => removeHeaders(id)));
                item.ruleIds = [];
                item.saved = true;
                job.finished = job.items.every(item => item.saved);
                await put(job);
                await notify(job, item.index, true);
                return job;
            } else if (message.event === 'SAFARI_DOWNLOAD_STOP') {
                job.finished = true;
                await put(job);
                await notify(job);
                return job;
            } else throw new Error('Unknown download action.');
            await put(job);
            return job;
        });
    }
    webext.tabs.onRemoved.addListener(tabId => {
        if (!LL.safari) return;
        serial(async () => {
            const job = await get();
            if (job?.tabId === tabId) {
                job.finished = true;
                await notify(job);
                await webext.storage.session.remove(key);
            }
        }).catch(console.warn);
    });
    return { fromApp, handle };
})();
