import { C, W, frame, gradient, rng } from './kit';
import { armUp, box, d, dot, line, op, oval, person, pick, rect, ring, shape, stars, turn } from './draw';

// The sport and outdoor venue pictures for demo mode, drawn in the same flat
// poster style as the evening scenes. The subject of every scene sits in the
// middle of the canvas because the same picture is cropped to a wide header,
// a gallery card and a small square thumbnail.

/** A soft shadow on the ground under something. */
const shadow = (x: number, y: number, rx: number, ry = rx * 0.2): string => oval(x, y, rx, ry, C.ink, op(0.16));

/** A round tree with its foot at (x, y). */
function tree(x: number, y: number, size: number, crown: string = C.grassDeep): string {
  return (
    rect(x - size * 0.06, y - size * 0.5, size * 0.12, size * 0.5, C.woodDeep, size * 0.04) +
    dot(x, y - size * 0.72, size * 0.34, crown) +
    dot(x - size * 0.25, y - size * 0.52, size * 0.24, crown) +
    dot(x + size * 0.26, y - size * 0.55, size * 0.26, crown)
  );
}

/** A row of rooftops along a horizon, as one silhouette. */
function skyline(seed: number, ground: number, low: number, high: number): string {
  const r = rng(seed);
  let path = '';
  for (let x = -20; x < W; ) {
    const w = 60 + r() * 80;
    const h = low + r() * (high - low);
    path += box(x, ground - h, w, h);
    x += w + 4;
  }
  return path;
}

/** Someone mid-stride, running to the right, with their feet on the line y. */
function runner(x: number, y: number, h: number, shirt: string, skin: string): string {
  const hip: [number, number] = [x, y - h * 0.46];
  const neck: [number, number] = [x + h * 0.07, y - h * 0.76];
  return (
    // back leg kicked up behind, back arm
    line(d`M${hip[0]} ${hip[1]}L${x - h * 0.12} ${y - h * 0.22}L${x - h * 0.32} ${y - h * 0.2}`, C.ink, h * 0.075) +
    line(d`M${neck[0]} ${neck[1]}L${x - h * 0.1} ${y - h * 0.62}L${x - h * 0.2} ${y - h * 0.5}`, skin, h * 0.055) +
    // torso and head
    line(d`M${hip[0]} ${hip[1]}L${neck[0]} ${neck[1]}`, shirt, h * 0.17) +
    dot(x + h * 0.11, y - h * 0.9, h * 0.085, skin) +
    // front leg landing, front arm
    line(d`M${hip[0]} ${hip[1]}L${x + h * 0.17} ${y - h * 0.26}L${x + h * 0.1} ${y}`, C.ink, h * 0.075) +
    line(d`M${neck[0]} ${neck[1]}L${x + h * 0.2} ${y - h * 0.6}L${x + h * 0.27} ${y - h * 0.72}`, skin, h * 0.055)
  );
}

// --- Active: coral, grass and sand --------------------------------------------

