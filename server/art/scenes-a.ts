import { C, H, W, frame, gradient, n, rng } from './kit';

// The evening and indoor venue pictures for demo mode: flat poster-style
// scenes, each built from a handful of shapes. The subject of every scene sits
// in the middle of the canvas because the same picture is cropped to a wide
// header, a gallery card and a small square thumbnail.

// --- Small drawing helpers ---------------------------------------------------

const op = (value: number): string => ` opacity="${value}"`;

/** Path data with every number rounded, so the SVG text stays short. */
const d = (parts: TemplateStringsArray, ...values: number[]): string =>
  String.raw({ raw: parts }, ...values.map(n));

const pick = <T>(list: readonly T[], i: number): T => list[i % list.length] as T;

function rect(x: number, y: number, w: number, h: number, fill: string, r = 0, extra = ''): string {
  const corner = r ? ` rx="${n(r)}"` : '';
  return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"${corner} fill="${fill}"${extra}/>`;
}

function dot(cx: number, cy: number, r: number, fill: string, extra = ''): string {
  return `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}" fill="${fill}"${extra}/>`;
}

function oval(cx: number, cy: number, rx: number, ry: number, fill: string, extra = ''): string {
  return `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}" fill="${fill}"${extra}/>`;
}

function shape(path: string, fill: string, extra = ''): string {
  return `<path d="${path}" fill="${fill}"${extra}/>`;
}

