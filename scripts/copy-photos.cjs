#!/usr/bin/env node
// Part of `npm run build`: puts the sample photographs next to the bundled
// server, which is where server/art/photo-files.ts looks for them.
const { cpSync, rmSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const to = join(root, 'dist-server', 'photos');
rmSync(to, { recursive: true, force: true });
cpSync(join(root, 'server', 'art', 'photos'), to, { recursive: true, filter: (file) => !file.endsWith('.md') });