function tennis(): string {
  let s = rect(0, 0, W, 260, 'url(#tn-sky)');
  for (let i = 0; i < 10; i++) s += dot(30 + i * 128, 206 - (i % 3) * 16, 74, pick([C.grassDeep, C.grass], i));
  s += rect(0, 250, W, 550, C.grass);

  // The fence at the back of the court.
  let posts = '';
  for (let x = 36; x < W; x += 112) posts += box(x, 168, 8, 118);
  s += rect(0, 176, W, 106, C.inkSoft, 0, op(0.2)) + shape(posts, C.inkSoft) + rect(0, 166, W, 8, C.inkSoft);

  // A clay court seen from the back of the stand, with its markings.
  s += shape('M318 296H882L1160 800H40Z', C.active);
  s += line('M352 322H848L1088 776H112ZM412 322L222 776M788 322L978 776M378 402H822M286 622H914M600 402V622', C.white, 6);

  // The net.
  s += rect(236, 446, 12, 70, C.ink, 5) + rect(952, 446, 12, 70, C.ink, 5);
  s += rect(244, 456, 712, 52, C.ink, 0, op(0.34));
  let mesh = '';
  for (let x = 262; x < 950; x += 22) mesh += d`M${x} 458V506`;
  s += line(mesh, C.white, 1.5, op(0.35)) + rect(242, 450, 716, 11, C.white, 5);

  // Two rackets and a ball waiting on the baseline.
  const racket = (cx: number, cy: number, deg: number, grip: string): string =>
    turn(
      deg,
      cx,
      cy,
      line(d`M${cx} ${cy + 58}V${cy + 170}`, grip, 15) +
        oval(cx, cy, 46, 60, C.white, op(0.22)) +
        line(d`M${cx - 20} ${cy - 50}V${cy + 50}M${cx} ${cy - 58}V${cy + 58}M${cx + 20} ${cy - 50}V${cy + 50}M${cx - 42} ${cy - 20}H${cx + 42}M${cx - 45} ${cy + 4}H${cx + 45}M${cx - 40} ${cy + 28}H${cx + 40}`, C.white, 2, op(0.7)) +
        `<ellipse cx="${cx}" cy="${cy}" rx="46" ry="60" fill="none" stroke="${C.cream}" stroke-width="10"/>`,
    );
  s += shadow(600, 760, 190, 22);
  s += racket(530, 600, -34, C.ink) + racket(670, 600, 34, C.inkSoft);
  s += dot(600, 522, 22, C.spot) + line('M584 510q16 12 32 0', C.white, 4);
  return frame(s, C.grass, gradient('tn-sky', C.sky, C.cream));
}

function beachVolleyball(): string {
  let s = rect(0, 0, W, 400, 'url(#bv-sky)') + dot(940, 150, 66, C.spot);
  s += rect(0, 372, W, 90, C.water) + line('M70 404h130M420 426h170M830 398h150M1030 432h110M230 440h90', C.white, 5, op(0.55));
  s += rect(0, 452, W, 348, C.sand) + shape('M0 500Q320 452 640 492T1200 474V452H0Z', C.cream, op(0.55));
  s += shape('M0 800V660Q260 610 520 650T1200 630V800Z', C.wood, op(0.14));

  // The court rope, the posts and the net.
  s += line('M120 770L290 560H910L1080 770', C.active, 5);
  s += rect(232, 270, 16, 440, C.woodDeep, 6) + rect(952, 270, 16, 440, C.woodDeep, 6);
  s += rect(248, 306, 704, 104, C.ink, 0, op(0.24));
  let mesh = '';
  for (let x = 270; x < 950; x += 26) mesh += d`M${x} 310V408`;
  for (let y = 332; y < 408; y += 24) mesh += d`M250 ${y}H950`;
  s += line(mesh, C.white, 1.5, op(0.4)) + rect(242, 296, 716, 14, C.cream, 6) + rect(242, 404, 716, 9, C.cream, 4);

  // Two players going up for the ball.
  s += shadow(430, 728, 70) + shadow(790, 744, 70);
  s += armUp(430, 652, 250, 1, C.wood) + armUp(430, 652, 250, -1, C.wood) + person(430, 652, 250, C.active, C.wood);
  s += armUp(790, 690, 238, -1, C.woodDeep) + person(790, 690, 238, C.calm, C.woodDeep);
  s += line('M818 546L850 520', C.woodDeep, 21);

  // The ball in mid-air.
  s += dot(604, 196, 42, C.white) + line('M566 180q40 26 76 6M600 154q-22 40 2 84', C.active, 6) + line('M572 214q34-8 66 14', C.spot, 6);
  return frame(s, C.sand, gradient('bv-sky', C.sky, C.cream));
}

