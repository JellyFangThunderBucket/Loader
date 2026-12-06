const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const fetcher = fs.readFileSync('fetcher.js', 'utf8');

async function mockAPI(page, { safari = true, sessions = {} } = {}) {
    await page.addInitScript(({ safari, sessions }) => {
        window.__calls = [];
        window.__sessions = sessions;
        window.__local = {};
        const listeners = new Set();
        window.__incoming = message => { for (const listener of listeners) listener(message); };
        const event = () => ({ addListener() {}, removeListener() {} });
        const api = {
            runtime: {
                id: 'mock-extension', getManifest: () => ({ version: '1.9.0', ...(safari ? { browser_specific_settings: { safari: {} } } : {}) }),
                onMessage: { addListener: f => listeners.add(f) },
                connect: () => ({ onMessage: event(), onDisconnect: event(), postMessage: message => window.__calls.push(message), disconnect() {} }),
                async sendMessage(message) {
                    window.__calls.push(message);
                    if (message.type?.startsWith('ext-')) return { target: 'app', event: 'PRE_EXTRACTION', html: '<html>extracted</html>' };
                    let job = sessions['safari-download-job'];
                    if (message.event?.startsWith('SAFARI_DOWNLOAD_')) {
                        if (message.event === 'SAFARI_DOWNLOAD_RAW_OPENED' || message.event === 'SAFARI_DOWNLOAD_OPEN') job.items[message.index].opened = true;
                        if (message.event === 'SAFARI_DOWNLOAD_CONFIRM') { job.items[message.index].saved = true; job.finished = job.items.every(item => item.saved); }
                        if (message.event === 'SAFARI_DOWNLOAD_STOP') job.finished = true;
                        return structuredClone(job);
                    }
                },
            },
            storage: {
                session: { async get(key) { return { [key]: sessions[key] }; } },
                local: {
                    async get() { return window.__local; },
                    async set(value) { Object.assign(window.__local, value); },
                },
            },
        };
        if (!safari) api.downloads = { download() {} };
        window.browser = api;
    }, { safari, sessions });
}

async function noOverflow(page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('Safari settings explain Files saving and fit the screen in both color schemes', async ({ page }, info) => {
    await mockAPI(page);
    for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.goto('/options.html');
        await expect(page.locator('#safari-help')).toBeVisible();
        await expect(page.locator('#folder-options')).toBeHidden();
        await noOverflow(page);
    }
    if (info.project.name === 'iphone-17') await page.screenshot({ path: 'artifacts/iphone-settings.png', fullPage: true });
});

test('desktop settings persist without a background message race', async ({ page }) => {
    await mockAPI(page, { safari: false });
    await page.goto('/options.html');
    await expect(page.locator('#btDlAllFolder')).toBeChecked();
    await page.locator('#btDlFolder').check();
    await expect(page.locator('#status')).toHaveText('Settings saved.');
    expect(await page.evaluate(() => window.__local.btDlFolder)).toBe(true);
});

test('Safari transport announces the supported protocol and relays only trusted page messages', async ({ page }) => {
    await mockAPI(page);
    await page.route('https://www.locoloader.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>Locoloader fixture</body></html>' }));
    await page.goto('https://www.locoloader.test/');
    await page.addScriptTag({ content: fs.readFileSync('compatibility.js', 'utf8') });
    await page.addScriptTag({ content: fs.readFileSync('extension.js', 'utf8') });
    await expect(page.locator('#extension')).toHaveAttribute('data-extension-type', 'firefox');
    await expect(page.locator('#extension')).toHaveAttribute('data-extension-browser', 'safari');
    expect(Number(await page.locator('#extension').getAttribute('data-extension-version'))).toBeGreaterThanOrEqual(187);
    const response = await page.evaluate(() => new Promise(resolve => {
        window.addEventListener('message', function listener(event) {
            if (event.data?.target === 'app') { window.removeEventListener('message', listener); resolve(event.data); }
        });
        window.postMessage({ target: 'ext', type: 'ext-fetch', url: 'https://example.com/', tabUUID: 'uuid' }, location.origin);
    }));
    expect(response.tabUUID).toBe('uuid');
    expect(response.event).toBe('PRE_EXTRACTION');
    await page.evaluate(() => {
        window.dispatchEvent(new MessageEvent('message', { source: window, origin: 'https://evil.test', data: { target: 'ext', event: 'START_DOWNLOAD', tabUUID: 'evil' } }));
    });
    expect(await page.evaluate(() => window.__calls.length)).toBe(1);
});

