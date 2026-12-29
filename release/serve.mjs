// Mecam local server: serves the "app" folder next to this file on http://127.0.0.1:5175/ and opens the browser.
// No dependencies, nothing leaves this computer. The address never changes, so the browser keeps your own
// stickers and sounds between runs.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PORT = 5175;
const HOST = '127.0.0.1';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app');
const URL_ = `http://${HOST}:${PORT}/`;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.task': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

function openBrowser() {
  const cmd = process.platform === 'darwin' ? `open "${URL_}"` : process.platform === 'win32' ? `start "" "${URL_}"` : `xdg-open "${URL_}"`;
  exec(cmd, () => {});
}

const server = http.createServer((req, res) => {
  try {
    const u = new URL(req.url ?? '/', URL_);
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(ROOT, p));
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
    });
  } catch { res.writeHead(400); res.end(); }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    // already running (another Mecam window): just open it
    console.log(`Mecam is already running at ${URL_}`);
    openBrowser();
    setTimeout(() => process.exit(0), 500);
  } else { console.error(e); process.exit(1); }
});

server.listen(PORT, HOST, () => {
  console.log(`Mecam 已启动 / running: ${URL_}`);
  console.log('关掉这个窗口就会停止 / close this window to stop');
  openBrowser();
});
