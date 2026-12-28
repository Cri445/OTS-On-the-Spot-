import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TileHealth } from '../../src/lib/tile-health';

/*
 * The rule for giving up on real map tiles, and for taking them back, tried
 * on the sequences of arrivals and failures a map really sees. "L" is a tile
 * that loaded, "F" one that failed.
 */

/** Feed a sequence to a fresh count. Answers the position at which it said to give up, or -1 if it never did. */
function givesUpAt(sequence: string, health = new TileHealth()): number {
  for (const [at, what] of [...sequence].entries()) {
    if (what === 'L') health.tileLoaded();
    else if (health.tileFailed()) return at;
  }
  return -1;
}

/** How a count judges a move whose tiles were answered in this order, if it did not give up on the way. */
function settles(sequence: string, health = new TileHealth()): string {
  return givesUpAt(sequence, health) >= 0 ? 'gave up on the way' : health.settled();
}

test('map tiles: one tile that fails is a hiccup, wherever it comes', () => {
  assert.equal(givesUpAt('F'), -1);
  assert.equal(settles(`F${'L'.repeat(19)}`), 'patchy', 'the first tile fails, the rest arrive');
  assert.equal(settles(`${'L'.repeat(10)}F${'L'.repeat(9)}`), 'patchy');
  assert.equal(settles(`${'L'.repeat(19)}F`), 'patchy');
  // Two that are not in a row, among many that arrive, are two hiccups.
  assert.equal(settles('LLLFLLLLLLLFLLLLLLLL'), 'patchy');
});

test('map tiles: with no tile there yet, two failures in a row mean the tile server is out of reach', () => {
  assert.equal(givesUpAt('FF'), 1);
  assert.equal(givesUpAt('F'.repeat(20)), 1);
});

test('map tiles: after tiles have arrived it takes three in a row, and an arrival in between starts the count again', () => {
  assert.equal(givesUpAt('LFF'), -1);
  assert.equal(givesUpAt('LFFF'), 3);
  assert.equal(givesUpAt('LFFLFFLFF'), -1);
  assert.equal(givesUpAt('LFFLFFF'), 6);
  // A browser that still had the first tile, and nothing else.
  assert.equal(givesUpAt(`L${'F'.repeat(19)}`), 3);
  // The network goes away in the middle of a visit: the count carries over from one move to the next.
  const health = new TileHealth();
  assert.equal(settles('L'.repeat(20), health), 'whole');
  assert.equal(givesUpAt('F', health), -1);
  assert.equal(health.settled(), 'patchy');
  assert.equal(givesUpAt('FF', health), 1);
});

test('map tiles: arrivals and failures mixed so that no three fail in a row still lose the map when half the move is missing', () => {
  assert.equal(settles('LFLFLFLFLF'), 'lost');
  assert.equal(settles('LFFLFFLFFL'), 'lost');
  assert.equal(settles('LLFLLFLLFL'), 'patchy', 'a third missing is a poor map, but a map');
  // A small move that asks for two tiles and gets neither.
  const health = new TileHealth();
  assert.equal(settles('L'.repeat(12), health), 'whole');
  assert.equal(settles('FF', health), 'lost');
});

test('map tiles: only a view with every tile in it counts as whole, and each move is judged on its own', () => {
  const health = new TileHealth();
  assert.equal(health.settled(), 'patchy', 'nothing asked for, nothing shown');
  assert.equal(settles('LLLL', health), 'whole');
  assert.equal(settles('LLLF', health), 'patchy');
  assert.equal(settles('LLLL', health), 'whole', 'the failure of the move before is not held against this one');
});

test('map tiles: a tile that is never answered counts as one that failed, so one of them alone is a hiccup', () => {
  // Nineteen arrive, nothing is ever heard of the twentieth.
  const health = new TileHealth();
  assert.equal(givesUpAt('L'.repeat(19), health), -1);
  assert.equal(health.tilesSilent(1), false);
  assert.equal(health.settled(), 'patchy', 'a map with one hole in it, as after one tile that failed');
  // Nothing is awaited any more: no tiles, no verdict.
  assert.equal(health.tilesSilent(0), false);

  // A tile server that says nothing at all, from the start and in the middle of a visit.
  assert.equal(new TileHealth().tilesSilent(1), false);
  assert.equal(new TileHealth().tilesSilent(2), true);
  assert.equal(new TileHealth().tilesSilent(20), true);
  const visit = new TileHealth();
  assert.equal(settles('L'.repeat(20), visit), 'whole');
  assert.equal(visit.tilesSilent(2), false);
  assert.equal(visit.settled(), 'lost', 'a small move that asked for two tiles and heard of neither');
  assert.equal(settles('L'.repeat(20), visit), 'whole');
  assert.equal(visit.tilesSilent(3), true);

  // Silent tiles and failed ones add up, and an arrival in between starts the count again.
  const mixed = new TileHealth();
  assert.equal(givesUpAt('LLF', mixed), -1);
  assert.equal(mixed.tilesSilent(1), false);
  assert.equal(mixed.tilesSilent(1), true);
  const broken = new TileHealth();
  assert.equal(givesUpAt('LLF', broken), -1);
  assert.equal(broken.tilesSilent(1), false);
  assert.equal(givesUpAt('LFF', broken), -1);
});