test('raw file save stays in a user gesture and the queue confirms each file', async ({ page }, info) => {
    const job = { id: 'job', folder: 'A long album name', finished: false, items: [
        { index: 0, link: { download: 'raw', file_name: 'a'.repeat(100), file_ext: 'm3u8', link_raw: btoa('#EXTM3U\nhttps://example.com/a.ts') }, opened: false, saved: false },
        { index: 1, link: { download: 'url', file_name: 'video', file_ext: 'mp4', link_url: 'https://example.com/video.mp4' }, opened: false, saved: false },
    ] };
    await mockAPI(page, { sessions: { 'safari-download-job': job } });
    await page.goto('/safari/download.html?job=job');
    await expect(page.locator('#confirm')).toBeDisabled();
    await noOverflow(page);
    const download = page.waitForEvent('download');
    await page.locator('#raw-save').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.m3u8$/);
    await expect(page.locator('#confirm')).toBeEnabled();
    await page.locator('#confirm').click();
    await expect(page.locator('#status')).toHaveText('1 of 2 files confirmed saved.');
    await expect(page.locator('#open')).toBeVisible();
    await expect(page.locator('#confirm')).toBeDisabled();
    await page.locator('#open').click();
    await page.reload();
    // Mock sessions restart on page reload; verify initial session recovery UI.
    await expect(page.locator('#status')).toContainText('files confirmed saved');
    if (info.project.name === 'iphone-17') await page.screenshot({ path: 'artifacts/iphone-save-queue.png', fullPage: true });
});

test('player has inline controls, safe layout and useful missing-session errors', async ({ page }) => {
    await mockAPI(page);
    await page.goto('/player.html');
    await expect(page.locator('#status')).toContainText('Missing preview session');
    await expect(page.locator('#video')).toHaveAttribute('playsinline', '');
    await expect(page.locator('#retry')).toBeVisible();
    await noOverflow(page);
});

test('native HLS is preferred even when Media Source is available and autoplay denial is handled', async ({ page }) => {
    await mockAPI(page, { sessions: { preview: 'https://example.com/video.m3u8?token=a' } });
    await page.addInitScript(() => {
        window.__hlsConstructed = 0;
        window.__plays = 0;
        Object.defineProperty(HTMLMediaElement.prototype, 'canPlayType', { value: () => 'probably' });
        Object.defineProperty(HTMLMediaElement.prototype, 'src', { set(value) { this.setAttribute('data-source', value); }, get() { return this.getAttribute('data-source'); } });
        HTMLMediaElement.prototype.play = () => { window.__plays++; return Promise.reject(new DOMException('User gesture required', 'NotAllowedError')); };
    });
    await page.route('**/libs/hls.min.js', route => route.fulfill({ contentType: 'text/javascript', body: 'window.Hls = class { constructor() { window.__hlsConstructed++; } static isSupported() { return true; } };' }));
    await page.goto('/player.html?data=url&previewId=preview');
    await expect(page.locator('#video')).toHaveAttribute('data-source', 'https://example.com/video.m3u8?token=a');
    expect(await page.evaluate(() => window.__hlsConstructed)).toBe(0);
    await page.locator('#video').dispatchEvent('loadedmetadata');
    await expect(page.locator('#play')).toBeVisible();
    await expect(page.locator('#status')).toHaveText('Tap Play to start the preview.');
    await page.reload();
    await expect(page.locator('#video')).toHaveAttribute('data-source', 'https://example.com/video.m3u8?token=a');
});

test('fetcher returns errors and DOM after network failure, accepts zero fill, and can run twice', async ({ page }) => {
    await page.goto('/options.html');
    await page.evaluate(() => {
        document.body.innerHTML = '<input id="value"><p id="result">Scraped</p>';
        window.fetch = async () => { throw new Error('Offline'); };
        window.__changes = 0;
        document.getElementById('value').addEventListener('input', () => window.__changes++);
    });
    const run = async () => {
        await page.evaluate(() => { document.LLmessage = { url: location.href, actions: { fill: ['#value', 0], element: '#result', waitFor: null }, xhr: [{ url: location.href }] }; });
        return page.evaluate(fetcher);
    };
    for (let i = 0; i < 2; i++) {
        const response = await run();
        expect(response.actions.err.join(' ')).toContain('Offline');
        expect(response.actions.err.join(' ')).toContain('waitFor:');
        expect(response.dom).toEqual(['<p id="result">Scraped</p>']);
        await expect(page.locator('#value')).toHaveValue('0');
    }
    expect(await page.evaluate(() => window.__changes)).toBe(2);
});
