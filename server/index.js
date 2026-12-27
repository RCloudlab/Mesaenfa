// Servidor local del punto de venta. Sin dependencias: `npm start` y listo.
// En la nube el reloj del servidor es UTC: tickets y corte van en hora de Mexico.
// Para otra zona, definir la variable TZ (por ejemplo America/Tijuana).
if (process.env.RAILWAY_ENVIRONMENT && !process.env.TZ) process.env.TZ = 'America/Mexico_City';

const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { handleApi } = require('./api');
const { isHttps } = require('./auth');
require('./backup').start();

const PORT = Number(process.env.PORT) || 8080;
const PUBLIC = path.join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end(); return; }
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC, path.normalize(rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('No encontrado'); return; }
    // Internet lento: si el telefono ya tiene el archivo, solo se contesta "sin cambios";
    // y si no, el texto viaja comprimido.
    const ext = path.extname(file);
    const etag = '"' + crypto.createHash('sha1').update(data).digest('hex').slice(0, 20) + '"';
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.woff2' ? 'public, max-age=31536000' : 'no-cache',
      ETag: etag,
      Vary: 'Accept-Encoding',
    };
    if (String(req.headers['if-none-match'] || '').includes(etag)) { res.writeHead(304, headers); res.end(); return; }
    let body = data;
    if (/^\.(html|js|css|svg|json|webmanifest)$/.test(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      body = zlib.gzipSync(data);
      headers['Content-Encoding'] = 'gzip';
    }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  });
}

const server = http.createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  let url;
  try { url = new URL(req.url, 'http://local'); } catch { res.writeHead(400); res.end(); return; }
  if (url.pathname.startsWith('/api/')) handleApi(req, res, url);
  else serveStatic(req, res, url);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('Mesaenfa encendido en el puerto ' + PORT + '. En red local se abre desde:');
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) console.log(`  http://${ni.address}:${PORT}`);
    }
  }
  console.log(`  http://localhost:${PORT}  (en esta computadora)`);
});