function football(): string {
  // A five-a-side cage seen from above.
  let pitch = rect(150, 120, 900, 560, C.grass, 26);
  for (let i = 0; i < 5; i++) pitch += rect(240 + i * 180, 120, 90, 560, C.grassDeep, 0, op(0.32));
  pitch += line('M178 148H1022V652H178ZM600 148V652M178 290H288V510H178M1022 290H912V510H1022', C.white, 6);
  pitch += `<circle cx="600" cy="400" r="80" fill="none" stroke="${C.white}" stroke-width="6"/>` + dot(600, 400, 8, C.white);
  pitch += rect(138, 338, 40, 124, C.white, 8, op(0.92)) + rect(1022, 338, 40, 124, C.white, 8, op(0.92));
  pitch += line('M150 356h22M150 380h22M150 404h22M150 428h22M1028 356h22M1028 380h22M1028 404h22M1028 428h22', C.inkSoft, 2, op(0.4));

  pitch += dot(632, 404, 15, C.white) + dot(632, 404, 6, C.ink);
  const surround = rect(96, 66, 1008, 668, C.ink, 46, op(0.35));

  // Two teams of five in bibs. The pitch is tilted, the players stand upright on it.
  const stand = (x: number, y: number): [number, number] => [600 + (x - 600) * 0.9925 + (y - 400) * 0.1219, 400 - (x - 600) * 0.1219 + (y - 400) * 0.9925];
  const squad: [number, number, string][] = [
    [250, 400, C.active], [420, 270, C.active], [450, 540, C.active], [560, 440, C.active], [700, 300, C.active],
    [950, 400, C.spot], [800, 540, C.spot], [760, 250, C.spot], [668, 500, C.spot], [880, 300, C.spot],
  ];
  let players = '';
  squad
    .map(([x, y, bib], i) => [...stand(x, y), bib, pick([C.woodDeep, C.wood, C.sand], i)] as [number, number, string, string])
    .sort((a, b) => a[1] - b[1])
    .forEach(([x, y, bib, skin]) => (players += oval(x + 8, y + 2, 24, 8, C.ink, op(0.25)) + person(x, y, 92, bib, skin)));
  return frame(turn(-7, 600, 400, surround + pitch) + players, C.inkSoft);
}

function runClub(): string {
  let s = rect(0, 0, W, 440, 'url(#rc-sky)') + dot(330, 418, 96, C.spot);
  s += shape(skyline(21, 426, 30, 120), C.active, op(0.38));

  // A bridge across the river in the distance.
  s += rect(520, 344, 700, 16, C.inkSoft, 0, op(0.6));
  s += shape('M560 428V360H600V428ZM820 428V360H860V428ZM1080 428V360H1120V428Z', C.inkSoft, op(0.6));
  s += line('M600 428Q710 330 820 428M860 428Q970 330 1080 428', C.inkSoft, 14, op(0.6));

  s += rect(0, 424, W, 176, C.water) + rect(0, 424, W, 176, C.cream, 0, op(0.25));
  s += rect(250, 440, 160, 10, C.spot, 5, op(0.75)) + rect(280, 466, 100, 8, C.spot, 4, op(0.6)) + rect(300, 490, 60, 7, C.spot, 3, op(0.45));
  s += line('M560 470h150M820 510h190M90 540h120M640 560h110', C.white, 5, op(0.5));

  // The riverside path.
  s += rect(0, 590, W, 210, C.grass) + rect(0, 590, W, 14, C.grassDeep) + rect(0, 650, W, 104, C.sand) + rect(0, 742, W, 12, C.wood, 0, op(0.25));
  s += shadow(396, 716, 92, 12) + shadow(616, 720, 96, 12) + shadow(836, 716, 92, 12);
  s += runner(380, 712, 250, C.active, C.woodDeep) + runner(600, 716, 262, C.spot, C.sand) + runner(820, 712, 250, C.calm, C.wood);
  return frame(s, C.cream, gradient('rc-sky', C.activeLight, C.cream));
}

