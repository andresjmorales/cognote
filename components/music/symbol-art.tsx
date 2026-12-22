import type { ReactNode } from "react";
import { SYMBOL_PATHS } from "@/lib/symbol-paths";

/**
 * Pictures for symbols that only make sense in context: a staccato dot needs a
 * note under it, and a whole rest and a half rest are the same block until you
 * see which side of the line it is on.
 *
 * Keyed by symbol id, not by the text stored with the symbol, because lesson
 * plans keep a copy of that text from the day they were written.
 *
 * Units are the glyphs' own: one staff space is 50, a notehead is 66.4 wide and
 * centred on y = 0. In note pictures the note is dimmed and the mark being
 * asked about is in the accent colour, so "What is this called?" can't be read
 * as a question about the note.
 */
interface SymbolArt {
  viewBox: readonly [x: number, y: number, width: number, height: number];
  /** Spoken description. Says what is drawn, never what it is called. */
  label: string;
  /** Drawn at this multiple of the requested height; bigger for busy pictures. */
  scale?: number;
  shapes: ReactNode;
}

const NOTE_WIDTH = 66.4;
const NOTE_CENTRE = NOTE_WIDTH / 2;
/** Where a stem-down quarter note ends. */
const STEM_END = 137.6;

function Glyph({ id, x = 0, y = 0 }: { id: string; x?: number; y?: number }) {
  return <path d={SYMBOL_PATHS[id].d} transform={`translate(${x} ${y})`} />;
}

/** A stem-down quarter note, so a mark above it sits beside the notehead. */
function DimNote({ x = 0, y = 0 }: { x?: number; y?: number }) {
  return (
    <g opacity={0.55}>
      <Glyph id="quarter-note-down" x={x} y={y} />
    </g>
  );
}

function Mark({ children }: { children: ReactNode }) {
  return <g className="fill-primary stroke-primary">{children}</g>;
}

/** A curve that is thin at the ends and full in the middle, as engraved. */
function Curve({
  from,
  to,
  rise,
}: {
  from: [number, number];
  to: [number, number];
  rise: number;
}) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const third = (x2 - x1) / 3;
  const thick = 11;
  return (
    <path
      strokeWidth={3}
      strokeLinejoin="round"
      d={
        `M${x1} ${y1} C${x1 + third} ${y1 - rise} ${x2 - third} ${y2 - rise} ${x2} ${y2} ` +
        `C${x2 - third} ${y2 - rise + thick} ${x1 + third} ${y1 - rise + thick} ${x1} ${y1}Z`
      }
    />
  );
}

function StaffLines({ width, ys }: { width: number; ys: number[] }) {
  return (
    <g opacity={0.3}>
      {ys.map((y) => (
        <rect key={y} x={0} y={y - 2.5} width={width} height={5} />
      ))}
    </g>
  );
}

/** The mark centred over a single note. `top` is how far up the mark reaches. */
function overNote(mark: ReactNode, top: number, halfWidth = 75) {
  return {
    viewBox: [
      NOTE_CENTRE - halfWidth,
      -top - 8,
      halfWidth * 2,
      top + 8 + STEM_END + 8,
    ] as const,
    scale: 2.2,
    shapes: (
      <>
        <DimNote />
        <Mark>{mark}</Mark>
      </>
    ),
  };
}

function timeSignature(top: string, bottom: string): SymbolArt {
  return {
    viewBox: [-14, -114, 122, 228],
    label: `The number ${top} above the number ${bottom}`,
    scale: 2,
    shapes: (
      <>
        <Glyph id={`time-digit-${top}`} y={-53} />
        <Glyph id={`time-digit-${bottom}`} y={53} />
      </>
    ),
  };
}

const PAIR_WIDTH = 330;
const PAIR_X: readonly [number, number] = [50, 214];

