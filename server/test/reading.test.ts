import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

/*
 * What the stylesheets promise about reading, worked out from their own numbers: the size of the page's triangles
 * on every width of window, the two colours of the keyboard's ring, the words on what cannot be pressed, and
 * what is left of the screen on paper. How it all looks in a browser is for scripts/ui-check.cjs; this is the
 * arithmetic, which needs no browser.
 */

const styles = readFileSync(new URL('../../src/styles.css', import.meta.url), 'utf8');
const halftone = readFileSync(new URL('../../src/halftone.css', import.meta.url), 'utf8');

type Colour = [number, number, number];

const WHITE: Colour = [255, 255, 255];

function colour(hex: string): Colour {
  const digits = hex.replace('#', '');
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join('') : digits;
  assert.match(full, /^[0-9a-f]{6}$/i, `"${hex}" is not a colour written as six digits`);
  return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as Colour;
}

const linear = (channel: number): number => (channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: Colour): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/** How far apart two colours are for the eye, as the accessibility guidelines count it: from 1 to 21. */
function contrast(a: Colour, b: Colour): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** A colour seen through: `share` of it over what lies behind. */
const through = (top: Colour, share: number, behind: Colour): Colour => top.map((channel, c) => Math.round(channel * share + behind[c] * (1 - share))) as Colour;

/** The declarations of the first rule with exactly this selector, outside any media query. */
function rule(selector: string): string {
  const at = styles.indexOf(`\n${selector} {\n`);
  assert.ok(at >= 0, `the stylesheet has no rule "${selector}"`);
  return styles.slice(at, styles.indexOf('\n}\n', at));
}

function value(declarations: string, property: string): string {
  const found = new RegExp(`\\n\\s*${property}:\\s*([^;]+);`).exec(declarations);
  assert.ok(found, `no "${property}" in:${declarations}`);
  return found[1].trim();
}

/** A variable of the stylesheet's first block, by its name. */
const variable = (name: string): string => value(rule(':root'), name);

test('contrast is counted as the guidelines count it', () => {
  assert.equal(contrast([0, 0, 0], WHITE), 21);
  assert.equal(contrast(WHITE, WHITE), 1);
  // The worked example everybody knows: mid grey #777 just misses 4.5 to 1 on white.
  assert.equal(Math.round(contrast(colour('#777777'), WHITE) * 100) / 100, 4.48);
  assert.deepEqual(through([0, 0, 0], 0.5, WHITE), [128, 128, 128]);
});

test('the triangles of the page stay between 35 and 52 pixels wide on every window up to a 4K monitor', () => {
  // Every strip is so many triangles wide, each 52 of its own units; the stylesheet says up to which width a strip is used.
  const columns = (rule: string): number => {
    const width = /--tri-page-img: url\("data:image\/svg\+xml,%3Csvg[^"]*? width='(\d+)'/.exec(rule);
    assert.ok(width, 'a strip for the page with its width');
    assert.equal(Number(width[1]) % 52, 0);
    return Number(width[1]) / 52;
  };
  const strips = [...halftone.matchAll(/@media \(max-width: (\d+)px\) \{\s*:root \{([\s\S]*?)\n {2}\}/g)].map((found) => ({ upTo: Number(found[1]), columns: columns(found[2]) }));
  strips.push({ upTo: Infinity, columns: columns(halftone.slice(0, halftone.indexOf('@media'))) });
  strips.sort((a, b) => a.upTo - b.upTo);
  assert.ok(strips.length >= 8, `a strip for each of eight widths of window, found ${strips.length}`);
  for (let window = 320; window <= 3840; window += 1) {
    const strip = strips.find((s) => window <= s.upTo);
    assert.ok(strip);
    const wide = window / strip.columns;
    assert.ok(wide >= 35 && wide <= 52, `on a window ${window} px wide a triangle is ${wide.toFixed(1)} px wide (${strip.columns} across)`);
  }
  // A wider strip never has fewer triangles, and never so many more that they shrink by half at once.
  for (const [i, strip] of strips.entries()) {
    if (i > 0) assert.ok(strip.columns > strips[i - 1].columns && strip.columns <= strips[i - 1].columns * 1.5, `${strips[i - 1].columns} triangles across, then ${strip.columns}`);
  }
});

test('the strips of triangles cost no more than they were weighed at', () => {
  // 67 kB as written, of which the browser is sent some 18 kB. The widest strip is a sixth of it; a strip like it
  // with four rows of triangles instead of two would put the file past this.
  assert.ok(halftone.length < 70_000, `src/halftone.css has grown to ${halftone.length} bytes`);
});

test('the keyboard ring is a dark line with white to stand on, whatever is behind it', () => {
  const line = colour(variable('--focus-line'));
  const halo = colour(variable('--focus-halo'));
  assert.ok(contrast(line, halo) >= 15, `the line has ${contrast(line, halo).toFixed(1)} to 1 on its halo`);
  // Against any ground at all one of the two stands out by 4 to 1 or more: the worst ground is the one exactly between them.
  const worst = Math.sqrt((luminance(halo) + 0.05) * (luminance(line) + 0.05)) - 0.05;
  assert.ok((luminance(halo) + 0.05) / (worst + 0.05) >= 4, 'on the ground between the two, neither stands out');
  // The line is drawn as an outline and the halo as a shadow that insists: other rules set shadows of their own.
  const ring = rule(":focus-visible:not([role='dialog'], .leaflet-marker-icon, .globe, .globe *)");
  assert.equal(value(ring, 'outline'), '2px solid var(--focus-line)');
  assert.equal(value(ring, 'outline-offset'), '2px');
  assert.equal(value(ring, 'box-shadow'), '0 0 0 6px var(--focus-halo) !important');
  // Nothing takes the outline away any more except to draw the ring somewhere else (a pill around its field, a frame over its map).
  const bare = [...styles.matchAll(/\n([^\n{}]+) \{\n(?:[^}]*\n)?\s*outline: none;/g)].map((found) => found[1].trim());
  // (A dialog holds the keyboard as a whole when it opens, and shows no ring for that: a sheet, and the list of a
  // group of places on the map, which is a dialog of its own beside its mark.)
  for (const selector of bare) assert.match(selector, /focus|^\.modal$|^\.pin-list$/, `"${selector}" takes the keyboard's ring away for good`);
});

test('words on what cannot be pressed keep 4.5 to 1', () => {
  // A filled button lays its fade down and is a pale pill with slate words.
  const filled = rule('.btn.btn--primary:disabled,\n.btn.btn--dangerfill:disabled');
  assert.equal(value(filled, 'opacity'), '1');
  const pill = colour(value(filled, 'background'));
  const words = colour(value(filled, 'color'));
  assert.ok(contrast(words, pill) >= 4.5, `the words have ${contrast(words, pill).toFixed(2)} to 1 on the pill`);
  // It must not pass for the buttons that can be pressed: those are dark with white words, or white with dark ones.
  assert.ok(contrast(pill, WHITE) > 1.15 && contrast(pill, colour(variable('--royal'))) > 4, 'the pill is neither a white button nor a filled one');
  // Everything else is dimmed: its dark words, seen through on white, still read.
  const ink = colour(variable('--ink'));
  for (const selector of ['.btn:disabled', '.chip:disabled', '.payoption:disabled', '.choice:disabled']) {
    const share = Number(value(rule(selector), 'opacity'));
    const seen = contrast(through(ink, share, WHITE), WHITE);
    assert.ok(seen >= 4.5, `"${selector}" leaves its words ${seen.toFixed(2)} to 1`);
    assert.ok(share <= 0.7, `"${selector}" at ${share} no longer looks set aside`);
  }
});

test('the glow of the bars lies behind the page, not on its words', () => {
  // A bar's own shadow falls on whatever scrolls under its edge. Each keeps only the hairline inside itself;
  // the glow is a layer of the shell behind the page.
  const onlyInside = (shadow: string): boolean => /^inset [^,]+$/.test(shadow.replace(/rgba?\([^)]*\)/g, 'colour'));
  const top = value(rule('.topbar'), 'box-shadow');
  assert.ok(onlyInside(top), `the top bar's shadow is "${top}"`);
  const tab = /\n {2}\.tabbar \{[^}]*?box-shadow: ([^;]+);/.exec(styles);
  assert.ok(tab && onlyInside(tab[1]), `the tab bar's shadow is "${tab?.[1]}"`);
  const glow = rule('.shell::before,\n.shell::after');
  assert.equal(value(glow, 'z-index'), '-1');
  assert.equal(value(glow, 'pointer-events'), 'none');
});

