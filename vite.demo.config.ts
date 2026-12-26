import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/*
 * Builds the static demo: the whole app, server logic included, as plain files
 * for any static host (GitHub Pages, a sub-folder, a sandboxed frame).
 *
 *   npm run dev:demo      try it on http://localhost:5174
 *   npm run build:demo    write it to dist-demo/
 *
 * VITE_DEMO_ROUTER picks where the demo keeps the current screen:
 *   hash    (default) after a "#" in the address, so links can be shared
 *   memory  nowhere visible, for hosts where a page may not change its address
 */

const here = import.meta.dirname;
const at = (path: string) => resolve(here, path);

const router = process.env.VITE_DEMO_ROUTER ?? 'hash';
if (router !== 'hash' && router !== 'memory') {
  throw new Error(`VITE_DEMO_ROUTER must be "hash" or "memory", got "${router}"`);
}

/** Every source file and sample photograph under a folder, in a stable order. Tests don't end up in the demo, so they don't count. */
function sourcesIn(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return entry.name === 'test' ? [] : sourcesIn(path);
      return /\.(ts|json|webp)$/.test(entry.name) ? [path] : [];
    });
}

/**
 * A short fingerprint of the server code and sample data. The demo stores its
 * database in the visitor's browser; a database saved by a build with another
 * fingerprint is discarded, so nobody is left with tables or samples that no
 * longer match the code.
 */
function dataVersion(): string {
  const hash = createHash('sha256');
  for (const file of [...sourcesIn(at('server')), ...sourcesIn(at('shared'))]) {
    hash.update(relative(here, file)).update('\0').update(readFileSync(file)).update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

/**
 * Where the built demo will be published, if the build was told (VITE_SITE_URL,
 * set by the publishing workflow). With it the page carries what chat apps and
 * social networks need to show a preview of a shared link; they want full
 * addresses, which a build that may be put anywhere cannot guess.
 */
const siteUrl = process.env.VITE_SITE_URL?.replace(/\/?$/, '/');

const linkPreview = (): Plugin => ({
  name: 'ots-link-preview',
  transformIndexHtml(html) {
    if (!siteUrl) return html;
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? 'OTS — On the Spot';
    const description = /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? '';
    const tags = [
      ['og:type', 'website'],
      ['og:title', title],
      ['og:description', description],
      ['og:url', siteUrl],
      ['og:image', `${siteUrl}preview.png`],
    ].map(([property, content]) => `    <meta property="${property}" content="${content}" />`);
    tags.push('    <meta name="twitter:card" content="summary_large_image" />');
    return html.replace('  </head>', `${tags.join('\n')}\n  </head>`);
  },
});

export default defineConfig({
  root: at('demo'),
  // Relative asset addresses, so the built folder works under any path.
  base: './',
  publicDir: at('public'),
  plugins: [react(), linkPreview()],
  define: {
    'import.meta.env.VITE_STATIC_DEMO': JSON.stringify('1'),
    'import.meta.env.VITE_DEMO_ROUTER': JSON.stringify(router),
    'import.meta.env.VITE_DEMO_DATA_VERSION': JSON.stringify(dataVersion()),
  },
  resolve: {
    // The server code is bundled as it is; only the Node-only modules it imports are swapped for browser stand-ins.
    alias: [
      { find: /^node:sqlite$/, replacement: at('demo/shims/sqlite.ts') },
      { find: /^node:crypto$/, replacement: at('demo/shims/crypto.ts') },
      { find: /^node:fs$/, replacement: at('demo/shims/fs.ts') },
      { find: /^node:path$/, replacement: at('demo/shims/path.ts') },
      { find: /^express$/, replacement: at('demo/shims/express.ts') },
    ],
  },
  server: {
    port: 5174,
    // The demo's own folder is the root, but most of what it runs lives next to it.
    fs: { allow: [here] },
  },
  build: {
    outDir: at('dist-demo'),
    emptyOutDir: true,
    sourcemap: false,
    // One script file, whatever the code imports lazily.
    rolldownOptions: { output: { codeSplitting: false } },
    // SQLite alone is over a megabyte of JavaScript; a size warning on every build helps nobody.
    chunkSizeWarningLimit: 4000,
  },
});
