import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Hub } from './hub';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const MEDIA_DIR = path.join(ROOT, 'media');
const DIST_DIR = path.join(ROOT, 'dist');
const PORT = Number(process.env.PORT ?? 8080);
const SERVE_STATIC = process.env.NODE_ENV === 'production' || process.env.SERVE_STATIC === '1';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.json': 'application/json',
};

/** Serve a file with HTTP Range support (needed for seeking in <video>). */
function serveFile(req: http.IncomingMessage, res: http.ServerResponse, filePath: string): void {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404).end('Not found');
      return;
    }
    const type = MIME[path.extname(filePath)] ?? 'application/octet-stream';
    const range = req.headers.range;
    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      let start = match?.[1] ? Number(match[1]) : 0;
      let end = match?.[2] ? Number(match[2]) : stat.size - 1;
      if (!match?.[1] && match?.[2]) {
        // suffix range: last N bytes
        start = Math.max(0, stat.size - Number(match[2]));
        end = stat.size - 1;
      }
      if (start >= stat.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
        return;
      }
      end = Math.min(end, stat.size - 1);
      res.writeHead(206, {
        'Content-Type': type,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

function safeJoin(base: string, urlPath: string): string | null {
  const resolved = path.normalize(path.join(base, decodeURIComponent(urlPath)));
  return resolved.startsWith(base) ? resolved : null;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname.startsWith('/media/')) {
    const file = safeJoin(MEDIA_DIR, url.pathname.slice('/media/'.length));
    if (!file) return void res.writeHead(400).end();
    return serveFile(req, res, file);
  }
  if (SERVE_STATIC) {
    // SPA fallback: /controller and /display both load index.html.
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = safeJoin(DIST_DIR, rel);
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return serveFile(req, res, file);
    return serveFile(req, res, path.join(DIST_DIR, 'index.html'));
  }
  res.writeHead(404).end('Not found (run the Vite dev server for the UI)');
});

const hub = new Hub();
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  ws.on('message', (data) => hub.handleMessage(ws, data.toString()));
  ws.on('pong', () => {
    const c = hub.getClient(ws);
    if (c) c.alive = true;
  });
  ws.on('close', () => hub.removeClient(ws));
  ws.on('error', () => hub.removeClient(ws));
});

setInterval(() => {
  hub.heartbeat();
}, 1000);

setInterval(() => hub.checkHeartbeats(), 5000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`sync server listening on http://0.0.0.0:${PORT} (ws path /ws)`);
});
