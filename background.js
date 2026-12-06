'use strict';

if (typeof importScripts === 'function') {
    importScripts('compatibility.js', 'headers.js', 'safari/downloads.js');
}

// Utils
// ---------------------------------------------
const debug = false;
function log(...message) {
    if (debug) {
        console.log(...message);
    }
}

function warn(...message) {
    if (debug) {
        console.warn(...message);
    }
}

// Extension options
// ---------------------------------------------

// Get and set default value for each checkbox option.
const extensionOptions = {
    btDlAllFolder: true,
    btDlFolder: false,
};
for (const key in extensionOptions) {
    webext.storage.local.get(key, (res) => {
        if (typeof res[key] === 'boolean') {
            extensionOptions[key] = res[key];
        }
    });
}

webext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(extensionOptions)) {
        if (typeof changes[key]?.newValue === 'boolean') extensionOptions[key] = changes[key].newValue;
    }
});

// Download
// ---------------------------------------------
let activeDownloadIds = new Set();
let filenameToDownloadInfo = new Map();
let downloadIdToFilename = new Map();
let pendingDownloads = 0;
let remainingLinksUI = 0;
let activeBatchPort = null;
let activeMessage = {};

async function saveBatchDownloadState() {
    const result = await webext.storage.session.get('batch-download-id');
    const batchDownloadId = result?.['batch-download-id'];

    const state = {
        activeDownloadIds: [...activeDownloadIds],
        filenameToDownloadInfo: [...filenameToDownloadInfo],
        downloadIdToFilename: [...downloadIdToFilename],
        remainingLinksUI,
        activeMessage,
    };

    await webext.storage.session.set({ 'batch-download-id': activeBatchPort?.sender?.tab?.id || batchDownloadId });
    await webext.storage.session.set({ 'batch-download-state': JSON.stringify(state) });
    log('Batch download state saved.');
}

async function initBatchDownload(port) {
    const result = await webext.storage.session.get(['batch-download-id', 'batch-download-state']);
    const state = JSON.parse(result?.['batch-download-state'] || null);
    const batchDownloadId = result?.['batch-download-id'];

    if (!state) {
        return;
    }

    if (!batchDownloadId || batchDownloadId !== port.sender.tab.id) {
        return;
    }

    activeBatchPort = port;
    activeDownloadIds = new Set(state.activeDownloadIds);
    filenameToDownloadInfo = new Map(state.filenameToDownloadInfo);
    downloadIdToFilename = new Map(state.downloadIdToFilename);
    remainingLinksUI = state.remainingLinksUI;
    activeMessage = state.activeMessage;

    log('Sender tab ID:', batchDownloadId);
    log('Batch download state re-initiated:', state);

    await downloadLinks(activeMessage);
}

async function removeBatchDownloadState() {
    await webext.storage.session.remove(['batch-download-id', 'batch-download-state']);
    log('Batch download state removed.');
}

function randomChars() {
    const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz012345678901';

    // Generate a random 32-bit unsigned integer.
    const r = (Math.random() * 0x100000000) >>> 0;

    // Extract 6 bits (values 0-63) four times using fast bitwise operations.
    return CHARS[r & 63] + CHARS[(r >>> 6) & 63] + CHARS[(r >>> 12) & 63] + CHARS[(r >>> 18) & 63];
}

// Returns filename with extension.
function getFilename(downloadItem) {
    const filePath = downloadItem.filename.replace(/\\/g, '/').replace(/\(\d+\)\./, '.');
    return filePath.substring(filePath.lastIndexOf('/') + 1);
}

// Returns filename without extension.
function getBaseFilename(downloadItem) {
    let filename = getFilename(downloadItem);
    return filename.substring(0, filename.lastIndexOf('.'));
}

function getDownloadItemInfo(downloadItem) {
    let filename = getFilename(downloadItem);

    if (!filenameToDownloadInfo.has(filename) && downloadIdToFilename.has(downloadItem.id)) {
        // Update filename for native downloads.
        filename = downloadIdToFilename.get(downloadItem.id);
    }

    if (filenameToDownloadInfo.has(filename)) {
        return { filename, ...filenameToDownloadInfo.get(filename) };
    } else {
        warn(`Filename '${filename}' cannot be found in:`, [...filenameToDownloadInfo]);
    }
}

// Notice! Chrome download events are:
// - ALWAYS fired for native downloads, even for corrupted (404, 403, etc.).
// - NEVER fired for corrupted non-native downloads.

