import { describe, expect, it } from "vitest";
import { SYMBOL_ART } from "@/components/music/symbol-art";
import { MUSICAL_SYMBOLS, getSymbolById } from "@/lib/symbols";

describe("SYMBOL_ART", () => {
  it.each(Object.keys(SYMBOL_ART))("%s draws a real symbol without naming it", (id) => {
    const symbol = getSymbolById(id);
    expect(symbol).toBeDefined();
    // The label is read aloud during a quiz: it must not give the answer.
    const label = SYMBOL_ART[id].label.toLowerCase();
    expect(label).not.toContain(symbol!.term.toLowerCase());
  });

  it("covers every symbol whose text only describes it in brackets", () => {
    const described = MUSICAL_SYMBOLS.filter((s) =>
      /\((above|between|dot|line|hangs|sits)/.test(s.symbol)
    );
    expect(described.length).toBeGreaterThan(0);
    for (const s of described) expect(SYMBOL_ART).toHaveProperty(s.id);
  });
});