/** An open line with round ends: strings, stands, cables — and limbs, which are just thick lines. */
function line(path: string, colour: string, width: number, extra = ''): string {
  return `<path d="${path}" fill="none" stroke="${colour}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
}

function turn(deg: number, cx: number, cy: number, body: string): string {
  return `<g transform="rotate(${deg} ${n(cx)} ${n(cy)})">${body}</g>`;
}

/** Path data for a plain box, so many boxes (windows, towers) can share one path. */
const box = (x: number, y: number, w: number, h: number): string => d`M${x} ${y}h${w}v${h}h${-w}z`;

/** Path data for a full circle, for the same reason. */
const ring = (x: number, y: number, r: number): string =>
  d`M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** A scattering of stars over the top of a night sky. */
function stars(count: number, depth: number, seed: number): string {
  const r = rng(seed);
  let path = '';
  for (let i = 0; i < count; i++) path += ring(r() * W, r() * depth, 2 + r() * 2.5);
  return shape(path, C.cream, op(0.75));
}

/** A faceless standing figure with its feet at (x, y): a round head on a rounded body. */
function person(x: number, y: number, h: number, body: string, head: string): string {
  const w = h * 0.17;
  return (
    shape(d`M${x - w} ${y}V${y - h * 0.75 + w}a${w} ${w} 0 0 1 ${2 * w} 0V${y}Z`, body) +
    dot(x, y - h * 0.88, h * 0.12, head)
  );
}

/** An arm thrown up in the air for a person(); side is -1 for their left, 1 for their right. */
function armUp(x: number, y: number, h: number, side: number, sleeve: string): string {
  return line(d`M${x + side * h * 0.12} ${y - h * 0.66}L${x + side * h * 0.3} ${y - h * 0.98}`, sleeve, h * 0.09);
}

/** A bent arm holding a cup, for a person(). */
function drink(x: number, y: number, h: number, side: number, sleeve: string): string {
  const hx = x + side * h * 0.29;
  const hy = y - h * 0.6;
  return (
    line(d`M${x + side * h * 0.12} ${y - h * 0.5}L${hx} ${hy}`, sleeve, h * 0.085) +
    rect(hx - h * 0.04, hy - h * 0.14, h * 0.08, h * 0.12, C.spot, 3)
  );
}

// --- Lively: violet, night and yellow ----------------------------------------

function rooftopParty(): string {
  const r = rng(7);
  let far = '';
  let near = '';
  let lit = '';
  for (let x = -20; x < W; ) {
    const w = 70 + r() * 70;
    const h = 190 + r() * 200;
    far += box(x, 600 - h, w, h);
    x += w + 4;
  }
  for (let x = -30; x < W; ) {
    const w = 100 + r() * 80;
    const h = 90 + r() * 150;
    near += box(x, 600 - h, w, h);
    for (let wx = x + 18; wx < x + w - 26; wx += 30) {
      for (let wy = 618 - h; wy < 530; wy += 34) if (r() < 0.22) lit += box(wx, wy, 14, 18);
    }
    x += w + 6;
  }
  let s = rect(0, 0, W, 620, 'url(#rp-sky)') + stars(14, 280, 3) + dot(840, 150, 54, C.cream);
  s += shape(far, C.lively, op(0.5)) + shape(near, C.night) + shape(lit, C.spot);

  // The roof: a low wall at the back, the deck in front.
  s += rect(0, 548, W, 70, C.ink) + rect(0, 540, W, 14, C.lively) + rect(0, 610, W, 190, C.inkSoft);

  // String lights between two poles.
  s += rect(210, 110, 10, 510, C.ink, 5) + rect(980, 110, 10, 510, C.ink, 5);
  s += line('M215 116Q600 300 985 116M215 116Q110 150-10 50M985 116Q1090 150 1210 50', C.cream, 3, op(0.5));
  for (let i = 1; i < 12; i++) {
    const t = i / 12;
    s += dot(215 + 770 * t, 128 + 368 * t * (1 - t), 9, pick([C.spot, C.cream, C.blush], i));
  }

  // The DJ behind a small table.
  s += person(600, 600, 200, C.livelyLight, C.sand);
  s += line('M573 424a27 27 0 0 1 54 0', C.ink, 7) + dot(573, 428, 10, C.ink) + dot(627, 428, 10, C.ink);
  s += rect(566, 480, 68, 36, C.ink, 5) + dot(600, 497, 6, C.spot);
  s += rect(500, 520, 200, 110, C.lively, 8) + rect(488, 508, 224, 22, C.livelyLight, 8);
  [30, 52, 38, 60, 26].forEach((h, i) => {
    s += rect(541 + i * 26, 608 - h, 14, h, C.spot, 4);
  });

  // Guests: two toasting on the left, two chatting on the right.
  s += person(298, 722, 250, C.blush, C.woodDeep) + drink(298, 722, 250, 1, C.blush);
  s += person(452, 706, 232, C.cream, C.wood) + drink(452, 706, 232, -1, C.cream);
  s += person(778, 706, 232, C.spot, C.woodDeep) + drink(778, 706, 232, -1, C.spot);
  s += person(888, 724, 252, C.livelyLight, C.sand) + drink(888, 724, 252, 1, C.livelyLight);
  return frame(s, C.night, gradient('rp-sky', C.night, C.lively));
}

function technoCourtyard(): string {
  const r = rng(23);
  let s = rect(0, 0, W, 640, 'url(#tc-sky)') + stars(8, 180, 5) + rect(250, 230, 700, 410, C.night);

  // Light beams fan out from behind the decks.
  const edge = (deg: number): string => {
    const a = (deg * Math.PI) / 180;
    return d`L${600 + 900 * Math.sin(a)} ${470 - 900 * Math.cos(a)}`;
  };
  const beam = (deg: number, half: number, fill: string, strength: number): string =>
    shape(`M600 470${edge(deg - half)}${edge(deg + half)}Z`, fill, op(strength));
  s += beam(-47, 9, C.lively, 0.7) + beam(47, 9, C.lively, 0.7) + beam(0, 7, C.livelyLight, 0.45);
  s += beam(-23, 3.5, C.spot, 0.85) + beam(23, 3.5, C.spot, 0.85);

  // The courtyard walls on either side, a few windows still lit.
  s += shape(box(-10, 96, 300, 560) + box(910, 128, 300, 530), C.ink);
  let lit = '';
  for (const x of [36, 128, 1010, 1102]) {
    for (let y = 170; y < 520; y += 92) if (r() < 0.45) lit += box(x, y, 46, 58);
  }
  s += shape(lit, C.spot, op(0.9));

  // The DJ, the booth and a speaker stack on each side.
  s += person(600, 600, 210, C.livelyLight, C.sand) + armUp(600, 600, 210, 1, C.livelyLight);
  s += rect(480, 500, 240, 140, C.ink, 10) + rect(468, 490, 264, 18, C.spot, 9);
  const cone = (cx: number, cy: number, radius: number): string =>
    dot(cx, cy, radius, C.inkSoft) + dot(cx, cy, radius * 0.55, C.livelyLight) + dot(cx, cy, radius * 0.2, C.ink);
  const stack = (x: number): string => rect(x, 320, 150, 320, C.ink, 12) + cone(x + 75, 395, 50) + cone(x + 75, 530, 62);
  s += stack(290) + stack(760);

  // The crowd from behind: three rows, darker towards the front, some arms in the air.
  s += rect(0, 622, W, 180, C.livelyLight);
  const crowd = (base: number, head: number, fill: string, seed: number): string => {
    const q = rng(seed);
    let x = Math.round(-q() * head * 2);
    let shoulders = `M${x} ${H}V${base}`;
    let heads = '';
    let arms = '';
    while (x < W) {
      const w = Math.round(head * (1.3 + q() * 0.3));
      const top = base - w - head * 0.7;
      shoulders += `a${w} ${w} 0 0 1 ${2 * w} 0`;
      heads += ring(x + w, Math.round(top), head);
      if (q() < 0.4) {
        const side = q() < 0.5 ? -0.7 : 0.7;
        arms += d`M${x + w + side * w} ${base - w * 0.4}L${x + w + side * w * 1.3} ${top - head * (1 + q())}`;
      }
      x += 2 * w;
    }
    return shape(`${shoulders}V${H}Z${heads}`, fill) + line(arms, fill, head * 0.55);
  };
  s += crowd(706, 25, C.lively, 1) + crowd(770, 33, C.night, 2) + crowd(850, 44, C.ink, 3);
  return frame(s, C.night, gradient('tc-sky', C.night, C.lively));
}

function karaoke(): string {
  // Curtain folds on the back wall.
  let s = '';
  for (let x = 30; x < W; x += 150) s += rect(x, 0, 62, 620, C.lively, 0, op(0.22));

  // The lyrics screen: bars stand in for the words, the yellow one is the line being sung.
  s += rect(232, 118, 352, 236, C.livelyLight, 30, op(0.25)) + rect(250, 136, 316, 200, C.ink, 16);
  s += rect(262, 148, 292, 176, C.lively, 8) + rect(290, 184, 150, 18, C.livelyLight, 9);
  s += rect(290, 224, 220, 18, C.spot, 9) + rect(290, 264, 120, 18, C.livelyLight, 9);

  // A mirror ball on the other side.
  let tiles = '';
  for (let i = 0; i < 25; i++) {
    const tx = (i % 5) - 2;
    const ty = Math.floor(i / 5) - 2;
    if (tx * tx + ty * ty < 6 && (tx + ty) % 2 === 0) tiles += box(862 + tx * 23, 172 + ty * 23, 16, 16);
  }
  s += line('M870 0V120', C.livelyLight, 3) + dot(870, 180, 62, C.livelyLight) + shape(tiles, C.white, op(0.75));

  // The stage with footlights along its edge.
  s += rect(0, 610, W, 100, C.lively) + rect(0, 700, W, 100, C.ink);
  for (let x = 90; x < W; x += 170) s += dot(x, 724, 11, C.spot);

  // The spotlight and the microphone waiting under it.
  s += rect(556, -14, 88, 62, C.ink, 12) + shape('M566 46H634L850 655H350Z', C.cream, op(0.15));
  s += oval(600, 655, 250, 40, C.cream, op(0.35));
  s += person(452, 668, 285, C.blush, C.sand) + armUp(452, 668, 285, -1, C.blush);
  s += person(748, 668, 268, C.livelyLight, C.wood) + armUp(748, 668, 268, 1, C.livelyLight);
  s += oval(600, 657, 58, 11, C.ink) + line('M600 652V428', C.cream, 10);
  s += turn(-22, 600, 428, rect(588, 372, 24, 70, C.cream, 12) + dot(600, 362, 26, C.spot));
  return frame(s, C.night);
}

function jamSession(): string {
  // Acoustic panels on the wall, a floor and a round rug.
  let s = rect(0, 590, W, 210, C.lively);
  for (let i = 0; i < 12; i++) {
    const row = Math.floor(i / 6);
    s += rect(306 + (i % 6) * 100, 70 + row * 100, 88, 88, C.lively, 12, op((i + row) % 2 ? 0.3 : 0.5));
  }
  s += oval(600, 672, 440, 62, C.night) + oval(600, 672, 404, 48, C.spot) + oval(600, 672, 392, 42, C.night);

  // The drum kit: cymbals at the back, toms, snare and floor tom, bass drum in front.
  s += line('M430 690V330M770 690V350M400 702L430 662L460 702M740 702L770 662L800 702', C.ink, 7);
  s += turn(-8, 430, 330, oval(430, 330, 84, 13, C.spotDeep)) + turn(8, 770, 350, oval(770, 350, 92, 14, C.spotDeep));
  const drum = (x: number, y: number, w: number, h: number): string =>
    rect(x, y, w, h, C.spot, 8) + rect(x - 6, y - 8, w + 12, 17, C.cream, 8);
  s += drum(520, 430, 74, 62) + drum(606, 430, 74, 62);
  s += line('M470 560V690M445 702L470 668L495 702M708 650V698M768 650V698', C.ink, 7);
  s += drum(424, 520, 92, 44) + drum(692, 540, 92, 112);
  s += line('M520 664L500 698M680 664L700 698', C.ink, 7);
  s += dot(600, 594, 100, C.spot) + dot(600, 594, 82, C.cream) + dot(600, 594, 30, C.spot);

  // A guitar on its stand.
  s += line('M262 708L300 660L338 708', C.ink, 8);
  s += turn(
    -7,
    300,
    690,
    rect(290, 300, 20, 200, C.woodDeep) +
      rect(284, 258, 32, 50, C.ink, 6) +
      dot(300, 610, 64, C.wood) +
      dot(300, 528, 46, C.wood) +
      dot(300, 562, 18, C.ink) +
      rect(276, 624, 48, 10, C.ink, 4) +
      line('M296 300V628M304 300V628', C.cream, 1.5),
  );

  // The amplifier, and the cable running to it.
  s += line('M330 672C420 780 720 790 836 650', C.ink, 4);
  s += rect(866, 462, 70, 20, C.inkSoft, 8) + rect(830, 474, 150, 196, C.ink, 14) + rect(844, 524, 122, 132, C.inkSoft, 10);
  s += dot(905, 590, 44, C.ink) + dot(905, 590, 18, C.inkSoft);
  for (let i = 0; i < 4; i++) s += dot(858 + i * 26, 500, 7, C.spot);
  return frame(s, C.livelyLight);
}

function pubQuiz(): string {
  // Lamplight on the wall, a shelf of bottles and a clock.
  let s = dot(600, 330, 420, C.lively, op(0.3)) + dot(600, 330, 270, C.lively, op(0.35));
  const bottle = (x: number, fill: string): string => rect(x, 190, 30, 62, fill, 6) + rect(x + 10, 160, 10, 36, fill, 4);
  s += bottle(246, C.livelyLight) + bottle(290, C.blush) + bottle(334, C.spot) + bottle(378, C.livelyLight);
  s += rect(228, 250, 196, 12, C.woodDeep, 4);
  s += dot(880, 215, 52, C.cream) + line('M880 215V182M880 215L902 228', C.ink, 6);

  // The hanging lamp and its pool of light.
  s += line('M600 0V140', C.cream, 5, op(0.5)) + shape('M494 232H706L940 560H260Z', C.cream, op(0.13));
  s += shape('M548 138H652L706 226H494Z', C.spot) + oval(600, 226, 106, 11, C.cream);

  // The quiz team behind the table.
  s += person(372, 580, 300, C.blush, C.sand) + person(600, 580, 312, C.livelyLight, C.woodDeep);
  s += person(828, 580, 300, C.activeLight, C.wood);
  s += shape('M250 540H950L1030 640H170Z', C.wood) + rect(170, 640, 860, 34, C.woodDeep);
  s += shape(box(220, 674, 44, 130) + box(936, 674, 44, 130), C.woodDeep);

  // Answer sheets with pencils, and a pint each.
  const sheet = (x: number, y: number): string =>
    shape(d`M${x} ${y}h118l16 62h-150z`, C.paper) +
    line(d`M${x + 14} ${y + 16}h80M${x + 10} ${y + 32}h66M${x + 6} ${y + 48}h92`, C.inkSoft, 4, op(0.3));
  s += sheet(408, 562) + sheet(716, 566);
  s += line('M470 608L546 582', C.spot, 9) + line('M790 584L858 612', C.spot, 9);
  const pint = (x: number, y: number): string =>
    shape(d`M${x - 34} ${y - 124}h68l-9 124h-50z`, C.spot) +
    rect(x - 38, y - 142, 76, 32, C.cream, 15) +
    rect(x - 19, y - 98, 8, 74, C.white, 4, op(0.45));
  s += pint(318, 614) + pint(640, 602) + pint(900, 616);
  return frame(s, C.night);
}

// --- Calm: teal, sky and green -----------------------------------------------

function boardGames(): string {
  // The board, turned a little, with a track of squares round its edge.
  let board = rect(402, 204, 420, 420, C.ink, 18, op(0.2)) + rect(390, 190, 420, 420, C.cream, 18);
  for (let i = 0; i < 24; i++) {
    const k = i % 6;
    const [cx, cy] = [[k, 0], [6, k], [6 - k, 6], [0, 6 - k]][Math.floor(i / 6)] as [number, number];
    board += rect(404 + cx * 57.2, 204 + cy * 57.2, 49, 49, pick([C.calmLight, C.spot, C.grass, C.sky, C.water], i), 8);
  }
  board += dot(600, 400, 104, C.calmWash);
  board += turn(14, 600, 400, rect(556, 344, 100, 124, C.ink, 12, op(0.2)) + rect(550, 338, 100, 124, C.calm, 12));
  const pawn = (x: number, y: number, fill: string): string =>
    dot(x + 5, y + 7, 19, C.ink, op(0.22)) + dot(x, y, 19, fill) + dot(x - 5, y - 5, 7, C.white, op(0.55));
  board += pawn(486, 229, C.active) + pawn(771, 343, C.lively) + pawn(429, 400, C.grassDeep) + pawn(600, 571, C.active);
  let s = turn(-8, 600, 400, board);

  // A hand of cards, two dice and two mugs around it.
  const card = (deg: number, mark: string): string =>
    turn(deg, 290, 670, rect(253, 496, 92, 130, C.ink, 10, op(0.18)) + rect(248, 490, 92, 130, C.white, 10) + dot(294, 555, 20, mark));
  s += card(-30, C.active) + card(-9, C.calm) + card(12, C.spot);
  const die = (x: number, y: number, deg: number, pips: number[][]): string =>
    turn(
      deg,
      x,
      y,
      rect(x - 31, y - 30, 72, 72, C.ink, 14, op(0.2)) +
        rect(x - 36, y - 36, 72, 72, C.white, 14) +
        pips.map(([px = 0, py = 0]) => dot(x + px * 19, y + py * 19, 7, C.ink)).join(''),
    );
  s += die(912, 246, 14, [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]]) + die(900, 352, -18, [[-1, -1], [0, 0], [1, 1]]);
  const mug = (x: number, y: number, deg: number, tea: string): string =>
    dot(x + 6, y + 9, 60, C.ink, op(0.2)) + turn(deg, x, y, rect(x + 40, y - 15, 46, 30, C.cream, 13)) + dot(x, y, 60, C.cream) + dot(x, y, 46, tea);
  s += mug(280, 200, 205, C.woodDeep) + mug(925, 590, -25, C.wood);
  const token = (x: number, y: number, fill: string): string => dot(x + 4, y + 5, 22, C.ink, op(0.2)) + dot(x, y, 22, fill);
  s += token(1080, 330, C.spot) + token(1112, 372, C.calmLight) + token(118, 440, C.spot) + token(150, 398, C.grass);
  return frame(s, C.calm);
}