test('on paper nothing counts on a background', () => {
  const paper = styles.slice(styles.indexOf('@media print {'), styles.indexOf('@media (forced-colors: active)'));
  assert.ok(paper.length > 1000, 'a stylesheet for paper');
  // The page as a whole is never told to print its backgrounds: that was the galaxy on paper.
  assert.ok(!/\n:root \{[^}]*print-color-adjust/.test(styles), 'the whole page asks for its backgrounds on paper');
  for (const gone of ['body::before', '.topbar', '.tabbar', '.toasts', '.btn', '.search']) assert.match(paper, new RegExp(`\\n {2}${gone.replace('.', '\\.')},?\\n`), `"${gone}" is still on the sheet`);
  // The words of the page itself are the dark ones of a light surface, and dark enough on white.
  for (const name of ['--text', '--text-soft']) assert.match(paper, new RegExp(`${name}: var\\(--ink(-soft)?\\);`));
  for (const name of ['--ink', '--ink-soft', '--muted']) assert.ok(contrast(colour(variable(name)), WHITE) >= 4.5, `${name} on white`);
  const muted = /--text-muted: (#[0-9a-f]{6});/.exec(paper);
  assert.ok(muted && contrast(colour(muted[1]), WHITE) >= 7, 'small print on paper');
});

test('in forced colours no picture lies behind text, and the ring is a line of the reader\'s own colour', () => {
  const forced = styles.slice(styles.indexOf('@media (forced-colors: active)'));
  assert.match(forced, /background-image: none !important;/);
  assert.match(forced, /outline: 3px solid Highlight;/);
  // No colour of the app's own is set there: only the names of the reader's colours.
  const own = [...forced.matchAll(/#[0-9a-f]{3,8}\b|rgba?\(/gi)].map((found) => found[0]);
  assert.deepEqual(own, [], 'colours of the app in the forced-colours rules');
});

test('every colour, fade and measure the stylesheets name is worn by something', () => {
  // Two were once defined and worn by nothing (--azure and --grad-brand): a name like that is a promise nobody keeps.
  const folder = new URL('../../src/', import.meta.url);
  const files = (readdirSync(folder, { recursive: true }) as string[]).filter((name) => /\.(css|tsx?)$/.test(name));
  const sources = files.map((name) => readFileSync(new URL(name, folder), 'utf8'));
  const sheets = sources.filter((_, i) => files[i].endsWith('.css')).join('\n');
  const named = new Set([...sheets.matchAll(/(?:^|[;{\s])(--[a-z][a-z0-9-]*)\s*:/g)].map((found) => found[1]));
  assert.ok(named.size >= 60, `the stylesheets name ${named.size} variables`);
  const worn = sources.join('\n');
  const idle = [...named].filter((name) => !worn.includes(`var(${name})`) && !worn.includes(`var(${name},`));
  assert.deepEqual(idle, [], 'variables that are defined and used nowhere');
});
