'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { getConfig } = require('./src/config');
const { initDb } = require('./src/db');
const { handleApi } = require('./src/routes');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function createAppServer(options = {}) {
  const config = { ...getConfig(), ...options };
  const db = options.db || initDb(config.dbPath);
  const publicDir = path.resolve(__dirname, 'public');

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      return handleApi(db, req, res, urlObj, config);
    }

    const relPath = urlObj.pathname === '/' ? 'index.html' : urlObj.pathname.replace(/^\/+/, '');
    const safePath = path.resolve(publicDir, relPath);
    if (!safePath.startsWith(publicDir + path.sep) && safePath !== path.join(publicDir, 'index.html')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }

    let filePath = safePath;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(publicDir, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  return { server, db, config };
}

function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}/?entry=qr`);
      }
    }
  }
  return urls;
}

if (require.main === module) {
  const { server, config } = createAppServer();
  server.listen(config.port, config.host, () => {
    console.log(`ScanIn MVP server beží:`);
    console.log(`  Lokálne:   http://localhost:${config.port}/`);
    console.log(`  QR vstup:  http://localhost:${config.port}/?entry=qr`);
    for (const lan of getLanUrls(config.port)) {
      console.log(`  V sieti:   ${lan}`);
    }
    console.log(`  Guest mode: ${config.allowGuestMode ? 'ON' : 'OFF'}`);
    console.log(`  Google ID:  ${config.googleClientId ? 'SET' : 'NOT SET'}`);
  });
}

module.exports = { createAppServer };
