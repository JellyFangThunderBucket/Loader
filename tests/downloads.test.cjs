const test = require('node:test');
const assert = require('node:assert/strict');
const { environment, event } = require('./helpers.cjs');
function setup() {
    const env = environment();
    env.load('headers.js'); env.load('safari/downloads.js'); env.load('background.js');
    const port = { sender: { tab: { id: 1 }, url: 'https://www.locoloader.com/' }, postMessage: message => env.messages.push(message), onMessage: event(), onDisconnect: event() };
    const message = { target: 'ext', event: 'START_BATCH_DOWNLOAD', tabUUID: 'page-uuid', links: [
        { index: 1, link: { download: 'url', file_name: 'video', file_ext: 'mp4', link_url: 'https://example.com/video.mp4' } },
        { index: 0, link: { download: 'raw', file_name: 'playlist', file_ext: 'm3u8', link_raw: btoa('#EXTM3U') } },
    ] };
    const getJob = () => env.data['safari-download-job'];
    const call = (event, index, sender) => {
        const job = getJob();
        return env.context.SafariDownloads.handle({ event, index, jobId: job.id }, sender || { tab: { id: job.tabId }, url: env.api.runtime.getURL('safari/download.html?job=' + job.id) });
    };
    return { ...env, port, message, getJob, call };
}

test('Safari queues persist and report saved progress only after user confirmation', async () => {
    const env = setup();
    await env.context.SafariDownloads.fromApp(env.message, env.port);
    assert.equal(env.getJob().items[0].index, 0);
    assert.equal(env.messages.at(-1).isDownloaded, false);
    await assert.rejects(() => env.call('SAFARI_DOWNLOAD_CONFIRM', 0), /Open and save/);
    await env.call('SAFARI_DOWNLOAD_RAW_OPENED', 0);
    await env.call('SAFARI_DOWNLOAD_CONFIRM', 0);
    assert.equal(env.messages.at(-1).remainingLinks, 1);
    assert.equal(env.messages.at(-1).isDownloaded, true);
    // Lose all in-memory queue state; the stored job still works.
    env.load('safari/downloads.js');
    await env.call('SAFARI_DOWNLOAD_OPEN', 1);
    assert.equal(env.getJob().items[1].saved, false);
    const rule = [...env.rules.values()][0];
    assert.equal(rule.condition.urlFilter, '|https://example.com/video.mp4|');
    await env.call('SAFARI_DOWNLOAD_CONFIRM', 1);
    assert.equal(env.getJob().finished, true);
    assert.equal(env.messages.at(-1).remainingLinks, 0);
});

test('download queue rejects wrong tabs and prevents duplicate queues', async () => {
    const env = setup();
    await env.context.SafariDownloads.fromApp(env.message, env.port);
    await assert.rejects(() => env.call('SAFARI_DOWNLOAD_GET', 0, { tab: { id: 1 }, url: 'https://www.locoloader.com/' }), /expired/);
    const id = env.getJob().id;
    await env.context.SafariDownloads.fromApp(env.message, env.port);
    assert.equal(env.getJob().id, id);
    assert.equal(env.messages.at(-1).event, 'ERROR_ALREADY_DOWNLOADING');
    await env.call('SAFARI_DOWNLOAD_STOP');
    assert.equal(env.getJob().finished, true);
    assert.equal(env.messages.at(-1).isDownloaded, false);
});
