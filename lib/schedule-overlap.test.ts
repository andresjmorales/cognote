import { describe, expect, it } from "vitest";
import {
  describeOverlaps,
  hasOverlaps,
  parseConflictPolicy,
} from "@/lib/schedule-overlap";
import { occupiesTime } from "@/lib/schedule-grid";

describe("parseConflictPolicy", () => {
  it("accepts block, warn and omitted; rejects anything else", () => {
    expect(parseConflictPolicy("block")).toBe("block");
    expect(parseConflictPolicy("warn")).toBe("warn");
    expect(parseConflictPolicy(undefined)).toBeUndefined();
    expect(parseConflictPolicy("strict")).toBeNull();
  });
});

describe("occupiesTime", () => {
  it("frees the time of cancelled lessons only", () => {
    expect(occupiesTime(null)).toBe(true);
    expect(occupiesTime("attended")).toBe(true);
    expect(occupiesTime("no_show")).toBe(true);
    expect(occupiesTime("student_cancel")).toBe(false);
    expect(occupiesTime("teacher_cancel")).toBe(false);
  });
});

describe("describeOverlaps", () => {
  const lesson = (id: string, name: string) => ({
    id,
    studentName: name,
    startsAt: "2030-01-07T16:00:00.000Z",
    durationMinutes: 30,
  });

  it("names lessons with their time and events by title", () => {
    expect(
      describeOverlaps(
        {
          lessons: [lesson("a", "Maya")],
          events: [
            { id: "e", title: "Recital", startsAt: "", endsAt: null },
          ],
        },
        "UTC"
      )
    ).toBe("Maya (Mon, Jan 7 4:00 PM) and Recital");
  });

  it("summarizes long lists", () => {
    const text = describeOverlaps(
      {
        lessons: ["A", "B", "C", "D", "E"].map((n) => ({
          ...lesson(n, n),
          startsAt: `2030-01-0${"ABCDE".indexOf(n) + 1}T16:00:00.000Z`,
        })),
        events: [],
      },
      "UTC"
    );
    expect(text).toMatch(/ and 2 more$/);
  });

  it("hasOverlaps is false for empty or missing conflicts", () => {
    expect(hasOverlaps(undefined)).toBe(false);
    expect(hasOverlaps({ lessons: [], events: [] })).toBe(false);
  });
});
