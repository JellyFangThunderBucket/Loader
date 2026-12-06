const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
    testDir: './tests/browser',
    timeout: 20000,
    fullyParallel: true,
    workers: 3,
    reporter: 'list',
    use: { baseURL: 'http://127.0.0.1:3100', trace: 'retain-on-failure' },
    projects: [
        { name: 'iphone-17', use: { browserName: 'webkit', viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
        { name: 'iphone-landscape', use: { browserName: 'webkit', viewport: { width: 874, height: 402 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
        { name: 'small-iphone', use: { browserName: 'webkit', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true } },
        { name: 'chromium', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
    ],
    webServer: { command: 'node scripts/test-server.mjs', url: 'http://127.0.0.1:3100/options.html', reuseExistingServer: !process.env.CI },
});