function bouldering(): string {
  // An indoor wall of big angled panels.
  let s = shape('M0 0H420L320 670H0Z', C.sand) + shape('M420 0H830L910 670H320Z', C.cream) + shape('M830 0H1200V670H910Z', C.activeWash);
  s += shape('M420 0L320 670H372L458 0Z', C.wood, op(0.14)) + shape('M830 0L910 670H862L792 0Z', C.wood, op(0.1));
  s += shape('M150 250L330 330L190 430Z', C.cream) + shape('M900 180L1090 250L940 360Z', C.sand);

  // Holds scattered all over it.
  const r = rng(11);
  const colours = [C.active, C.spot, C.calm, C.lively, C.grass, C.blush];
  for (let i = 0; i < 42; i++) {
    const x = 36 + r() * 1128;
    const y = 30 + r() * 590;
    s += turn(Math.round(r() * 170), x, y, oval(x, y, 13 + r() * 15, 9 + r() * 8, pick(colours, Math.floor(r() * 6))));
  }

  // The crash mat and the floor.
  s += rect(0, 668, W, 132, C.inkSoft) + rect(80, 648, 1040, 96, C.active, 24) + rect(80, 648, 1040, 30, C.activeLight, 15);

  // A climber stretched between four holds.
  const hold = (x: number, y: number): string => oval(x, y, 24, 15, C.spot);
  s += hold(708, 196) + hold(520, 262) + hold(506, 566) + hold(700, 548);
  s += line('M586 430L522 500L508 556M606 430L672 480L696 538', C.ink, 30);
  s += line('M586 440L626 318', C.calm, 62);
  s += line('M640 322L690 262L706 206M606 322L548 300L524 270', C.wood, 22);
  s += dot(650, 268, 32, C.wood) + dot(566, 446, 17, C.spot);
  return frame(s, C.cream);
}

function scooterRide(): string {
  let s = rect(0, 0, W, 480, 'url(#sr-sky)') + dot(600, 468, 128, C.spot);
  s += shape(skyline(5, 470, 30, 150), C.night);
  s += rect(0, 470, W, 120, C.water) + rect(0, 470, W, 120, C.active, 0, op(0.28));
  s += rect(520, 484, 160, 10, C.spot, 5, op(0.8)) + rect(548, 510, 104, 8, C.spot, 4, op(0.65)) + rect(572, 534, 56, 7, C.spot, 3, op(0.5));

  // The promenade and its railing.
  s += rect(0, 584, W, 216, C.inkSoft) + rect(0, 584, W, 10, C.ink);
  let rail = '';
  for (let x = 30; x < W; x += 126) rail += box(x, 512, 9, 76);
  s += shape(rail, C.ink) + rect(0, 506, W, 10, C.ink);

  // An e-scooter with its rider, heading right. (x, y) is the middle of the deck on the ground.
  const scooter = (x: number, y: number, shirt: string, skin: string, frameColour: string): string => {
    const top = y - 212;
    return (
      oval(x - 150, y + 6, 190, 13, C.ink, op(0.32)) +
      person(x - 14, y - 40, 256, shirt, skin) +
      line(d`M${x + 10} ${y - 40 - 256 * 0.6}L${x + 62} ${top + 12}`, shirt, 22) +
      line(d`M${x - 86} ${y - 34}H${x + 66}`, frameColour, 13) +
      line(d`M${x + 96} ${y - 28}L${x + 66} ${top}`, frameColour, 11) +
      line(d`M${x + 46} ${top - 6}L${x + 88} ${top + 6}`, C.ink, 13) +
      dot(x - 92, y - 26, 27, C.ink) + dot(x - 92, y - 26, 10, C.cream) +
      dot(x + 96, y - 26, 27, C.ink) + dot(x + 96, y - 26, 10, C.cream) +
      dot(x + 92, y - 112, 9, C.spot)
    );
  };
  s += scooter(410, 708, C.active, C.woodDeep, C.cream) + scooter(790, 728, C.spot, C.wood, C.calmLight);
  return frame(s, C.inkSoft, gradient('sr-sky', C.lively, C.activeLight));
}

