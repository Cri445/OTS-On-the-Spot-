import { useEffect, useId, useMemo, useState, type CSSProperties } from 'react';
import { BITS, DIAL, HALFTONE } from '../lib/brand-art';

/*
 * The OTS logo, drawn rather than typed.
 *
 *  O — a ring with a trapezoid slice cut out of the bottom, read as a dial: its colours run round it.
 *  T — the bottom-left corner of the stem is sliced off and nudged outwards.
 *  S — the tip of the top terminal is sliced off and nudged outwards.
 *
 * Everything sits on a 100-unit cap height with 22-unit strokes. The two cut-off bits wear the dial as the O does;
 * their shapes and paints come from scripts/build-halftone.cjs with the dial's.
 */

const rad = (deg: number) => (deg * Math.PI) / 180;
const point = (cx: number, cy: number, r: number, deg: number) => `${(cx + r * Math.cos(rad(deg))).toFixed(2)} ${(cy + r * Math.sin(rad(deg))).toFixed(2)}`;

// T: bar 112–192, stem 141–163, with the stem's foot cut on a diagonal.
const T_PATH = 'M112 0H192V22H163V100L141 72V22H112Z';

// S: two stacked arcs. The last 26° of the top terminal is a separate piece.
const S_PATH = `M${point(232.5, 30.5, 19.5, -61)}A19.5 19.5 0 1 0 232.5 50A19.5 19.5 0 1 1 ${point(232.5, 69.5, 19.5, 145)}`;

/*
 * The O is a dial, like the gauge of a cruise control: its colours run round the ring from white at the lower left,
 * over the top, to a navy that is almost black at the lower right, each fading into the next. SVG cannot fade round a circle, so
 * the dial is a fan of slices, each a step further along the colours and each running on under the ones that follow
 * it, and the ring is painted with that fan. scripts/build-halftone.cjs is the one place that knows the ring, its
 * five pieces and the fan (it draws the same dial into the icon and the README's banner); here they are only put on
 * the page.
 *
 * The ring is one shape with one outline. Drawn as wedges side by side it let the background through wherever two
 * of them met, which on a small logo was every pixel of it.
 */
function Fan({ id }: { id: string }) {
  const middle = 50 + DIAL.edge;
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" x={-DIAL.edge} y={-DIAL.edge} width={2 * middle} height={2 * middle}>
      {DIAL.colours.map((fill, i) => (
        <path key={i} d={DIAL.slice} fill={fill} transform={`rotate(${DIAL.start + i * DIAL.step} ${middle} ${middle})`} />
      ))}
    </pattern>
  );
}

/*
 * The field of triangles that carries every fade of the brand (see scripts/build-halftone.cjs) lies over the dial
 * too, cut to its shape, and runs round all of it. Each triangle is painted in the colour the dial has a stretch
 * further on: strong on the blues, and on the white ever paler, until at the very end of the white the pattern is
 * all but gone. The layers are the triangles of one colour each.
 */
function Triangles({ id }: { id: string }) {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width={HALFTONE.width} height={HALFTONE.height} patternTransform={`scale(${HALFTONE.scale})`}>
      {HALFTONE.layers.map((layer) => (
        <path key={layer.fill} d={layer.d} fill={layer.fill} fillOpacity={HALFTONE.opacity} />
      ))}
    </pattern>
  );
}

const rimOf = (d: string) => <path d={d} fill="none" stroke={DIAL.rim.stroke} strokeOpacity={DIAL.rim.opacity} strokeWidth={DIAL.rim.width} strokeLinejoin="round" />;

/*
 * The corner cut off the T and the tip cut off the S wear the dial as well, laid out straight: white on the left
 * of each, through the blues, to the almost black on its right, where the rim still draws it, with the dial's
 * triangles all the way along.
 */
function Bits({ name }: { name: string }) {
  return (
    <>
      <defs>
        {BITS.map((bit, i) => (
          <linearGradient key={i} id={`${name}-bit${i}`} gradientUnits="userSpaceOnUse" x1={bit.fade.from} y1="0" x2={bit.fade.to} y2="0">
            {DIAL.stops.map(([place, colour]) => (
              <stop key={place} offset={place} stopColor={colour} />
            ))}
          </linearGradient>
        ))}
        {BITS.map(({ field }, i) => (
          <pattern key={i} id={`${name}-bit${i}-field`} patternUnits="userSpaceOnUse" x={field.x} y={field.y} width={field.width} height={field.height} patternTransform={`scale(${field.scale})`}>
            {field.layers.map((layer) => (
              <path key={layer.fill} d={layer.d} fill={layer.fill} fillOpacity={HALFTONE.opacity} />
            ))}
          </pattern>
        ))}
      </defs>
      {BITS.map((bit, i) => (
        <g key={i} className="logo__bit" transform={bit.move ? `translate(${bit.move.join(' ')})` : undefined}>
          <path d={bit.d} style={{ fill: `url(#${name}-bit${i}) ${DIAL.plain}` }} />
          <path d={bit.d} style={{ fill: `url(#${name}-bit${i}-field) none` }} />
          {rimOf(bit.rim)}
        </g>
      ))}
    </>
  );
}

/**
 * The two paints of a dial, under names no other logo on the page shares, and how a shape wears them. Both are
 * measured in the mark's own box, so pieces of the ring drawn apart still share one dial and one field. Should a
 * paint ever not be found, the ring is the colour halfway round the dial, and the field simply stays away.
 */
