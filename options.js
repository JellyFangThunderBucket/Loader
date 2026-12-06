(async () => {
    const status = document.getElementById('status');
    if (LL.safari) {
        document.getElementById('folder-options').hidden = true;
        document.getElementById('safari-help').hidden = false;
        return;
    }
    const defaults = { btDlAllFolder: true, btDlFolder: false };
    try {
        const stored = await webext.storage.local.get(Object.keys(defaults));
        for (const [key, fallback] of Object.entries(defaults)) {
            const checkbox = document.getElementById(key);
            checkbox.checked = typeof stored[key] === 'boolean' ? stored[key] : fallback;
            checkbox.addEventListener('change', async () => {
                try {
                    await webext.storage.local.set({ [key]: checkbox.checked });
                    status.textContent = 'Settings saved.';
                } catch { status.textContent = 'Settings could not be saved. Please try again.'; }
            });
        }
    } catch { status.textContent = 'Settings could not be loaded. Please reload this page.'; }
})();
