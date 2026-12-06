const test = require('node:test');
const assert = require('node:assert/strict');
const { environment } = require('./helpers.cjs');

test('Safari can load the entire background without Chrome-only APIs', async () => {
    const env = environment();
    env.load('headers.js');
    env.load('safari/downloads.js');
    env.load('background.js');
    assert.equal(env.context.LL.safari, true);
    assert.equal(env.api.runtime.onConnect.listeners.size, 1);
    assert.equal(env.api.runtime.onMessage.listeners.size, 1);
    await env.context.headerOperations;
});

test('trusted senders use Safari URL fallback and reject subframes and lookalike domains', () => {
    const { context } = environment();
    for (const sender of [
        { url: 'https://www.locoloader.com/path', frameId: 0 },
        { tab: { url: 'https://www.locoloader.test/' } },
        { origin: 'https://www.locoloader.com' },
    ]) assert.equal(context.LL.trustedSender(sender), true);
    for (const sender of [
        { url: 'https://www.locoloader.com.evil.test/' },
        { url: 'http://www.locoloader.com/' },
        { url: 'https://www.locoloader.com/', frameId: 2 }, {},
    ]) assert.equal(context.LL.trustedSender(sender), false);
    assert.throws(() => context.LL.httpURL('javascript:alert(1)'));
});

test('header IDs cannot collide when rules are removed or created concurrently', async () => {
    const env = environment({ safari: false }); env.load('headers.js');
    const add = () => env.context.setHeaders({ type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://example.com/' }] }, { tabIds: [1], resourceTypes: ['media'] });
    const [first, second] = await Promise.all([add(), add()]);
    await env.context.removeHeaders(first.UUID);
    const third = await add();
    assert.notEqual(second.id, third.id);
    assert.notEqual(first.id, third.id);
    await env.context.removeHeaders(first.UUID); // A delayed duplicate cleanup.
    assert.equal(env.rules.has(third.id), true);
    assert.equal(env.rules.size, 2);
});

test('Safari scopes rules to HTTP URLs and cleans ownership after background restart', async () => {
    const env = environment(); env.load('headers.js');
    const action = { type: 'modifyHeaders', responseHeaders: [
        { header: 'content-disposition', operation: 'set', value: 'attachment' },
        { header: 'access-control-allow-origin', operation: 'set', value: '*' },
    ] };
    const first = await env.context.setHeaders(action, { tabIds: [1], resourceTypes: ['main_frame'] }, 'https://example.com/video.mp4?token=1');
    const rule = env.rules.get(first.id);
    assert.equal(rule.condition.tabIds, undefined);
    assert.equal(rule.condition.urlFilter, '|https://example.com/video.mp4?token=1|');
    assert.equal(rule.action.responseHeaders.length, 1);
    assert.equal(action.responseHeaders.length, 2, 'input is not mutated');
    // Simulate a new background context with session state and rules intact.
    env.load('headers.js');
    await env.context.headerOperations;
    assert.equal(env.rules.size, 1, 'live preview rule survives suspension');
    env.tabs.delete(1);
    await env.context.cleanupOrphanedHeaders();
    assert.equal(env.rules.size, 0);
    await assert.rejects(() => env.context.setHeaders(action, { tabIds: [1] }, 'data:text/plain,x'));
});

test('extraction failures always respond instead of leaving the site waiting', async () => {
    const env = environment();
    env.load('headers.js'); env.load('safari/downloads.js'); env.load('background.js');
    env.context.fetch = async () => { throw new Error('Network unavailable'); };
    const response = await new Promise(resolve => env.context.receiveMessage({ target: 'ext', type: 'ext-fetch', url: 'https://example.com/' }, { url: 'https://www.locoloader.com/', tab: { id: 1 }, frameId: 0 }, resolve));
    assert.equal(response.event, 'PRE_EXTRACTION');
    assert.match(response.actions.err[0], /Network unavailable/);
});

test('tab creation failure also returns an extraction error', async () => {
    const env = environment();
    env.load('headers.js'); env.load('safari/downloads.js'); env.load('background.js');
    env.api.tabs.create = async () => { throw new Error('Website permission denied'); };
    const response = await new Promise(resolve => env.context.receiveMessage({ target: 'ext', type: 'ext-tab', url: 'https://example.com/' }, { url: 'https://www.locoloader.com/', tab: { id: 1 }, frameId: 0 }, resolve));
    assert.match(response.actions.err[0], /permission denied/);
});