function usePaints() {
  const name = `ots-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const dial: CSSProperties = { fill: `url(#${name}-dial) ${DIAL.plain}` };
  const field: CSSProperties = { fill: `url(#${name}-field) none` };
  return {
    name,
    paints: (
      <defs>
        <Fan id={`${name}-dial`} />
        <Triangles id={`${name}-field`} />
      </defs>
    ),
    /** A piece of the ring wearing both. */
    wear: (d: string) => (
      <>
        <path d={d} style={dial} />
        <path d={d} style={field} />
      </>
    ),
    /**
     * The ring in one piece, with its rim: a hairline of light just inside the outline, like the bezel of a gauge.
     * Round the dark end it is what still draws the O where the ground behind is as dark as the dial.
     */
    whole: (
      <>
        <path d={DIAL.ring} style={dial} />
        <path d={DIAL.ring} style={field} />
        {rimOf(DIAL.rim.d)}
      </>
    ),
  };
}

/** The round mark on its own. */
export function LogoMark({ size = 28, className = '' }: { size?: number; className?: string }) {
  const { paints, whole } = usePaints();
  return (
    <svg className={`logo-mark ${className}`} viewBox="0 0 100 100" width={size} height={size} aria-hidden focusable="false">
      {paints}
      {whole}
    </svg>
  );
}

/** The full "OTS" wordmark. Height is the cap height; the nudged pieces overhang slightly. */
export function Logo({ height = 26 }: { height?: number }) {
  const { name, paints, whole } = usePaints();
  return (
    <svg className="logo" viewBox="-2 -8 280 118" height={(height * 118) / 100} width={(height * 280) / 100} role="img" aria-label="OTS" focusable="false">
      {paints}
      {whole}
      <path className="logo__letter" d={T_PATH} />
      <path className="logo__stroke" d={S_PATH} />
      <Bits name={name} />
    </svg>
  );
}

const INTRO_KEY = 'ots:intro-played';

/** Play the opening once per browser session (or whenever the address has ?intro in it). */
export function shouldPlayIntro(): boolean {
  try {
    return new URLSearchParams(window.location.search).has('intro') || sessionStorage.getItem(INTRO_KEY) === null;
  } catch {
    return true;
  }
}

/**
 * The opening: the O's five pieces start scattered across the screen, then fly
 * together into the mark — slice at the bottom included.
 */
export function Intro({ onDone }: { onDone: () => void }) {
  const [phase, setPhase] = useState<'fly' | 'set' | 'leave'>('fly');
  const { paints, wear, whole } = usePaints();

  // Where each piece starts: one per direction so they spread over the whole screen,
  // then shuffled so it is never the same piece in the same corner.
  const pieces = useMemo(() => {
    const spin = Math.random() * 360;
    const starts = DIAL.pieces.map((_, i) => {
      const angle = rad(spin + i * 72 + (Math.random() - 0.5) * 40);
      const turn = (90 + Math.random() * 200) * (Math.random() < 0.5 ? -1 : 1);
      return {
        '--x': `${(Math.cos(angle) * (24 + Math.random() * 20)).toFixed(1)}vw`,
        '--y': `${(Math.sin(angle) * (22 + Math.random() * 18)).toFixed(1)}vh`,
        '--r': `${turn.toFixed(0)}deg`,
        '--s': (0.8 + Math.random() * 0.7).toFixed(2),
      };
    }).sort(() => Math.random() - 0.5);
    return DIAL.pieces.map((d, i) => ({ d, style: { ...starts[i], '--d': `${i * 70}ms` } as CSSProperties }));
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(INTRO_KEY, '1');
    } catch {
      /* private mode: it will simply play again next time */
    }
  }, []);

  /*
   * From one phase to the next. The pieces fly by the clock of the browser's animations, and on a busy page that
   * clock starts some frames after a timer set here would. The ring in one piece takes the pieces' place, so it must
   * not come before the last of them has landed: that piece says so itself (see `landed`). The wait in 'fly' is only
   * for when no landing is heard of, long after the 1.8 seconds a flight takes: without movement, or in a tab nobody
   * is looking at.
   */
  useEffect(() => {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer =
      phase === 'fly'
        ? setTimeout(() => setPhase('set'), calm ? 0 : 2600)
        : phase === 'set'
          ? setTimeout(() => setPhase('leave'), calm ? 700 : 550)
          : setTimeout(onDone, calm ? 300 : 350);
    return () => clearTimeout(timer);
  }, [phase, onDone]);

  // Said by the last piece, which sets off last and so lands last.
  const landed = () => setPhase((now) => (now === 'fly' ? 'set' : now));

  return (
    <div className={`opening is-${phase}`} onClick={onDone} aria-hidden>
      <div className="opening__stage">
        {/* One dial and one field of triangles for all five pieces, so that both run unbroken through the ring once they have met. */}
        <svg className="opening__paint" width="0" height="0" focusable="false">
          {paints}
        </svg>
        {pieces.map((p, i) => (
          <svg key={i} className="opening__piece" viewBox="0 0 100 100" style={p.style} focusable="false" onAnimationEnd={i === pieces.length - 1 ? landed : undefined}>
            {wear(p.d)}
          </svg>
        ))}
        {/* Once the pieces have met, the one-piece mark takes their place so no seams show. */}
        <svg className="opening__whole" viewBox="0 0 100 100" focusable="false">
          {whole}
        </svg>
      </div>
    </div>
  );
}