function kayak(): string {
  let s = rect(0, 0, W, 330, 'url(#ky-sky)') + dot(880, 214, 72, C.spot);
  s += shape(skyline(9, 322, 20, 86), C.active, op(0.35));
  for (let i = 0; i < 12; i++) s += dot(20 + i * 108, 312 - (i % 2) * 14, 52 + (i % 3) * 8, pick([C.grassDeep, C.grass], i));
  s += rect(0, 318, W, 482, 'url(#ky-water)');
  s += line('M80 380h150M520 364h120M930 396h170M260 470h110M1010 520h130M60 620h140M560 720h170M940 700h120', C.white, 5, op(0.45));

  // A kayak with a paddler; (x, y) is the middle of the boat at the waterline.
  const boat = (x: number, y: number, hull: string, shirt: string, skin: string, tilt: number): string =>
    oval(x, y + 40, 200, 13, C.ink, op(0.16)) +
    shape(d`M${x - 210} ${y - 4}Q${x} ${y + 62} ${x + 210} ${y - 4}Q${x} ${y - 34} ${x - 210} ${y - 4}Z`, hull) +
    shape(d`M${x - 210} ${y - 4}Q${x} ${y + 62} ${x + 210} ${y - 4}Q${x} ${y + 26} ${x - 210} ${y - 4}Z`, C.ink, op(0.18)) +
    oval(x, y - 8, 52, 13, C.ink) +
    shape(d`M${x - 28} ${y - 8}V${y - 78}a28 28 0 0 1 56 0V${y - 8}Z`, shirt) +
    dot(x, y - 130, 26, skin) +
    turn(
      tilt,
      x,
      y - 70,
      line(d`M${x - 170} ${y - 70}H${x + 170}`, C.woodDeep, 9) + oval(x - 186, y - 70, 34, 15, C.spot) + oval(x + 186, y - 70, 34, 15, C.spot),
    ) +
    line(d`M${x - 22} ${y - 84}L${x - 62} ${y - 70 + Math.tan((tilt * Math.PI) / 180) * -62}M${x + 22} ${y - 84}L${x + 62} ${y - 70 + Math.tan((tilt * Math.PI) / 180) * 62}`, skin, 15);
  s += boat(430, 500, C.active, C.cream, C.woodDeep, -24) + boat(790, 640, C.calm, C.spot, C.wood, 22);
  return frame(s, C.water, gradient('ky-sky', C.cream, C.activeLight) + gradient('ky-water', C.calmLight, C.water));
}

// --- Calm: teal, sky and green ------------------------------------------------

function bowling(): string {
  let s = rect(0, 0, W, 130, C.night);
  for (let i = 0; i < 9; i++) s += dot(120 + i * 120, 66, 12, pick([C.spot, C.calmLight], i));

  // The unit above the pins, and the dark pit they stand in.
  s += rect(380, 130, 440, 118, C.night) + rect(380, 238, 440, 10, C.calmLight) + rect(430, 248, 340, 96, C.ink);
  s += rect(452, 160, 296, 50, C.calm, 12) + dot(520, 185, 9, C.spot) + dot(560, 185, 9, C.calmLight) + dot(600, 185, 9, C.calmLight);

  // Neighbouring lanes, the gutters and our lane, all running to the pins.
  s += shape('M398 344L-180 800H60L414 344ZM802 344L1380 800H1140L786 344Z', C.sand, op(0.5));
  s += shape('M414 344L60 800H200L434 344ZM786 344L1140 800H1000L766 344Z', C.night);
  s += shape('M434 344H766L1000 800H200Z', C.sand);
  s += line('M424 344L130 800M776 344L1070 800', C.calmLight, 7, op(0.85));
  s += line('M520 344L400 800M600 344V800M680 344L800 800', C.wood, 3, op(0.35));
  let arrows = '';
  [-3, -2, -1, 0, 1, 2, 3].forEach((i) => {
    const x = 600 + i * 44;
    const y = 470 + Math.abs(i) * 12;
    arrows += d`M${x} ${y}l11 30h-22z`;
  });
  s += shape(arrows, C.woodDeep, op(0.6));

  // Ten pins.
  const pin = (x: number, y: number, k: number): string =>
    shape(d`M${x - 11 * k} ${y}Q${x - 17 * k} ${y - 30 * k} ${x - 6 * k} ${y - 44 * k}Q${x - 10 * k} ${y - 56 * k} ${x} ${y - 62 * k}Q${x + 10 * k} ${y - 56 * k} ${x + 6 * k} ${y - 44 * k}Q${x + 17 * k} ${y - 30 * k} ${x + 11 * k} ${y}Z`, C.white) +
    rect(x - 7 * k, y - 47 * k, 14 * k, 5 * k, C.active);
  [[534, 578, 622, 666], [556, 600, 644], [578, 622], [600]].forEach((row, i) => {
    row.forEach((x) => (s += pin(x, 318 + i * 10, 0.86 + i * 0.07)));
  });

  // The ball, ready at the foul line.
  s += shadow(606, 716, 92, 15) + dot(600, 636, 80, C.spot) + oval(568, 598, 21, 12, C.white, op(0.5));
  s += dot(590, 614, 10, C.ink) + dot(624, 608, 10, C.ink) + dot(612, 642, 10, C.ink);
  return frame(s, C.calm);
}