webext.downloads?.onDeterminingFilename?.addListener((downloadItem, suggest) => {
    log('(onDeterminingFilename) Download item:', downloadItem);

    // Get download info.
    const downloadInfo = getDownloadItemInfo(downloadItem);

    // Note:
    // - Native downloads have always property byExtensionName equal to Locoloader.
    // - Non-native downloads should always have download info with tabId property.
    if (downloadItem.byExtensionName === 'Locoloader' || downloadInfo?.hasOwnProperty('tabId')) {
        // Download was created by Locoloader.

        if (!downloadInfo) {
            // Uknown Locoloader download.
            //
            // Note:
            // Downloads should always have download info, because of how getDownloadItemInfo() works,
            // but when worker rapidly restarts then download state may be corrupted and no download info obtained.
            warn('(onDeterminingFilename) Uknown Locoloader download!');
        }
    } else {
        log('(onDeterminingFilename) Download was not created by Locoloader or download state were corrupted.');
        return;
    }

    // Now we are sure that download was created by Locoloader...

    // Add active download.
    activeDownloadIds.add(downloadItem.id);

    // Add folder to filename.
    if (!downloadInfo) return;
    let filename = downloadInfo.filename;
    if (downloadInfo.folder) {
        filename = downloadInfo.folder + '/' + filename;
    }

    // Set correct filename.
    suggest({
        filename,
        conflictAction: 'overwrite',
    });

    if (downloadInfo.tabId) {
        // Non-native download. Close download tab, it's no longer needed.
        try {
            webext.tabs.remove(downloadInfo.tabId, () => {
                log('(onDeterminingFilename) Tab closed:', downloadInfo.tabId);
            });
        } catch (e) {
            log('(onDeterminingFilename) Tab hase been already closed:', downloadInfo.tabId);
        }
    }
});

webext.downloads?.onChanged?.addListener((downloadDelta) => {
    log('(onChanged) Download delta:', downloadDelta);

    if (
        downloadDelta.state &&
        (downloadDelta.state.current === 'complete' || downloadDelta.state.current === 'interrupted')
    ) {
        // Download finished successfully.
        // - or -
        // Download was insterrupted by user or another reason.
        webext.downloads.search({ id: downloadDelta.id }, async (downloadItems) => {
            if (!downloadItems || !downloadItems[0]) {
                warn('(onChanged) Unexpected! Download delta has no download items!');
                return;
            }

            log('(onChanged) Download items:', downloadItems);

            // Get download info.
            const downloadInfo = getDownloadItemInfo(downloadItems[0]);

            // Note:
            // - Native downloads have always property byExtensionName equal to Locoloader.
            // - Non-native downloads should always have download info with tabId property.
            if (downloadItems[0].byExtensionName === 'Locoloader' || downloadInfo?.hasOwnProperty('tabId')) {
                // Download was created by Locoloader.

                if (!downloadInfo) {
                    // Uknown Locoloader download.
                    //
                    // Note:
                    // Downloads should always have download info, because of how getDownloadItemInfo() works,
                    // but when worker rapidly restarts then download state may be corrupted and no download info obtained.
                    warn('(onChanged) Uknown Locoloader download!');
                }
            } else {
                log('(onChanged) Download was not created by Locoloader or download state were corrupted.');
                return;
            }

            // Now we are sure that download was created by Locoloader...

            // Whether download was completed or interrupted, it is no longer active.
            activeDownloadIds.delete(downloadDelta.id);
            filenameToDownloadInfo.delete(downloadInfo?.filename);
            downloadIdToFilename.delete(downloadItems[0].id);

            if (downloadDelta.state.current === 'complete') {
                log(`(onChanged) Download finished:`, downloadDelta.id);

                // Only completed downloads are subtracted from remaining links in app UI.
                remainingLinksUI--;
            } else {
                log(`(onChanged) Download interrupted:`, downloadDelta.id);
            }

            log('(onChanged) Remaining active downloads:', activeDownloadIds.size);

            if (activeMessage.links?.length > 1) {
                // Save state only for batch downloads.
                await saveBatchDownloadState();
            }

            if (downloadInfo?.headerInfoArr?.length) {
                // Remove custom req/res HTTP headers for non-native downloads.
                for (const headerInfo of downloadInfo.headerInfoArr) {
                    removeHeaders(headerInfo.UUID).catch(warn);
                }
            }

            // Set finalUrlIndex of downloaded file for UI.
            const finalUrlIndex = downloadInfo?.isSingle ? '' : (downloadInfo?.linkIndex ?? '');
            log('Final URL index:', finalUrlIndex);

            if (activeBatchPort && activeMessage.links?.length) {
                pendingDownloads++;

                // Download next link.
                setTimeout(async () => {
                    if (activeBatchPort && activeMessage.links?.length) {
                        // Triggered only if:
                        // - Batch wasn't cancelled during the delay.
                        // - Next link is available.
                        await downloadLinks(activeMessage, 1);
                    }

                    pendingDownloads = Math.max(0, pendingDownloads - 1);
                    checkDownloadCompletion(downloadDelta, finalUrlIndex);
                }, 1000);
            } else if (activeBatchPort && activeMessage.links?.length === 0) {
                // All links have been sent to download queue, but downloading may still be in progress.
                log('All files have been sent to queue.');
                activeMessage = {};
            }

            checkDownloadCompletion(downloadDelta, finalUrlIndex);
        });
    }
});