function pastaDinner(): string {
  // A checked tablecloth.
  let down = '';
  let across = '';
  for (let x = 0; x < W; x += 100) down += box(x, 0, 50, H);
  for (let y = 0; y < H; y += 100) across += box(0, y, W, 50);
  let s = shape(down, C.calmLight, op(0.5)) + shape(across, C.calmLight, op(0.5));

  // A nest of pasta: a round heap with a few strands curling round it.
  const nest = (x: number, y: number, r: number, heap: string, strand: string): string =>
    dot(x, y, r, heap) +
    line(
      d`M${x - r * 0.72} ${y}a${r * 0.72} ${r * 0.72} 0 0 1 ${r * 1.44} 0a${r * 0.54} ${r * 0.54} 0 0 1 ${-r * 1.08} 0a${r * 0.36} ${r * 0.36} 0 0 1 ${r * 0.72} 0`,
      strand,
      r * 0.13,
    );

  // The wooden board with fresh tagliatelle.
  s += turn(
    -14,
    600,
    400,
    rect(450, 312, 330, 210, C.ink, 24, op(0.16)) +
      rect(440, 300, 330, 210, C.wood, 24) +
      rect(750, 380, 100, 50, C.wood, 22) +
      dot(822, 405, 11, C.woodDeep) +
      nest(508, 405, 50, C.sand, C.spotDeep) +
      nest(612, 362, 46, C.sand, C.spotDeep) +
      nest(690, 446, 50, C.sand, C.spotDeep),
  );

  // Two bowls of pasta with sauce and basil.
  const bowl = (x: number, y: number, spin: number): string =>
    dot(x + 8, y + 12, 104, C.ink, op(0.16)) +
    dot(x, y, 104, C.calm) +
    dot(x, y, 84, C.cream) +
    turn(spin, x, y, nest(x, y, 68, C.spot, C.spotDeep) + dot(x + 6, y - 4, 24, C.active) + oval(x - 14, y - 26, 17, 9, C.grass) + oval(x + 30, y + 12, 9, 17, C.grass));
  s += bowl(315, 572, 0) + bowl(886, 218, 150);

  // Glasses, a candle and a little dish of pesto.
  const glass = (x: number, y: number): string =>
    dot(x + 20, y + 24, 26, C.white, op(0.7)) +
    dot(x, y, 42, C.white, op(0.9)) +
    dot(x, y, 32, C.active) +
    line(d`M${x - 18} ${y - 4}a19 19 0 0 1 15-14`, C.white, 5, op(0.7));
  s += glass(478, 196) + glass(752, 606);
  const fork = (x: number, y: number, deg: number): string =>
    turn(
      deg,
      x,
      y,
      rect(x - 52, y - 96, 104, 192, C.calm, 10) +
        line(d`M${x} ${y - 20}V${y + 70}`, C.cream, 10) +
        line(d`M${x - 14} ${y - 70}v30a14 14 0 0 0 28 0v-30M${x} ${y - 70}v40`, C.cream, 6),
    );
  s += fork(128, 520, -10) + fork(1076, 268, 172);
  s += dot(322, 262, 84, C.spot, op(0.3)) + dot(322, 262, 46, C.calm) + dot(322, 262, 32, C.cream) + dot(322, 262, 11, C.spot);
  s += dot(912, 506, 46, C.white) + dot(912, 506, 34, C.grass);
  return frame(s, C.calmWash);
}