function picnic(): string {
  let s = rect(0, 0, W, 520, 'url(#pc-sky)') + dot(270, 352, 88, C.spot);
  s += shape('M0 470Q300 380 620 452T1200 420V800H0Z', C.grassDeep) + shape('M0 548Q360 478 700 536T1200 514V800H0Z', C.grass);
  s += tree(960, 584, 440) + shadow(960, 588, 150, 18);

  // A checked blanket laid out on the grass.
  s += shape('M330 600H810L920 752H240Z', C.white);
  let checks = '';
  for (let i = 0; i < 6; i += 2) {
    const t0 = i / 6;
    const t1 = (i + 1) / 6;
    checks += d`M${330 + 480 * t0} 600L${330 + 480 * t1} 600L${240 + 680 * t1} 752L${240 + 680 * t0} 752Z`;
  }
  s += shape(checks, C.calmLight, op(0.9)) + shape('M300 650H846L882 700H270Z', C.calm, op(0.3));

  // Basket, speaker, bottle and cups.
  s += line('M440 566a52 56 0 0 1 104 0', C.woodDeep, 11) + rect(424, 560, 136, 86, C.wood, 14);
  s += line('M430 590h124M430 616h124', C.woodDeep, 4, op(0.6)) + rect(416, 552, 152, 18, C.woodDeep, 9);
  s += rect(640, 566, 78, 104, C.ink, 16) + dot(679, 594, 13, C.inkSoft) + dot(679, 636, 22, C.inkSoft) + dot(679, 636, 9, C.spot);
  s += rect(772, 596, 26, 70, C.lively, 8) + rect(778, 574, 14, 28, C.lively, 5) + dot(596, 690, 17, C.spot) + dot(700, 712, 17, C.active);

  // A dog sitting beside it, watching the food.
  s += shadow(248, 660, 80, 12);
  s += line('M176 640q-44-10-40-54', C.wood, 14) + shape('M186 656q-10-104 44-128q54-12 62 58l8 70z', C.wood);
  s += dot(300, 514, 40, C.wood) + oval(336, 526, 24, 16, C.sand) + dot(356, 520, 7, C.ink) + dot(306, 502, 5, C.ink);
  s += shape('M264 486q-22 6-20 54q30-6 36-40z', C.woodDeep) + rect(254, 546, 52, 10, C.active, 5);
  return frame(s, C.grass, gradient('pc-sky', C.sky, C.cream));
}

function yogaPark(): string {
  let s = rect(0, 0, W, 520, 'url(#yp-sky)') + dot(600, 240, 116, C.cream);
  s += tree(120, 530, 330, C.grass) + tree(320, 516, 230) + tree(1070, 534, 340, C.grass) + tree(880, 512, 220);
  s += rect(0, 500, W, 300, C.grass) + shape('M0 500Q600 452 1200 500V560Q600 520 0 560Z', C.grassDeep, op(0.45));

  // Three mats in a row, each with someone sitting tall, hands together overhead.
  const yogi = (x: number, mat: string, top: string, skin: string): string =>
    shape(d`M${x - 132} 716H${x + 132}L${x + 100} 612H${x - 100}Z`, mat) +
    shadow(x, 668, 96, 14) +
    oval(x, 652, 84, 25, C.inkSoft) +
    line(d`M${x - 30} 560L${x - 56} 484L${x} 420M${x + 30} 560L${x + 56} 484L${x} 420`, skin, 15) +
    shape(d`M${x - 36} 652V556a36 36 0 0 1 72 0V652Z`, top) +
    dot(x, 492, 27, skin);
  s += yogi(290, C.livelyLight, C.calm, C.woodDeep) + yogi(600, C.calmLight, C.spot, C.wood) + yogi(910, C.blush, C.cream, C.sand);
  return frame(s, C.grass, gradient('yp-sky', C.sky, C.calmWash));
}

