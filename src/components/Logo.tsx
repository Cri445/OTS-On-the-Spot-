import { useEffect, useId, useMemo, useState, type CSSProperties } from 'react';
import { DIAL, HALFTONE } from '../lib/brand-art';

/*
 * The OTS logo, drawn rather than typed.
 *
 *  O — a ring with a trapezoid slice cut out of the bottom, read as a dial: its colours run round it.
 *  T — the bottom-left corner of the stem is sliced off and nudged outwards.
 *  S — the tip of the top terminal is sliced off and nudged outwards.
 *
 * Everything sits on a 100-unit cap height with 22-unit strokes.
 */

const rad = (deg: number) => (deg * Math.PI) / 180;
const point = (cx: number, cy: number, r: number, deg: number) => `${(cx + r * Math.cos(rad(deg))).toFixed(2)} ${(cy + r * Math.sin(rad(deg))).toFixed(2)}`;

/** A piece of a ring between two angles (degrees, clockwise, 0 = 3 o'clock). */
function ringPiece(cx: number, cy: number, outer: number, inner: number, from: number, to: number): string {
  const large = to - from > 180 ? 1 : 0;
  return `M${point(cx, cy, outer, from)}A${outer} ${outer} 0 ${large} 1 ${point(cx, cy, outer, to)}L${point(cx, cy, inner, to)}A${inner} ${inner} 0 ${large} 0 ${point(cx, cy, inner, from)}Z`;
}

const OUTER = 50;
const INNER = 28;
// The slice missing from the bottom spans 40°, centred on 6 o'clock (90°).
const RING_FROM = 110;
const RING_TO = 430;

const O_PATH = ringPiece(50, 50, OUTER, INNER, RING_FROM, RING_TO);

// For the opening animation the same ring is cut into five uneven pieces.
// Each overlaps the next by half a degree so no hairline shows once they meet.
const CUTS = [RING_FROM, 172, 238, 297, 365, RING_TO];
const O_PIECES = CUTS.slice(0, -1).map((from, i) => ringPiece(50, 50, OUTER, INNER, from, CUTS[i + 1] + (i < 4 ? 0.5 : 0)));

// T: bar 112–192, stem 141–163, with the stem's foot cut on a diagonal.
const T_PATH = 'M112 0H192V22H163V100L141 72V22H112Z';
const T_BIT = 'M134 79L156 107H134Z';

// S: two stacked arcs. The last 26° of the top terminal is a separate piece.
const S_PATH = `M${point(232.5, 30.5, 19.5, -61)}A19.5 19.5 0 1 0 232.5 50A19.5 19.5 0 1 1 ${point(232.5, 69.5, 19.5, 145)}`;
const S_BIT = ringPiece(232.5, 30.5, 30.5, 8.5, -61, -35);

/*
 * The O is a dial, like the gauge of a cruise control: its colours run round the ring from the lightest blue at the
 * lower left, over the top, to a deep blue at the lower right, each fading into the next. SVG cannot fade round a
 * circle, so the ring is drawn as thin wedges, each a step further along the colours (scripts/build-halftone.cjs
 * keeps them and draws the same dial into the icon and the README's banner).
 */
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** The colour a share of the way round the dial (0 to 1). */
function colourAt(stops: readonly string[], share: number): string {
  const place = Math.min(Math.max(share, 0), 1) * (stops.length - 1);
  const i = Math.min(Math.floor(place), stops.length - 2);
  const [from, to] = [channels(stops[i]), channels(stops[i + 1])];
  return `#${from.map((v, k) => Math.round(v + (to[k] - v) * (place - i)).toString(16).padStart(2, '0')).join('')}`;
}

type Wedge = { d: string; fill: string };
const WEDGE = 5; // degrees

/** The dial between two angles. Each wedge runs a little under the next, so that no hairline shows between them. */
function wedges(stops: readonly string[], from = RING_FROM, to = RING_TO): Wedge[] {
  const all: Wedge[] = [];
  for (let a = from; a < to - 0.01; a += WEDGE) {
    const b = Math.min(a + WEDGE, to);
    all.push({ d: ringPiece(50, 50, OUTER, INNER, a, Math.min(b + 0.6, to)), fill: colourAt(stops, ((a + b) / 2 - RING_FROM) / (RING_TO - RING_FROM)) });
  }
  return all;
}

const DIALS = {
  /** On the dark bar and tiles. */
  sky: wedges(DIAL.sky),
  /** On the opening's own blue: light all the way round, so the pieces stand out against it. */
  ice: wedges(DIAL.ice),
} as const;

// The five pieces of the opening, each with its own stretch of the dial.
const ICE_PIECES = CUTS.slice(0, -1).map((from, i) => wedges(DIAL.ice, from, CUTS[i + 1] + (i < 4 ? 0.5 : 0)));