function languageCafe(): string {
  // The floor, a picture on the wall and a hanging lamp.
  let s = rect(0, 620, W, 180, C.calm);
  s += rect(88, 196, 104, 136, C.white, 8) + rect(98, 206, 84, 116, C.sky) + dot(156, 240, 15, C.spot);
  s += shape('M98 322v-36q28-26 50-6t34-14v56z', C.grass);
  s += line('M600 0V150', C.calm, 5) + shape('M536 214a64 64 0 0 1 128 0z', C.calm) + dot(600, 216, 15, C.spot);

  // A tall plant in the corner.
  for (const deg of [-56, -28, 0, 28, 56]) s += turn(deg, 1016, 560, oval(1016, 440, 30, 110, deg % 56 ? C.grass : C.grassDeep));
  s += shape('M962 548h108l-16 96h-76z', C.wood);

  // Speech bubbles: dots and bars instead of words.
  s += rect(258, 112, 236, 132, C.white, 42) + shape('M322 236l-4 56l70-56z', C.white);
  for (let i = 0; i < 3; i++) s += dot(330 + i * 46, 178, 13, C.calm);
  s += rect(704, 80, 244, 140, C.spot, 44) + shape('M880 212l6 58l-74-58z', C.spot);
  s += rect(748, 124, 156, 16, C.ink, 8) + rect(748, 158, 104, 16, C.ink, 8);

  // Two people on café chairs, one each side of the table.
  const sitter = (x: number, dir: number, top: string, head: string): string =>
    line(d`M${x - dir * 46} 404V640M${x - dir * 50} 544H${x + dir * 44}M${x + dir * 40} 544V640`, C.wood, 11) +
    line(d`M${x} 522H${x + dir * 64}V632`, C.night, 34) +
    shape(d`M${x - 42} 538V418a42 42 0 0 1 84 0V538Z`, top) +
    dot(x + dir * 4, 338, 36, head) +
    line(d`M${x + dir * 18} 436L${x + dir * 116} 462`, top, 22);
  s += sitter(372, 1, C.white, C.wood) + sitter(828, -1, C.night, C.sand);

  // The table with two steaming cups.
  s += rect(590, 486, 20, 146, C.woodDeep) + rect(540, 628, 120, 14, C.woodDeep, 7) + rect(446, 474, 308, 18, C.wood, 9);
  const cup = (x: number): string =>
    shape(d`M${x - 26} 428h52v14a26 26 0 0 1-52 0z`, C.white) +
    rect(x - 36, 466, 72, 8, C.white, 4) +
    line(d`M${x} 414q-11-13 0-26t0-26`, C.white, 5, op(0.8));
  s += cup(552) + cup(650);
  return frame(s, C.calmLight);
}