// --- Lively: violet, night and yellow -----------------------------------------

function streetFood(): string {
  let s = rect(0, 0, W, 620, 'url(#sf-sky)') + stars(12, 200, 4);
  s += shape(skyline(31, 624, 220, 380), C.night, op(0.7));
  s += rect(0, 618, W, 182, C.inkSoft) + rect(0, 618, W, 10, C.ink);

  // Lanterns strung across the street.
  s += line('M-10 96Q300 210 600 120T1210 96', C.cream, 3, op(0.5));
  for (let i = 1; i < 12; i++) {
    const x = i * 100;
    const y = i <= 6 ? 96 + 72 * Math.sin((i / 6) * Math.PI * 0.6) + i * 4 : 120 + 30 * Math.sin(((i - 6) / 6) * Math.PI) - (i - 6) * 4;
    s += oval(x, y + 16, 15, 19, pick([C.spot, C.blush, C.activeLight], i));
  }

  // A stall: striped awning, a lamp, a counter with food and steam rising off it.
  const stall = (x: number, colour: string): string => {
    let awning = shape(d`M${x - 150} 292H${x + 150}L${x + 182} 384H${x - 182}Z`, colour);
    let stripes = '';
    let scallops = '';
    for (let i = 0; i < 6; i++) {
      const t0 = i / 6;
      const t1 = (i + 1) / 6;
      if (i % 2) stripes += d`M${x - 150 + 300 * t0} 292L${x - 150 + 300 * t1} 292L${x - 182 + 364 * t1} 384L${x - 182 + 364 * t0} 384Z`;
      scallops += ring(x - 182 + 364 * (t0 + 1 / 12), 384, 30);
    }
    awning += shape(stripes, C.cream) + shape(scallops, colour);
    return (
      rect(x - 150, 300, 12, 330, C.ink, 5) + rect(x + 138, 300, 12, 330, C.ink, 5) +
      rect(x - 138, 400, 276, 130, C.cream, 0, op(0.1)) +
      awning +
      oval(x, 452, 84, 50, C.spot, op(0.16)) + dot(x, 440, 13, C.spot) +
      line(d`M${x - 46} 500q-16-26 0-50t0-48M${x + 40} 496q-16-26 0-50t0-44`, C.cream, 6, op(0.55)) +
      rect(x - 156, 520, 312, 112, C.wood, 8) + rect(x - 166, 508, 332, 22, C.woodDeep, 8) +
      oval(x - 46, 506, 34, 12, C.cream) + oval(x + 40, 506, 34, 12, C.cream) + oval(x - 46, 502, 22, 7, C.active) + oval(x + 40, 502, 22, 7, C.spot)
    );
  };
  s += stall(220, C.active) + stall(600, C.spot) + stall(980, C.calm);

  // People queuing, seen from behind.
  s += person(450, 742, 250, C.livelyLight, C.wood) + person(748, 748, 240, C.blush, C.woodDeep) + person(96, 740, 232, C.calmLight, C.sand) + person(1090, 744, 236, C.cream, C.woodDeep);
  return frame(s, C.night, gradient('sf-sky', C.night, C.lively));
}

export const scenesB: Record<string, string> = {
  tennis: tennis(),
  bowling: bowling(),
  'beach-volleyball': beachVolleyball(),
  football: football(),
  'run-club': runClub(),
  bouldering: bouldering(),
  picnic: picnic(),
  'scooter-ride': scooterRide(),
  'yoga-park': yogaPark(),
  kayak: kayak(),
  'street-food': streetFood(),
};