export const SYMBOL_ART: Record<string, SymbolArt> = {
  staccato: {
    label: "A quarter note with a dot above it",
    // Drawn a little larger than engraved, or it vanishes on a phone.
    ...overNote(<circle cx={NOTE_CENTRE} cy={-62} r={12} stroke="none" />, 74),
  },
  accent: {
    label: "A quarter note with a sideways wedge above it",
    ...overNote(
      <g stroke="none">
        <Glyph id="accent" x={-0.7} y={-46} />
      </g>,
      96
    ),
  },
  tenuto: {
    label: "A quarter note with a short line above it",
    ...overNote(
      <g stroke="none">
        <Glyph id="tenuto" x={-0.5} y={-52} />
      </g>,
      62
    ),
  },
  fermata: {
    label: "A quarter note with a dot under a curved arch above it",
    ...overNote(
      <g stroke="none">
        <Glyph id="fermata" x={NOTE_CENTRE - 60.8} y={-48} />
      </g>,
      115
    ),
  },
  legato: {
    label: "Two quarter notes on different lines joined by a curve",
    viewBox: [0, -118, PAIR_WIDTH, 316],
    scale: 2.4,
    shapes: (
      <>
        <StaffLines width={PAIR_WIDTH} ys={[-50, 0, 50, 100, 150]} />
        <DimNote x={PAIR_X[0]} y={50} />
        <DimNote x={PAIR_X[1]} y={0} />
        <Mark>
          <Curve
            from={[PAIR_X[0] + NOTE_CENTRE, 8]}
            to={[PAIR_X[1] + NOTE_CENTRE, -42]}
            rise={76}
          />
        </Mark>
      </>
    ),
  },
  tie: {
    label: "Two quarter notes on the same line joined by a curve",
    viewBox: [0, -118, PAIR_WIDTH, 316],
    scale: 2.4,
    shapes: (
      <>
        <StaffLines width={PAIR_WIDTH} ys={[-50, 0, 50, 100, 150]} />
        <DimNote x={PAIR_X[0]} />
        <DimNote x={PAIR_X[1]} />
        <Mark>
          <Curve
            from={[PAIR_X[0] + NOTE_WIDTH - 4, -36]}
            to={[PAIR_X[1] + 4, -36]}
            rise={42}
          />
        </Mark>
      </>
    ),
  },
  "whole-rest": {
    label: "A block hanging under a line",
    viewBox: [-42, -32, 140.4, 78],
    scale: 1.4,
    shapes: (
      <>
        <rect x={-34} y={-5} width={124.4} height={7} />
        <Glyph id="whole-rest" />
      </>
    ),
  },
  "half-rest": {
    label: "A block sitting on top of a line",
    viewBox: [-42, -46, 140.4, 78],
    scale: 1.4,
    shapes: (
      <>
        <rect x={-34} y={-2} width={124.4} height={7} />
        <Glyph id="half-rest" />
      </>
    ),
  },
  "time-sig-44": timeSignature("4", "4"),
  "time-sig-34": timeSignature("3", "4"),
  "time-sig-24": timeSignature("2", "4"),
};

/** Draws a symbol's picture `size` pixels high (times its own scale). */
export function SymbolArtwork({ art, size }: { art: SymbolArt; size: number }) {
  const [, , width, height] = art.viewBox;
  const drawnHeight = size * (art.scale ?? 1);
  return (
    <svg
      viewBox={art.viewBox.join(" ")}
      width={(drawnHeight * width) / height}
      height={drawnHeight}
      fill="currentColor"
      className="inline-block max-w-full"
      role="img"
      aria-label={art.label}
    >
      {art.shapes}
    </svg>
  );
}

function TopHat({ upsideDown }: { upsideDown: boolean }) {
  return (
    <svg
      viewBox="0 0 64 48"
      width={56}
      height={42}
      aria-hidden="true"
      className="shrink-0"
    >
      <g transform={upsideDown ? "rotate(180 32 24)" : undefined}>
        <path
          d="M17 7c0-2 30-2 30 0-1.5 10-1.5 20 0 31H17c1.5-11 1.5-21 0-31Z"
          fill="currentColor"
        />
        <path
          d="M15.9 29h32.2c.2 3 .5 5.500.9 8.500H15c.4-3 .7-5.500.9-8.500Z"
          className="fill-primary"
        />
        <path
          d="M3 36c4 3 11 3 14 2h30c3 1 10 1 14-2 1 3-3 7-9 7H12c-6 0-10-4-9-7Z"
          fill="currentColor"
        />
      </g>
    </svg>
  );
}

/** Ways to remember a symbol, by symbol id. */
const MEMORY_AIDS: Record<string, { picture: ReactNode; text: string }> = {
  "whole-rest": {
    picture: <TopHat upsideDown />,
    text: "Looks like an upside-down top hat, hanging from the line",
  },
  "half-rest": {
    picture: <TopHat upsideDown={false} />,
    text: "Looks like a top hat, sitting on the line",
  },
};

/** The picture teachers use to tell look-alike symbols apart, if there is one. */
export function SymbolMemoryAid({ symbolId }: { symbolId: string }) {
  const aid = MEMORY_AIDS[symbolId];
  if (!aid) return null;
  return (
    <div className="mt-3 flex items-center justify-center gap-3 text-left">
      {aid.picture}
      <p className="max-w-52 text-sm text-muted">{aid.text}</p>
    </div>
  );
}
