"use client";

import { SYMBOL_PATHS } from "@/lib/symbol-paths";
import { SYMBOL_ART, SymbolArtwork } from "./symbol-art";

/**
 * A musical symbol: its composed picture (symbol-art.tsx) if it has one, else
 * its Bravura glyph, else its text. The pictures are plain vector paths, so
 * nothing has to load first, and `currentColor` follows the theme.
 *
 * Text such as "• (dot above note)" shows the words in brackets as a caption,
 * and only when there is no picture to make the point.
 */
export function SymbolDisplay({
  symbolId,
  symbolText,
  size = 48,
}: {
  symbolId: string;
  symbolText: string;
  size?: number;
}) {
  const art = SYMBOL_ART[symbolId];
  if (art) return <SymbolArtwork art={art} size={size} />;

  const glyph = SYMBOL_PATHS[symbolId];
  if (glyph) {
    return (
      <svg
        viewBox={glyph.viewBox}
        width={size}
        height={size}
        fill="currentColor"
        className="inline-block"
        role="img"
        aria-label={symbolText}
      >
        <path d={glyph.d} />
      </svg>
    );
  }

  const caption = symbolText.match(/^(.+?)\s*(\(.+\))$/);
  return (
    <div className="flex flex-col items-center">
      <span className="text-4xl font-bold">{caption ? caption[1] : symbolText}</span>
      {caption && <span className="mt-1 text-base text-muted">{caption[2]}</span>}
    </div>
  );
}

/** Whether `SymbolDisplay` has a drawing for this symbol, not just its text. */
export function hasSymbolPicture(symbolId: string): boolean {
  return symbolId in SYMBOL_ART || symbolId in SYMBOL_PATHS;
}
