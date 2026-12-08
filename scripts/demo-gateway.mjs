#!/usr/bin/env node
// SLUH demo gateway: gives the web app and the helper cabinet each ONE address that also reaches the
// SLUH server, so a single HTTPS tunnel (or reverse proxy) per app is enough for an iPhone.
//
//   :8787  web app SLUH        (mobile/dist-web)  + /api/* -> SLUH server (REST and WebSocket)
//   :8788  helper cabinet      (admin/dist)       + /api/* -> SLUH server, /config.js -> { apiUrl: <origin>/api }
//
//   node scripts/demo-gateway.mjs [--api http://127.0.0.1:8000] [--app-port 8787] [--cabinet-port 8788]
//
// No dependencies (Node 18+). Listens on 127.0.0.1 by default: put cloudflared / Caddy / nginx with a
// certificate in front of it (scripts/iphone-demo.ps1 does this). iPhone Safari allows geolocation,
// microphone and "Add to Home Screen" with a service worker only over HTTPS.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const API = new URL(args.api ?? process.env.SLUH_API_URL ?? 'http://127.0.0.1:8000');
const HOST = args.host ?? '127.0.0.1';
const APPS = [
  { name: 'web app', dir: path.resolve(args.app ?? path.join(ROOT, 'mobile', 'dist-web')), port: Number(args['app-port'] ?? 8787), cabinet: false },
  { name: 'cabinet', dir: path.resolve(args.cabinet ?? path.join(ROOT, 'admin', 'dist')), port: Number(args['cabinet-port'] ?? 8788), cabinet: true },
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function proxyHttp(req, res) {
  const upstreamPath = req.url.replace(/^\/api/, '') || '/';
  const headers = {
    ...req.headers,
    host: API.host,
    'x-forwarded-for': req.socket.remoteAddress ?? '',
    'x-forwarded-host': req.headers.host ?? '',
    'x-forwarded-proto': req.headers['x-forwarded-proto'] ?? 'http',
  };
  const up = http.request({ hostname: API.hostname, port: API.port || 80, method: req.method, path: upstreamPath, headers }, (ur) => {
    res.writeHead(ur.statusCode ?? 502, ur.headers);
    ur.pipe(res);
  });
  up.on('error', () => {
    if (!res.headersSent)
      sendJson(res, 502, { error: { code: 'server_unreachable', message: 'Сервер SLUH не запущен или недоступен для шлюза.', details: {} } });
    else res.destroy();
  });
  req.pipe(up);
}

function proxyUpgrade(req, socket, head) {
  if (!req.url.startsWith('/api/')) return socket.destroy();
  const upstream = net.connect(Number(API.port || 80), API.hostname, () => {
    const lines = [`${req.method} ${req.url.replace(/^\/api/, '')} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      lines.push(`${name}: ${name.toLowerCase() === 'host' ? API.host : req.rawHeaders[i + 1]}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

function serveFile(res, file, method) {
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file);
  // HTML, the service worker and the manifest must never be stale; hashed bundles may be cached.
  const fresh = ext === '.html' || base === 'sw.js' || ext === '.webmanifest' || base === 'config.js';
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': fresh ? 'no-cache' : 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  });
  if (method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function serveStatic(app, req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://gateway').pathname);
  } catch {
    return sendJson(res, 400, { error: { code: 'bad_url', message: 'Некорректный адрес', details: {} } });
  }
  if (app.cabinet && pathname === '/config.js') {
    // The cabinet reads its server address at runtime: the page's own origin + /api.
    res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' });
    return res.end("window.SLUH_CONFIG = { apiUrl: window.location.origin + '/api' };\n");
  }
  const file = path.join(app.dir, path.normalize(pathname));
  if (file !== app.dir && !file.startsWith(app.dir + path.sep)) return sendJson(res, 403, { error: { code: 'forbidden', message: 'Запрещено', details: {} } });
  fs.stat(file, (err, st) => {
    if (!err && st.isFile()) return serveFile(res, file, req.method);
    // Single-page apps: every unknown path without an extension gets index.html.
    if (!path.extname(pathname)) return serveFile(res, path.join(app.dir, 'index.html'), req.method);
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });
}

for (const app of APPS) {
  if (!fs.existsSync(path.join(app.dir, 'index.html'))) {
    console.error(`[gateway] ${app.name}: нет сборки в ${app.dir} (index.html не найден). Соберите её: scripts/iphone-demo.ps1 -Build`);
    process.exit(1);
  }
  const server = http.createServer((req, res) => {
    if (req.url === '/api' || req.url.startsWith('/api/')) return proxyHttp(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: { code: 'method', message: 'Метод не поддерживается', details: {} } });
    serveStatic(app, req, res);
  });
  server.on('upgrade', proxyUpgrade);
  server.listen(app.port, HOST, () => console.log(`[gateway] ${app.name}: http://${HOST}:${app.port}  (/api -> ${API.origin})`));
}
