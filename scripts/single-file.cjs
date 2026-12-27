#!/usr/bin/env node
/*
 * Packs a built static demo into ONE self-contained HTML file: styles, fonts,
 * scripts, icon and the data of the offline map all inside it. That file can
 * be e-mailed, uploaded to any host, or opened straight from disk with a
 * double-click.
 *
 *   node scripts/single-file.cjs dist-demo dist-file/OTS.html
 *
 * With --embed as a third argument the page is prepared for hosts that show it
 * inside a sandboxed frame: a short name as its title, a description for the
 * host's search, and no request to draw under the phone's status bar.
 */

const fs = require('node:fs');
const path = require('node:path');

const [fromDir, outFile, option] = process.argv.slice(2);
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
  const folder = path.dirname(file);
  const js = read(file)
    .toString()
    // Files the script would fetch from next to itself (the data of the offline map) go inside it, as text it can unpack without the network.
    .replace(/new URL\((["'`])([^"'`]+)\1,\s*import\.meta\.url\)\.href/g, (reference, _quote, ref) =>
      fs.existsSync(path.join(fromDir, folder, ref)) ? JSON.stringify(dataUrl(path.join(folder, ref))) : reference,
    )
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '<\\!--');
  return `<script type="module">${js}</script>`;
});

html = html.replace(/href="\.\/favicon\.svg"/, () => `href="${dataUrl('favicon.svg')}"`);

// A single file has no home-screen icon or install manifest to point at, so it does not claim to be installable either.
html = html.replace(/\s*<link rel="(apple-touch-icon|manifest)"[^>]*>/g, '').replace(/\s*<meta name="(apple-)?mobile-web-app-[a-z-]+"[^>]*>/g, '');

if (option === '--embed') {
  const about =
    'OTS (On the Spot) is a demo of an app where hosts pin activities such as parties, sports and game nights on a map and guests pay to join. ' +
    'Browse the map, open an activity, join it or party up with friends, or host your own; a demo guide lets you become a guest, a host or a 16-year-old at an 18+ door. ' +
    'Light cards on a deep blue galaxy that fades from baby blue into the darkest navy, with photos of venues. Everything is simulated and stays in the browser.';
  html = html
    .replace(/<title>[^<]*<\/title>/, `<title>OTS On the Spot</title>\n    <meta name="claude:search" content="${about}" />`)
    .replace(', viewport-fit=cover', '')
    .replace(/^<!doctype html>/i, '<!DOCTYPE html>');
}

if (/(src|href)="\.\//.test(html)) {
  console.error('Something in the page still points at a separate file:', html.match(/(src|href)="\.\/[^"]+"/g));
  process.exit(1);
}
// The same for what the script would fetch: every file of the built folder has to be inside the page by now.
const assets = path.join(fromDir, 'assets');
const left = (fs.existsSync(assets) ? fs.readdirSync(assets) : []).filter((file) => !/\.(js|css)$/.test(file) && html.includes(file));
if (left.length) {
  console.error('The script in the page still points at separate files:', left);
  process.exit(1);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, html);
console.log(`${outFile}: ${(html.length / 1024 / 1024).toFixed(2)} MB, self-contained`);
