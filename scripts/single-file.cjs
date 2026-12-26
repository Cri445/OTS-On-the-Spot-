#!/usr/bin/env node
/*
 * Packs a built static demo into ONE self-contained HTML file: styles, fonts,
 * scripts and icon all inside it. That file can be e-mailed, uploaded to any
 * host, or opened straight from disk with a double-click.
 *
 *   node scripts/single-file.cjs dist-demo dist-file/OTS.html
 */

const fs = require('node:fs');
const path = require('node:path');

const [fromDir, outFile] = process.argv.slice(2);
if (!fromDir || !outFile) {
  console.error('Usage: node scripts/single-file.cjs <built demo folder> <output.html>');
  process.exit(1);
}

const MIME = { '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const read = (file) => fs.readFileSync(path.join(fromDir, file));
const dataUrl = (file) => `data:${MIME[path.extname(file)] ?? 'application/octet-stream'};base64,${read(file).toString('base64')}`;

let html = read('index.html').toString();

// The stylesheet, with the font files it points to folded in.
html = html.replace(/<link rel="stylesheet"[^>]*href="\.\/([^"]+)"[^>]*>/, (_tag, file) => {
  const folder = path.dirname(file);
  const css = read(file)
    .toString()
    // Leave alone what is not a file: data already inside, web addresses, and "#" references into the page itself.
    .replace(/url\((['"]?)(?!data:|https?:|#)([^'")]+)\1\)/g, (_m, _q, ref) => `url(${dataUrl(path.join(folder, ref))})`);
  return `<style>${css}</style>`;
});

// The script. "</script" inside it would end the tag early, so it is written in a way the browser reads as plain text.
html = html.replace(/<script type="module"[^>]*src="\.\/([^"]+)"[^>]*><\/script>/, (_tag, file) => {
  const js = read(file).toString().replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  return `<script type="module">${js}</script>`;
});

html = html.replace(/href="\.\/favicon\.svg"/, () => `href="${dataUrl('favicon.svg')}"`);

if (/(src|href)="\.\//.test(html)) {
  console.error('Something in the page still points at a separate file:', html.match(/(src|href)="\.\/[^"]+"/g));
  process.exit(1);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, html);
console.log(`${outFile}: ${(html.length / 1024 / 1024).toFixed(2)} MB, self-contained`);