function lifeDrawing(): string {
  // The big studio window: sky, a sun, clouds and treetops.
  let s = rect(236, 84, 728, 346, C.white, 10) + rect(250, 98, 700, 318, C.sky);
  s += dot(858, 168, 40, C.spot) + oval(372, 170, 72, 22, C.white) + oval(800, 252, 84, 24, C.white);
  s += shape('M250 416V350Q340 290 440 340T640 330T830 350T950 320V416Z', C.grass);
  s += shape(box(476, 98, 14, 318) + box(710, 98, 14, 318), C.white) + rect(220, 422, 760, 20, C.white, 5);
  const pinned = (x: number, y: number, deg: number, scribble: string): string =>
    turn(deg, x, y, rect(x - 46, y - 60, 92, 120, C.cream, 4) + line(scribble, C.inkSoft, 6, op(0.6)) + dot(x, y - 50, 5, C.spot));
  s += pinned(140, 210, -5, 'M118 236q10-50 26-20t22-22') + pinned(150, 370, 4, 'M128 400q6-40 22-40t22 40');
  s += pinned(1060, 230, 5, 'M1038 250q22-52 44 0') + pinned(1052, 392, -4, 'M1030 410l20-40l24 40');
  s += rect(0, 610, W, 190, C.sand);

  // Stools either side, charcoal sticks on one of them.
  const stool = (x: number): string =>
    line(d`M${x - 36} 556L${x - 52} 730M${x + 36} 556L${x + 52} 730M${x - 45} 660H${x + 45}`, C.woodDeep, 10) +
    rect(x - 62, 540, 124, 22, C.wood, 11);
  s += stool(318) + stool(888) + line('M852 532L906 526M874 524L930 534', C.ink, 8);

  // The easel and the sketch of a seated figure.
  s += line('M600 120L462 730M600 120L738 730', C.woodDeep, 16) + rect(576, 136, 48, 40, C.woodDeep, 6);
  s += rect(468, 168, 264, 400, C.wood, 6) + rect(480, 180, 240, 376, C.cream, 3);
  s += rect(452, 566, 296, 22, C.wood, 6) + line('M500 560h36M690 560h34', C.ink, 8);
  s += line('M552 472H654M566 472V532M642 472V532', C.inkSoft, 6, op(0.45));
  s += line('M500 524L540 484M512 538L556 494', C.inkSoft, 4, op(0.35));
  s += dot(590, 256, 26, C.inkSoft) + line('M592 322L600 436', C.inkSoft, 52);
  s += line('M604 446H676L670 530', C.inkSoft, 28) + line('M584 330L636 412', C.inkSoft, 16, op(0.6));
  return frame(s, C.calm);
}