function checkDownloadCompletion(downloadDelta, finalUrlIndex) {
    log('--- CHECK DOWNLOAD COMPLETITION --- start');
    log('activeDownloadIds.size:', activeDownloadIds.size);
    log('activeDownloadIds.values():', [...activeDownloadIds.values()]);
    log('downloadIdToFilename.entries():', [...downloadIdToFilename.entries()]);
    log('filenameToDownloadInfo.entries():', [...filenameToDownloadInfo.entries()]);
    log('activeMessage.links?.length:', activeMessage.links?.length);
    log('pendingDownloads:', pendingDownloads);
    log('--- CHECK DOWNLOAD COMPLETITION --- end');

    if (activeBatchPort) {
        // Notify app to update UI.
        const message = {
            event: 'DOWNLOAD_PROGRESS',
            target: 'app',
            remainingLinks: remainingLinksUI,
            finalUrlIndex,
            isDownloaded: downloadDelta.state.current === 'complete',
            finished: !activeDownloadIds.size && !activeMessage.links?.length && !pendingDownloads,
        };

        activeBatchPort.postMessage(message);

        log('MESSAGE SENT:', message);
    }

    if (!activeDownloadIds.size && !activeMessage.links?.length && !pendingDownloads) {
        log('All files have been downloaded.');
        filenameToDownloadInfo.clear();
        downloadIdToFilename.clear();
        activeBatchPort = null;
        removeBatchDownloadState();
        cleanupOrphanedHeaders().catch(warn);
    }
}

