import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const target = process.argv[2];
if (target && !['safari', 'chrome'].includes(target)) throw new Error('Use safari or chrome.');
for (const browser of target ? [target] : ['chrome', 'safari']) {
    const out = resolve('dist', browser);
    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });
    const resources = [
        'compatibility.js', 'headers.js', 'background.js', 'extension.js', 'fetcher.js', 'fetcher-result.js',
        'options.html', 'options.js', 'player.html', 'player.js', 'mobile.css', 'icons', 'libs',
    ];
    for (const file of resources) await cp(file, resolve(out, file), { recursive: true });
    await mkdir(resolve(out, 'safari'), { recursive: true });
    for (const file of ['downloads.js', 'download.html', 'download.js']) await cp(`safari/${file}`, resolve(out, 'safari', file));
    const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
    if (browser === 'safari') {
        manifest.permissions = ['tabs', 'storage', 'scripting', 'declarativeNetRequestWithHostAccess'];
        // Manifest V3 backgrounds are nonpersistent by definition; Safari's
        // packager warns about the redundant MV2 persistent property.
        manifest.background = { scripts: ['compatibility.js', 'headers.js', 'safari/downloads.js', 'background.js'] };
        manifest.browser_specific_settings = { safari: { strict_min_version: '26.0' } };
        delete manifest.incognito;
        delete manifest.externally_connectable;
    }
    await writeFile(resolve(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`Built ${browser}: ${out}`);
}