function cinemaNight(): string {
  // Dusk sky, trees at the edges, the lawn.
  let s = rect(0, 0, W, 580, 'url(#cn-sky)') + stars(12, 300, 41);
  s += shape(ring(70, 430, 150) + ring(210, 500, 90) + ring(1130, 420, 160) + ring(990, 510, 80), C.night);
  s += rect(0, 556, W, 244, 'url(#cn-lawn)');

  // The glowing screen, showing a sun over hills.
  s += rect(262, 66, 676, 412, C.calmLight, 40, op(0.22));
  s += shape(box(318, 410, 16, 160) + box(866, 410, 16, 160), C.ink) + rect(290, 92, 620, 348, C.ink, 12);
  s += rect(304, 106, 592, 320, C.cream, 4) + dot(690, 238, 48, C.spot);
  s += shape('M304 426V340Q420 260 540 330T780 320T896 300V426Z', C.calmLight);
  s += shape('M304 426V380Q460 320 600 380T896 360V426Z', C.calm);
  s += shape('M330 566H870L1010 800H190Z', C.calmLight, op(0.14));

  // Deckchairs seen from behind, most of them taken.
  const chair = (x: number, y: number, k: number, cloth: string, head: string): string => {
    const w = Math.round(46 * k);
    const h = Math.round(84 * k);
    const top = y - Math.round(98 * k);
    const stripe = Math.round(w * 0.4);
    return (
      (head ? dot(x, top - 16 * k, 23 * k, head) : '') +
      line(`M${x - w} ${y - 30}L${x - w - 10} ${y}M${x + w} ${y - 30}L${x + w + 10} ${y}`, C.wood, 9 * k) +
      rect(x - w, top, 2 * w, h, cloth, 8) +
      shape(box(x - stripe * 1.5, top, stripe, h) + box(x + stripe * 0.5, top, stripe, h), C.cream) +
      rect(x - w - 6, top - 6, 2 * w + 12, 14 * k, C.wood, 7)
    );
  };
  const cloths = [C.calmLight, C.spot, C.water];
  const heads = [C.sand, C.wood, '', C.cream, C.woodDeep];
  for (let i = 0; i < 4; i++) s += chair(348 + i * 168, 636, 0.8, pick(cloths, i + 1), pick(heads, i + 3));
  for (let i = 0; i < 5; i++) s += chair(264 + i * 168, 752, 1.15, pick(cloths, i), pick(heads, i));
  return frame(s, C.night, gradient('cn-sky', C.night, C.calm) + gradient('cn-lawn', C.grassDeep, C.night));
}

/** The evening and indoor scenes, by id. */
export const scenesA: Record<string, string> = {
  'rooftop-party': rooftopParty(),
  'techno-courtyard': technoCourtyard(),
  karaoke: karaoke(),
  'jam-session': jamSession(),
  'pub-quiz': pubQuiz(),
  'board-games': boardGames(),
  'pasta-dinner': pastaDinner(),
  'language-cafe': languageCafe(),
  'life-drawing': lifeDrawing(),
  'cinema-night': cinemaNight(),
};
