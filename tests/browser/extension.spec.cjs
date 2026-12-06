const { test, expect, chromium } = require('@playwright/test');
const { resolve } = require('node:path');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');

test('real Chromium extension loads its worker, content script, options and preview', async ({}, info) => {
    test.skip(info.project.name !== 'chromium', 'Safari extension APIs need an Apple device; this smoke test uses Chromium.');
    const profile = await mkdtemp(resolve(tmpdir(), 'loader-extension-'));
    const extension = resolve('dist/chrome');
    const context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium', headless: true,
        args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const errors = [];
    context.on('weberror', error => errors.push(error.error().message));
    try {
        const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
        const id = new URL(worker.url()).host;
        await expect.poll(() => worker.evaluate(() => typeof receiveMessage)).toBe('function');
        const page = await context.newPage();
        await context.route('https://www.locoloader.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><h1>Trusted fixture</h1></body></html>' }));
        await page.goto('https://www.locoloader.test/');
        await expect(page.locator('#extension')).toHaveAttribute('data-extension-type', 'chrome');
        await expect(page.locator('#extension')).toHaveAttribute('data-extension-version', '190');
        const extracted = await page.evaluate(id => new Promise(resolve => {
            chrome.runtime.sendMessage(id, { target: 'ext', type: 'ext-fetch', url: 'data:text/html,blocked' }, resolve);
        }), id);
        expect(extracted.event).toBe('PRE_EXTRACTION');
        expect(extracted.actions.err.join(' ')).toContain('Only HTTP and HTTPS');
        // Exercise the actual scripting API in both execution modes, including
        // the document-start relay. No remote extraction service is involved.
        for (const runAt of ['document_loaded', 'document_start']) {
            const result = await page.evaluate(({ id, runAt }) => new Promise(resolve => {
                chrome.runtime.sendMessage(id, {
                    target: 'ext', type: 'ext-tab',
                    url: 'http://127.0.0.1:3100/tests/fixtures/extract.html',
                    actions: { runAt, waitFor: '#result', fill: ['#value', 0], element: '#result' },
                }, resolve);
            }), { id, runAt });
            expect(result.event).toBe('PRE_EXTRACTION');
            expect(result.html).toContain('Local extraction fixture');
            expect(result.dom).toEqual(['<p id="result">Local extraction fixture</p>']);
            expect(result.actions.err).toEqual([]);
        }
        await page.goto(`chrome-extension://${id}/options.html`);
        await expect(page.locator('#btDlAllFolder')).toBeChecked();
        await page.locator('#btDlFolder').check();
        await page.reload();
        await expect(page.locator('#btDlFolder')).toBeChecked();
        await context.route('https://example.com/**', route => route.fulfill({ status: 404, body: 'Expired media fixture' }));
        await worker.evaluate(() => chrome.storage.session.set({ preview_test: 'https://example.com/video.mp4' }));
        await page.goto(`chrome-extension://${id}/player.html?data=url&previewId=preview_test`);
        await expect(page.locator('#video')).toHaveAttribute('src', 'https://example.com/video.mp4');
        await expect(page.locator('#status')).toContainText('This preview could not be loaded');
        await page.reload();
        await expect(page.locator('#video')).toHaveAttribute('src', 'https://example.com/video.mp4');
        await expect(page.locator('#status')).toContainText('This preview could not be loaded');
        expect(errors).toEqual([]);
    } finally {
        await context.close();
        await rm(profile, { recursive: true, force: true });
    }
});