function Dial({ paint }: { paint: readonly Wedge[] }) {
  return (
    <>
      {paint.map((wedge, i) => (
        <path key={i} d={wedge.d} fill={wedge.fill} />
      ))}
    </>
  );
}

/*
 * The field of triangles that carries every fade of the brand (see scripts/build-halftone.cjs) lies over the dial
 * too, cut to its shape: specks on its light side, all but whole on its dark side. It is measured in the mark's own
 * box, so pieces of the ring drawn apart still share one field.
 */
function Triangles({ id, fill = HALFTONE.fill }: { id: string; fill?: string }) {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width={HALFTONE.width} height={HALFTONE.height} patternTransform={`scale(${HALFTONE.scale})`}>
      <path d={HALFTONE.d} fill={fill} fillOpacity={HALFTONE.opacity} />
    </pattern>
  );
}

/** A name for a field of triangles that no other logo on the page shares, and the paint that uses it (it simply stays away should it ever not resolve). */
function useField(): { fieldId: string; field: CSSProperties } {
  const fieldId = `ots-field-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return { fieldId, field: { fill: `url(#${fieldId}) none` } };
}

/** The round mark on its own. */
export function LogoMark({ size = 28, className = '' }: { size?: number; className?: string }) {
  const { fieldId, field } = useField();
  return (
    <svg className={`logo-mark ${className}`} viewBox="0 0 100 100" width={size} height={size} aria-hidden focusable="false">
      <defs>
        <Triangles id={fieldId} />
      </defs>
      <Dial paint={DIALS.sky} />
      <path d={O_PATH} style={field} />
    </svg>
  );
}

/** The full "OTS" wordmark. Height is the cap height; the nudged pieces overhang slightly. */
export function Logo({ height = 26 }: { height?: number }) {
  const { fieldId, field } = useField();
  return (
    <svg className="logo" viewBox="-2 -8 280 118" height={(height * 118) / 100} width={(height * 280) / 100} role="img" aria-label="OTS" focusable="false">
      <defs>
        <Triangles id={fieldId} />
      </defs>
      <g className="logo__o">
        <Dial paint={DIALS.sky} />
      </g>
      <path d={O_PATH} style={field} />
      <path className="logo__letter" d={T_PATH} />
      <path className="logo__bit" d={T_BIT} />
      <path className="logo__stroke" d={S_PATH} />
      <path className="logo__bit" d={S_BIT} transform="translate(6 -4)" />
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
  const { fieldId, field } = useField();

  // Where each piece starts: one per direction so they spread over the whole screen,
  // then shuffled so it is never the same piece in the same corner.
  const pieces = useMemo(() => {
    const spin = Math.random() * 360;
    const starts = O_PIECES.map((_, i) => {
      const angle = rad(spin + i * 72 + (Math.random() - 0.5) * 40);
      const turn = (90 + Math.random() * 200) * (Math.random() < 0.5 ? -1 : 1);
      return {
        '--x': `${(Math.cos(angle) * (24 + Math.random() * 20)).toFixed(1)}vw`,
        '--y': `${(Math.sin(angle) * (22 + Math.random() * 18)).toFixed(1)}vh`,
        '--r': `${turn.toFixed(0)}deg`,
        '--s': (0.8 + Math.random() * 0.7).toFixed(2),
      };
    }).sort(() => Math.random() - 0.5);
    return O_PIECES.map((d, i) => ({ d, paint: ICE_PIECES[i], style: { ...starts[i], '--d': `${i * 70}ms` } as CSSProperties }));
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(INTRO_KEY, '1');
    } catch {
      /* private mode: it will simply play again next time */
    }
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timers = [
      setTimeout(() => setPhase('set'), calm ? 0 : 1800),
      setTimeout(() => setPhase('leave'), calm ? 700 : 2350),
      setTimeout(onDone, calm ? 1000 : 2700),
    ];
    return () => timers.forEach(clearTimeout);
  }, [onDone]);

  return (
    <div className={`opening is-${phase}`} onClick={onDone} aria-hidden>
      <div className="opening__stage">
        {/* One field of triangles for all five pieces, so that it runs unbroken through the ring once they have met. */}
        <svg className="opening__paint" width="0" height="0" focusable="false">
          <defs>
            <Triangles id={fieldId} fill="#3f8bf5" />
          </defs>
        </svg>
        {pieces.map((p, i) => (
          <svg key={i} className="opening__piece" viewBox="0 0 100 100" style={p.style} focusable="false">
            <Dial paint={p.paint} />
            <path d={p.d} style={field} />
          </svg>
        ))}
        {/* Once the pieces have met, the one-piece mark takes over so no seams show. */}
        <svg className="opening__whole" viewBox="0 0 100 100" focusable="false">
          <Dial paint={DIALS.ice} />
          <path d={O_PATH} style={field} />
        </svg>
      </div>
    </div>
  );
}
