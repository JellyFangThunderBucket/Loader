import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
const root = resolve('.');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const file = resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(root + sep) || url.pathname.split('/').some(part => part.startsWith('.')) || url.pathname.includes('node_modules')) {
        res.writeHead(403).end(); return;
    }
    try {
        res.writeHead(200, { 'Content-Type': types[extname(file)] || 'text/plain' });
        res.end(await readFile(file));
    } catch { res.writeHead(404).end(); }
}).listen(3100, '127.0.0.1');
