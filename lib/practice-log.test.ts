import { describe, expect, it } from "vitest";
import { formatMinutes, practiceLogTotals } from "./practice-log";

describe("practiceLogTotals", () => {
  it("counts seven days ending today, and a day with two entries once", () => {
    const entry = (practiced_on: string, minutes: number) => ({ practiced_on, minutes });
    expect(
      practiceLogTotals(
        [
          entry("2026-03-08", 20),
          entry("2026-03-08", 10),
          entry("2026-03-02", 15),
          entry("2026-03-01", 60),
        ],
        "2026-03-08"
      )
    ).toEqual({ minutes: 45, days: 2 });
  });
});

describe("formatMinutes", () => {
  it.each([
    [0, "0 min"],
    [45, "45 min"],
    [60, "1 h"],
    [95, "1 h 35 min"],
  ])("%i", (minutes, text) => expect(formatMinutes(minutes)).toBe(text));
});