function normalizeFilename(name, ext) {
    const base = String(name || 'download').replace(/[\\/():*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+|[. ]+$/g, '') || 'download';
    const extension = String(ext || '').replace(/[^a-z0-9]/gi, '');
    const suffix = extension ? '.' + extension : '';
    let filename = base + suffix;
    while (filenameToDownloadInfo.has(filename)) filename = base + '_' + randomChars() + suffix;
    return filename;
}

function normalizeFolder(folder) {
    return String(folder).replace(/[\\/():*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+|[. ]+$/g, '') || 'Locoloader';
}

async function downloadLinks(message, maxConcurrentDownloads = 3) {
    const links = message.links;

    if (!links) {
        // Batch download have been interrupted by user.
        return;
    }

    if (!links.length) {
        // All links have been downloaded.
        return;
    }

    if (links[links.length - 1].url === 'exceeded') {
        // User can't download more links.
        return;
    }

    // Is it a single download?
    const isSingle = message.event === 'START_DOWNLOAD';

    // Should we create a download folder?
    const createFolder = (isSingle && extensionOptions.btDlFolder) || (!isSingle && extensionOptions.btDlAllFolder);

    // Are all downloads native or not?
    // Download cannot be native if we need to set custom HTTP headers for download.
    let isNativeDownload = true;
    const headerObjArr = [];
    if (message.extActions && message.extActions.headers) {
        if (message.extActions.headers.download && message.extActions.headers.download.length) {
            isNativeDownload = false;
            for (const index in message.extActions.headers.download) {
                decodeCookies(message.extActions.headers.download[index]);
                headerObjArr.push(message.extActions.headers.download[index]);
            }
        } else if (message.extActions.headers.both && message.extActions.headers.both.length) {
            isNativeDownload = false;
            for (const index in message.extActions.headers.both) {
                decodeCookies(message.extActions.headers.both[index]);
                headerObjArr.push(message.extActions.headers.both[index]);
            }
        }
    }

    // Download using tab.
    if (!isNativeDownload) {
        log('Non-native download.');

        // Find any Locoloader tab and init download from it.
        webext.tabs.query(
            {
                url: ['https://www.locoloader.com/*', 'https://www.locoloader.test/*'],
            },
            async (tabs) => {
                // Did we find any Locoloader tab?
                if (!tabs[0]) {
                    log('No Locoloader tab found.');
                    return;
                }

                // Get and remove link from links array.
                const linkData = links.pop();
                const link = linkData.link;
                const linkIndex = linkData.index;

                // URL
                let url = link.link_url;

                // Filename
                const filename = normalizeFilename(link.file_name, link.file_ext);

                if (link.download === 'raw') {
                    // Raw files live in memory, so there is no need to set custom headers to download them.
                    // Localoader uses raw files only for custom M3U8 files.

                    // Convert raw URL data URL.
                    url = `data:application/octet-stream;base64,${link.link_raw}`;

                    // Save download info.
                    const downloadInfo = {
                        linkIndex,
                        isSingle,
                        folder: createFolder && message.folder ? normalizeFolder(message.folder) : '',
                    };
                    filenameToDownloadInfo.set(filename, downloadInfo);
                    log('Saved:', filename, downloadInfo);

                    // Init download.
                    await new Promise((resolve) => {
                        webext.downloads.download(
                            {
                                url,
                                filename,
                                saveAs: false,
                            },
                            (downloadId) => {
                                if (!downloadId) {
                                    log('Failed to initiate download:', webext.runtime.lastError);
                                    resolve();
                                    return;
                                }

                                activeDownloadIds.add(downloadId);
                                downloadIdToFilename.set(downloadId, filename);
                                resolve();
                            },
                        );
                    });
                }

                if (link.download === 'url') {
                    // Create empty download tab.
                    const tab = await webext.tabs.create({ active: false });

                    // Set headers only to download tab.
                    headerObjArr.push({
                        action: {
                            type: 'modifyHeaders',
                            responseHeaders: [
                                {
                                    header: 'content-disposition',
                                    operation: 'set',
                                    value: 'attachment; filename=' + filename,
                                },
                            ],
                        },
                        condition: {
                            tabIds: [tab.id],
                            resourceTypes: ['main_frame', 'media'],
                        },
                    });

                    const headerInfoArr = [];
                    for (const headerObj of headerObjArr) {
                        headerObj.condition['tabIds'] = [tab.id];

                        const headerInfo = await setHeaders(headerObj.action, headerObj.condition, url);
                        if (headerInfo) {
                            headerInfoArr.push(headerInfo);
                        }
                    }

                    // Save download info.
                    const downloadInfo = {
                        linkIndex,
                        isSingle,
                        headerInfoArr,
                        tabId: tab.id,
                        folder: createFolder && message.folder ? normalizeFolder(message.folder) : '',
                    };
                    filenameToDownloadInfo.set(filename, downloadInfo);
                    log('Saved:', filename, downloadInfo);

                    // Update download tab.
                    await webext.tabs.update(tab.id, { url, active: false });

                    // Manage error tabs.
                    setTimeout(() => {
                        webext.tabs
                            .remove(tab.id)
                            .then(async () => {
                                log('Tab closed because of error:', tab.id);
                                filenameToDownloadInfo.delete(filename);

                                // Remove tab headers.
                                for (const headerInfo of headerInfoArr) {
                                    removeHeaders(headerInfo.UUID).catch(warn);
                                }

                                if (activeBatchPort) {
                                    // Initiate next download.
                                    await downloadLinks(message);
                                }

                                if (!activeDownloadIds.size && !message.links?.length && !pendingDownloads) {
                                    log('Batch download complete, but with errors.');

                                    // Notify app to update UI.
                                    activeBatchPort?.postMessage({
                                        event: 'DOWNLOAD_PROGRESS',
                                        target: 'app',
                                        remainingLinks: remainingLinksUI,
                                        finalUrlIndex: '',
                                        finished: true,
                                    });

                                    activeBatchPort = null;
                                }

                                if (!activeBatchPort) {
                                    log('Batch download stopped by user or complete, but with errors.');
                                    activeMessage = {};

                                    filenameToDownloadInfo.clear();
                                    downloadIdToFilename.clear();

                                    removeBatchDownloadState();
                                    cleanupOrphanedHeaders().catch(warn);
                                }
                            })
                            .catch((err) => {
                                log('Download tab has been already closed as expected:', tab.id);
                            });
                    }, 2000);
                }
            },
        );
    }

    // Download using native download function.
    if (isNativeDownload) {
        log('Native download.');

        // Init max concurrent downloads.
        while (links.length > 0 && maxConcurrentDownloads) {
            // Decrease number of concurrent downloads.
            maxConcurrentDownloads--;

            // Get and remove link from reversed links array.
            const linkData = links.pop();
            const link = linkData.link;
            const linkIndex = linkData.index;

            // URL
            let url = link.link_url;
            if (link.download === 'raw') {
                url = `data:application/octet-stream;base64,${link.link_raw}`;
            }

            // Filename
            let filename = normalizeFilename(link.file_name, link.file_ext);

            // Save download info.
            const downloadInfo = {
                linkIndex,
                isSingle,
                folder: createFolder && message.folder ? normalizeFolder(message.folder) : '',
            };
            filenameToDownloadInfo.set(filename, downloadInfo);
            log('Saved:', filename, downloadInfo);

            // Download
            await new Promise((resolve) => {
                webext.downloads.download(
                    {
                        url,
                        filename,
                        saveAs: false,
                    },
                    (downloadId) => {
                        if (!downloadId) {
                            log('Failed to initiate download:', webext.runtime.lastError);
                            resolve();
                            return;
                        }

                        activeDownloadIds.add(downloadId);
                        downloadIdToFilename.set(downloadId, filename);
                        resolve();
                    },
                );
            });
        }
    }
}

// Open pre-configured tab with fetcher.js
// ---------------------------------------------
const activeFetcherTabs = new Map();

async function openFetcher(message, sender) {
    message = structuredClone(message);
    const [rawURL, encodedLejp] = message.url.split('##ll##');
    const url = LL.httpURL(rawURL).href;
    message.url = url;
    message.lejp = '';
    if (encodedLejp) {
        try {
            const base64 = decodeURIComponent(encodedLejp).replace(/-/g, '+').replace(/_/g, '/');
            const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
            message.lejp = await new Response(new Blob([bytes]).stream()
                .pipeThrough(new DecompressionStream('deflate-raw'))).text();
        } catch { /* The extraction payload is optional. */ }
    }
    const fallback = [{ result: LL.errorResponse(message, new Error('The page could not be extracted. Check website access in Safari extension settings.')) }];
    const sourceTabId = sender.tab?.id;
    if (!Number.isInteger(sourceTabId)) return fallback;
    // Only one extraction tab belongs to a source tab at a time.
    const previous = activeFetcherTabs.get(sourceTabId);
    if (previous) await webext.tabs.remove(previous).catch(() => {});
    const tab = await webext.tabs.create({ active: false });
    activeFetcherTabs.set(sourceTabId, tab.id);
    const headerInfoArr = [];
    const scriptIds = [`ll-${tab.id}-relay`, `ll-${tab.id}-main`];
    const timers = [];
    try {
        for (const header of [
            { action: { type: 'modifyHeaders', responseHeaders: [
                { header: 'content-security-policy', operation: 'remove' },
                { header: 'content-security-policy-report-only', operation: 'remove' },
            ] }, condition: { resourceTypes: ['main_frame', 'sub_frame'] } },
            ...(Array.isArray(message.headers) ? message.headers : []),
        ]) {
            const info = await setHeaders(header.action, { ...header.condition, tabIds: [tab.id] }, url);
            if (info) headerInfoArr.push(info);
        }
        let result;
        if (message.actions?.runAt === 'document_start') {
            // Match patterns omit fragments. The relay listens in the isolated
            // world; the extractor executes in the page world.
            const pattern = new URL(url);
            pattern.hash = '';
            await webext.scripting.registerContentScripts([
                { id: scriptIds[0], matches: [pattern.href + '*'], runAt: 'document_start',
                    js: ['fetcher-result.js'], world: 'ISOLATED', persistAcrossSessions: false },
                { id: scriptIds[1], matches: [pattern.href + '*'], runAt: 'document_start',
                    js: ['fetcher.js'], world: 'MAIN', persistAcrossSessions: false },
            ]);
            const destination = new URL(url);
            destination.hash = `fetcher-arg=${btoa(encodeURIComponent(JSON.stringify(message)))}`;
            result = await waitForFetcherTab(tab.id, destination.href, true, fallback);
        } else {
            const loaded = await waitForFetcherTab(tab.id, url, false, false);
            if (!loaded) return fallback;
            const configured = await ensureExecuteScript({
                world: 'MAIN', target: { tabId: tab.id },
                func: config => { document.LLmessage = config; }, args: [message],
            });
            if (!configured) return fallback;
            result = await Promise.race([
                ensureExecuteScript({ world: 'MAIN', target: { tabId: tab.id }, files: ['fetcher.js'] }),
                new Promise(resolve => { const timer = setTimeout(() => resolve(fallback), 60000); timers.push(timer); }),
            ]);
        }
        if (result?.[0]?.result?.reFetch && !message.doNotReFetch) {
            // Cleanup runs before a retry, so no stale tab or rule survives it.
            message.doNotReFetch = true;
        } else {
            return result || fallback;
        }
    } catch (error) {
        return [{ result: LL.errorResponse(message, error) }];
    } finally {
        for (const timer of timers) clearTimeout(timer);
        timers.length = 0;
        if (activeFetcherTabs.get(sourceTabId) === tab.id) activeFetcherTabs.delete(sourceTabId);
        await webext.scripting.unregisterContentScripts({ ids: scriptIds }).catch(() => {});
        await Promise.all(headerInfoArr.map(info => removeHeaders(info.UUID)));
        await webext.tabs.remove(tab.id).catch(() => {});
    }
    return openFetcher(message, sender);
}

function waitForFetcherTab(tabId, url, expectResult, fallback) {
    return new Promise(resolve => {
        let settled = false;
        const done = result => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            webext.tabs.onUpdated.removeListener(updated);
            webext.tabs.onRemoved.removeListener(closed);
            webext.runtime.onMessage.removeListener(received);
            resolve(result);
        };
        const updated = (id, change, tab) => {
            if (!expectResult && id === tabId && change.status === 'complete' &&
                /^https?:/.test(tab.url || '')) done(true);
        };
        const closed = id => { if (id === tabId) done(fallback); };
        const received = (message, sender) => {
            if (expectResult && sender.tab?.id === tabId && (sender.frameId === undefined || sender.frameId === 0) &&
                message?.target === 'ext' && message.event === 'FETCHER_RESULT') done([{ result: message.data }]);
        };
        const timer = setTimeout(() => done(fallback), 65000);
        webext.tabs.onUpdated.addListener(updated);
        webext.tabs.onRemoved.addListener(closed);
        webext.runtime.onMessage.addListener(received);
        webext.tabs.update(tabId, { url, active: false }).catch(() => done(fallback));
    });
}

async function ensureExecuteScript(scriptOptions, maxRetries = 5, delayMs = 50) {
    let lastError;

    for (let i = 0; i < maxRetries; i++) {
        try {
            return await webext.scripting.executeScript(scriptOptions);
        } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
    }

    log(`Script injection failed after ${maxRetries} attempts. Last error: ${lastError.message}`);
    return false;
}

// Listening to message
// ---------------------------------------------
function receiveMessage(message, sender, sendResponse) {
    if (!message || message.target !== 'ext') return;
    const ownPage = sender.id === webext.runtime.id &&
        sender.url?.startsWith(webext.runtime.getURL(''));
    if (ownPage && message.event?.startsWith('SAFARI_DOWNLOAD_')) {
        SafariDownloads.handle(message, sender).then(sendResponse, error => sendResponse({ error: error.message }));
        return true;
    }
    if (ownPage && message.event === 'UPDATE_OPTIONS') {
        if (Object.hasOwn(extensionOptions, message.optionName) && typeof message.optionVal === 'boolean') {
            extensionOptions[message.optionName] = message.optionVal;
        }
        return;
    }
    if (!LL.trustedSender(sender)) return;
    if (message.type !== 'ext-fetch' && message.type !== 'ext-tab') return;
    try { LL.httpURL(message.url.split('##ll##')[0]); }
    catch (error) { sendResponse(LL.errorResponse(message, error)); return; }
    const fail = error => sendResponse(LL.errorResponse(message, error));

    if (message.type === 'ext-fetch') {
        const job = async () => {
            // Default response.
            const pageObj = {
                event: 'PRE_EXTRACTION',
                target: 'app',
                url: message.url,
                headers: {},
                html: '',
            };

            // Set request headers...
            let requestHeaders = [];

            // ...other HTTP headers
            if (message.fetchOptions?.headers && Object.keys(message.fetchOptions.headers)) {
                for (const [key, val] of Object.entries(message.fetchOptions.headers)) {
                    requestHeaders.push({
                        header: key,
                        operation: 'set',
                        value: val,
                    });
                }
            }

            // ...referer
            if (message.fetchOptions?.referrer) {
                requestHeaders.push({
                    header: 'Referer',
                    operation: 'set',
                    value: message.fetchOptions.referrer,
                });
            }

            // ...referer policy
            if (message.fetchOptions?.referrerPolicy) {
                requestHeaders.push({
                    header: 'Referrer-Policy',
                    operation: 'set',
                    value: message.fetchOptions.referrerPolicy,
                });
            }

            // ...set headers
            let headerInfo = {};
            if (requestHeaders.length) {
                headerInfo = await setHeaders(
                    {
                        type: 'modifyHeaders',
                        requestHeaders: requestHeaders,
                    },
                    {
                        resourceTypes: ['xmlhttprequest'],
                        urlFilter: `|${message.url}|`,
                    },
                );
            }

            let fetchResponse;
            try {
                fetchResponse = await fetch(message.url, { ...message.fetchOptions, signal: AbortSignal.timeout(60000) });
                pageObj.html = await fetchResponse.text();
            } finally {
                if (headerInfo?.UUID !== undefined) await removeHeaders(headerInfo.UUID).catch(warn);
            }


            // ...get page HTTP headers
            pageObj.headers = Object.fromEntries(fetchResponse.headers.entries());

            // Send response.
            sendResponse(pageObj);
        };

        job().catch(fail);
    }

    if (message.type === 'ext-tab') {
        const job = async () => {
            const pageObj = await openFetcher(message, sender);
            log('Pre-extraction data:', pageObj);

            // Response.
            sendResponse(pageObj ? pageObj[0]?.result : { event: 'PRE_EXTRACTION', target: 'app', html: '' });
        };

        job().catch(fail);
    }

    // Keep the channel open for asynchronous extraction responses.
    return true;
}
webext.runtime.onMessage.addListener(receiveMessage);
webext.runtime.onMessageExternal?.addListener(receiveMessage);

function connectApp(port) {
    if (!LL.trustedSender(port.sender)) return;
    log('Background.js connected to app.js:', port);

    // Allow only trusted connections.


    // State should be stored only for batch downloads.
    if (!LL.safari) initBatchDownload(port).catch(warn);

    port.onDisconnect.addListener(() => {
        log('Port disconneted.');

        if (webext.runtime.lastError) {
            log('Port disconnected:', webext.runtime.lastError.message);
        }

        if (activeBatchPort?.sender?.tab?.id === port.sender.tab.id) {
            log('Port disconneted: Stop batch downloading.');
            activeBatchPort = null;
            activeMessage = {};
        }

        // Close active fetcher tabs from this sender.
        const tabId = activeFetcherTabs.get(port.sender.tab.id);
        if (tabId) {
            webext.tabs.remove(tabId).catch((err) => {
                log('Failed to close fetcher tab:', err);
            });
            activeFetcherTabs.delete(port.sender.tab.id);
        }
    });

    port.onMessage.addListener((message) => {
        if (!message || message.target !== 'ext') return;
        log('RECEIVED:', message);
        if (LL.safari && ['START_DOWNLOAD', 'START_BATCH_DOWNLOAD', 'STOP_BATCH_DOWNLOAD'].includes(message.event)) {
            SafariDownloads.fromApp(message, port).catch(error => {
                warn(error);
                port.postMessage({ target: 'app', event: 'DOWNLOAD_PROGRESS', finished: true, remainingLinks: message.links?.length || 0 });
            });
            return;
        }

        if (message.event === 'START_DOWNLOAD') {
            if (activeBatchPort) {
                port.postMessage({ event: 'ERROR_ALREADY_DOWNLOADING', target: 'app' });
                return;
            }

            downloadLinks(message);
        }

        if (message.event === 'START_BATCH_DOWNLOAD') {
            if (activeBatchPort) {
                port.postMessage({ event: 'ERROR_ALREADY_DOWNLOADING', target: 'app' });
                return;
            }

            activeBatchPort = port;
            activeMessage = message;
            remainingLinksUI = message.links?.length || 0;

            // Notify app to update UI.
            activeBatchPort.postMessage({
                event: 'DOWNLOAD_PROGRESS',
                target: 'app',
                remainingLinks: remainingLinksUI,
            });

            downloadLinks(activeMessage);
        }

        if (message.event === 'STOP_BATCH_DOWNLOAD') {
            // Stop current downloads.
            activeDownloadIds.forEach((id) => webext.downloads.cancel(id));
            activeDownloadIds.clear();

            // Notify app to update UI.
            activeBatchPort?.postMessage({
                event: 'DOWNLOAD_PROGRESS',
                target: 'app',
                remainingLinks: remainingLinksUI,
                finished: true,
            });

            activeBatchPort = null;
            activeMessage = {};
        }

        if (message.event === 'STOP_FETCHER') {
            // Close active fetcher tabs from this sender.
            const tabId = activeFetcherTabs.get(port.sender.tab.id);
            if (tabId) {
                webext.tabs.remove(tabId).catch((err) => {
                    log('Failed to close fetcher tab:', err);
                });
                activeFetcherTabs.delete(port.sender.tab.id);
            }
        }

        if (message.event === 'PREVIEW') {
            openPreview(message).catch(warn);
        }
    });
}
webext.runtime.onConnect.addListener(connectApp);
webext.runtime.onConnectExternal?.addListener(connectApp);



async function openPreview(message) {
    if (!['raw', 'url'].includes(message.linkType)) throw new Error('Invalid preview type.');
    let previewId;
    let tab;
    const rules = [];
    let tabUrl = message.linkType === 'raw' ? '' : LL.httpURL(message.previewURL).href;
    try {
        if ((LL.safari && message.fileType !== 'image') || message.player === 'true' ||
            message.extActions?.playerPreview || message.linkType === 'raw') {
            previewId = 'preview_' + crypto.randomUUID();
            await webext.storage.session.set({ [previewId]: message.previewURL });
            tabUrl = webext.runtime.getURL(`player.html?data=${message.linkType}&previewId=${previewId}`);
        }
        tab = await webext.tabs.create({ active: false });
        if (previewId) await webext.storage.session.set({ ['preview-tab-' + tab.id]: previewId });
        const headers = message.extActions?.headers;
        for (const header of (headers?.preview?.length ? headers.preview : headers?.both) || []) {
            const copy = structuredClone(header);
            decodeCookies(copy);
            const rule = await setHeaders(copy.action, { ...copy.condition, tabIds: [tab.id] },
                message.linkType === 'url' ? message.previewURL : undefined);
            if (rule) rules.push(rule);
        }
        await webext.tabs.update(tab.id, { url: tabUrl, active: true });
    } catch (error) {
        await Promise.all(rules.map(rule => removeHeaders(rule.UUID)));
        if (previewId) await webext.storage.session.remove(previewId);
        if (tab) await webext.tabs.remove(tab.id).catch(() => {});
        throw error;
    }
}

webext.tabs.onRemoved.addListener(async tabId => {
    const key = 'preview-tab-' + tabId;
    const state = await webext.storage.session.get(key);
    if (state[key]) await webext.storage.session.remove([key, state[key]]);
});

// HTTP request / response modifications
// ---------------------------------------------

// Decode HTTP request cookie header value.
function decodeCookies(headersObj) {
    if (headersObj?.action?.requestHeaders) {
        for (const key in headersObj.action.requestHeaders) {
            if (headersObj.action.requestHeaders[key].header?.toLowerCase() === 'cookie') {
                headersObj.action.requestHeaders[key].value = decodeURIComponent(
                    headersObj.action.requestHeaders[key].value,
                );
            }
        }
    }
}

// Extension management.
// ---------------------------------------------
webext.runtime.onInstalled.addListener((details) => {
    webext.tabs.query(
        {
            url: ['https://www.locoloader.com/*', 'https://www.locoloader.test/*'],
        },
        (tabs) => {
            if (
                !tabs.length &&
                details.reason &&
                webext.runtime.OnInstalledReason &&
                webext.runtime.OnInstalledReason.INSTALL &&
                details.reason === webext.runtime.OnInstalledReason.INSTALL
            ) {
                // Open Locoloader page upon installation if no other Locoloader pages are open.
                webext.tabs.create({ url: 'https://www.locoloader.com' });
            }

            // Reload Locoloader pages when user installs extension.
            for (const tab of tabs) {
                setTimeout(() => {
                    log('Tab reloaded:' + tab.id);
                    webext.tabs.reload(tab.id);
                }, 100);
            }
        },
    );
});

// Reload Locoloader pages when user enables extension.
webext.management?.onEnabled?.addListener((extension) => {
    if (extension.id === webext.runtime.id) {
        webext.tabs.query(
            {
                url: ['https://www.locoloader.com/*', 'https://www.locoloader.test/*'],
            },
            (tabs) => {
                for (const tab of tabs) {
                    setTimeout(() => {
                        log('Tab reloaded:' + tab.id);
                        webext.tabs.reload(tab.id);
                    }, 100);
                }
            },
        );
    }
});

// Automatically update extension as soon as possible.
webext.runtime.onUpdateAvailable?.addListener(() => {
    webext.runtime.reload();
});
