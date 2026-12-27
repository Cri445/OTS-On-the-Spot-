#!/usr/bin/env node
/*
 * A very small static file server, for trying out a built demo and for the
 * browser checks. Node only, nothing to install.
 *
 *   node scripts/serve-static.cjs dist-demo 5180
 *
 * Every answer carries Access-Control-Allow-Origin: * (as GitHub Pages does),
 * so the page also loads inside a sandboxed frame, and is never cached, so a
 * rebuild shows up on the next reload. Leave the port out and the system picks
 * a free one. It listens on this machine only.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** The file a request path stands for, or null when it points outside the folder or at nothing. */
function fileFor(root, requestUrl) {
  let wanted;
  try {
    wanted = decodeURIComponent(new URL(requestUrl, 'http://localhost').pathname);
  } catch {
    return null;
  }
  const file = path.join(root, wanted);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  const found = fs.statSync(file, { throwIfNoEntry: false });
  if (found?.isDirectory()) {
    const index = path.join(file, 'index.html');
    return fs.existsSync(index) ? index : null;
  }
  return found?.isFile() ? file : null;
}

/**
 * Serve a folder. Resolves once it is listening, with the address to open
 * (ending in "/") and a function that stops it.
 */
function serve(folder, port = 0) {
  const root = path.resolve(folder);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    return Promise.reject(new Error(`${folder} is not a folder. Build it first.`));
  }
  const server = http.createServer((req, res) => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    const file = req.method === 'GET' || req.method === 'HEAD' ? fileFor(root, req.url) : null;
    if (!file) {
      res.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}/`,
        close: () =>
          new Promise((done) => {
            server.close(done);
            // Browsers keep connections open; do not wait for them.
            server.closeAllConnections();
          }),
      });
    });
  });
}

module.exports = { serve };

if (require.main === module) {
  const [folder, port] = process.argv.slice(2);
  if (!folder || (port !== undefined && !/^\d+$/.test(port))) {
    console.error('Usage: node scripts/serve-static.cjs <folder> [port]');
    process.exit(1);
  }
  serve(folder, port === undefined ? 0 : Number(port)).then(
    ({ url }) => console.log(`Serving ${folder} at ${url}  (Ctrl+C to stop)`),
    (err) => {
      console.error(String(err.message || err));
      process.exit(1);
    },
  );
}
