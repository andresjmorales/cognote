import { describe, expect, it } from "vitest";
import { zonedTimeToUtc } from "@/lib/schedule";
import {
  buildGridMoveTarget,
  clampGridStart,
  findGridConflicts,
  getEventSegmentsForWeek,
  getGridCardSegmentsForWeek,
  getVisibleGridRange,
  gridScrollTopForAnchor,
  layoutGridCardSegments,
  localTimeToOffsetMinutes,
  minutesToHourLabel,
  minutesToTime,
  offsetMinutesToLocalTime,
  pickGridScrollAnchorMinutes,
  pickInitialDayIndex,
  snapToGrid,
  summarizeWeekLessons,
  timeToMinutes,
  type GridCardSegment,
  type GridEvent,
  type GridLesson,
} from "@/lib/schedule-grid";

const CHICAGO = "America/Chicago";
const weekStart = "2026-11-29";

const lesson = (overrides: Partial<GridLesson> = {}): GridLesson => ({
  id: "lesson-1",
  studentId: "student-1",
  lessonDate: "2026-11-30",
  startsAt: "2026-11-30T16:00:00.000Z",
  durationMinutes: 30,
  ...overrides,
});

const event = (overrides: Partial<GridEvent> = {}): GridEvent => ({
  id: "event-1",
  startsAt: "2026-11-30T17:00:00.000Z",
  endsAt: "2026-11-30T18:00:00.000Z",
  ...overrides,
});

interface TestGridCard {
  id: string;
  startsAt: string;
  endsAt: string | null;
}

function gridCardSegment(
  id: string,
  startWallMinutes: number,
  endWallMinutes: number,
  overrides: Partial<GridCardSegment<TestGridCard>> = {}
): GridCardSegment<TestGridCard> {
  const startsAt = new Date(
    Date.UTC(2026, 10, 30, 0, startWallMinutes)
  ).toISOString();
  const endsAt = new Date(
    Date.UTC(2026, 10, 30, 0, endWallMinutes)
  ).toISOString();
  return {
    item: { id, startsAt, endsAt },
    date: "2026-11-30",
    startsAt,
    endsAt,
    startWallMinutes,
    endWallMinutes,
    fold: null,
    isContinuation: false,
    ...overrides,
  };
}

function layoutById(
  segments: GridCardSegment<TestGridCard>[]
): Map<string, ReturnType<typeof layoutGridCardSegments<TestGridCard>>[number]> {
  return new Map(
    layoutGridCardSegments(segments).map((segment) => [
      segment.item.id,
      segment,
    ])
  );
}

describe("layoutGridCardSegments", () => {
  it("is total for empty and single-card inputs", () => {
    expect(layoutGridCardSegments([])).toEqual([]);
    expect(layoutById([gridCardSegment("only", 600, 630)]).get("only")).toMatchObject({
      leftPercent: 0,
      widthPercent: 100,
      lane: 0,
      laneCount: 1,
    });
  });

  it("gives non-overlapping and touching cards the full region width", () => {
    const layout = layoutById([
      gridCardSegment("b", 630, 660),
      gridCardSegment("a", 600, 630),
    ]);

    for (const id of ["a", "b"]) {
      expect(layout.get(id)).toMatchObject({
        leftPercent: 0,
        widthPercent: 100,
        lane: 0,
        laneCount: 1,
      });
    }
  });

  it("puts exactly overlapping cards in deterministic half-width lanes", () => {
    const layout = layoutById([
      gridCardSegment("b", 600, 630),
      gridCardSegment("a", 600, 630),
    ]);

    expect(layout.get("a")).toMatchObject({
      leftPercent: 0,
      widthPercent: 50,
      lane: 0,
      laneCount: 2,
    });
    expect(layout.get("b")).toMatchObject({
      leftPercent: 50,
      widthPercent: 50,
      lane: 1,
      laneCount: 2,
    });
  });

  it("uses three lanes for a three-card overlap cluster", () => {
    const layout = layoutById([
      gridCardSegment("c", 645, 705),
      gridCardSegment("a", 600, 660),
      gridCardSegment("b", 630, 690),
    ]);

    expect([layout.get("a")?.lane, layout.get("b")?.lane, layout.get("c")?.lane]).toEqual([
      0,
      1,
      2,
    ]);
    for (const id of ["a", "b", "c"]) {
      expect(layout.get(id)).toMatchObject({ laneCount: 3 });
      expect(layout.get(id)?.widthPercent).toBeCloseTo(100 / 3);
    }
  });

  it("keeps lane counts local to separate overlap clusters", () => {
    const layout = layoutById([
      gridCardSegment("cluster-b", 600, 630),
      gridCardSegment("lonely", 800, 830),
      gridCardSegment("cluster-d", 700, 730),
      gridCardSegment("cluster-a", 600, 630),
      gridCardSegment("cluster-c", 700, 730),
    ]);

    for (const id of ["cluster-a", "cluster-b", "cluster-c", "cluster-d"]) {
      expect(layout.get(id)).toMatchObject({ widthPercent: 50, laneCount: 2 });
    }
    expect(layout.get("lonely")).toMatchObject({
      leftPercent: 0,
      widthPercent: 100,
      lane: 0,
      laneCount: 1,
    });
  });

  it("keeps fold-before and fold-after cards in separate half-width regions", () => {
    const layout = layoutById([
      gridCardSegment("before", 60, 120, { fold: "before" }),
      gridCardSegment("after", 60, 75, { fold: "after" }),
    ]);

    expect(layout.get("before")).toMatchObject({
      leftPercent: 0,
      widthPercent: 50,
      lane: 0,
      laneCount: 1,
    });
    expect(layout.get("after")).toMatchObject({
      leftPercent: 50,
      widthPercent: 50,
      lane: 0,
      laneCount: 1,
    });
  });

  it("does not overlap cards on different local dates", () => {
    const layout = layoutById([
      gridCardSegment("monday", 600, 630),
      gridCardSegment("tuesday", 600, 630, { date: "2026-12-01" }),
    ]);

    expect(layout.get("monday")).toMatchObject({ widthPercent: 100, laneCount: 1 });
    expect(layout.get("tuesday")).toMatchObject({ widthPercent: 100, laneCount: 1 });
  });

  it("keeps 40 normal and 20-per-fold lanes positive and contiguous", () => {
    const segments = [
      ...Array.from({ length: 40 }, (_, index) =>
        gridCardSegment(`normal-${index}`, 600, 630)
      ),
      ...Array.from({ length: 20 }, (_, index) =>
        gridCardSegment(`before-${index}`, 60, 90, { fold: "before" })
      ),
      ...Array.from({ length: 20 }, (_, index) =>
        gridCardSegment(`after-${index}`, 60, 90, { fold: "after" })
      ),
    ];

    const layout = layoutGridCardSegments(segments);
    expect(layout).toHaveLength(80);

    const regions = [
      { fold: null, laneCount: 40, left: 0, width: 100 },
      { fold: "before", laneCount: 20, left: 0, width: 50 },
      { fold: "after", laneCount: 20, left: 50, width: 50 },
    ] as const;

    for (const region of regions) {
      const regionLayout = layout
        .filter((segment) => segment.fold === region.fold)
        .sort((left, right) => left.lane - right.lane);
      expect(regionLayout).toHaveLength(region.laneCount);

      let nextLeftPercent = region.left;
      for (const card of regionLayout) {
        expect(card.laneCount).toBe(region.laneCount);
        expect(card.widthPercent).toBeGreaterThan(0);
        expect(card.widthPercent).toBeCloseTo(region.width / region.laneCount);
        expect(card.leftPercent).toBeCloseTo(nextLeftPercent);
        nextLeftPercent += card.widthPercent;
      }
      expect(nextLeftPercent).toBeCloseTo(region.left + region.width);
    }
  });
});

describe("grid time helpers", () => {
  it("converts between HH:mm and minutes after midnight", () => {
    expect(timeToMinutes("08:15")).toBe(495);
    expect(minutesToTime(495)).toBe("08:15");
    expect(minutesToTime(0)).toBe("00:00");
    expect(minutesToTime(1439)).toBe("23:59");
  });

  it("labels the hour gutter in 12-hour time", () => {
    expect(minutesToHourLabel(0)).toBe("12 AM");
    expect(minutesToHourLabel(480)).toBe("8 AM");
    expect(minutesToHourLabel(720)).toBe("12 PM");
    expect(minutesToHourLabel(960)).toBe("4 PM");
    expect(minutesToHourLabel(1380)).toBe("11 PM");
  });

  it("snaps to 15-minute increments", () => {
    expect(snapToGrid(497)).toBe(495);
    expect(snapToGrid(502)).toBe(495);
    expect(snapToGrid(503)).toBe(510);
  });
});

describe("clampGridStart", () => {
  const range = { startOffsetMinutes: 480, endOffsetMinutes: 1200 };

  it("preserves a valid start inside the range", () => {
    expect(clampGridStart(600, 60, range)).toBe(600);
  });

  it("clamps the start so the full duration stays inside the range", () => {
    expect(clampGridStart(1180, 30, range)).toBe(1170);
  });

  it("clamps a start below the range to the range start", () => {
    expect(clampGridStart(420, 30, range)).toBe(480);
  });

  it("clamps to the range start when the duration exceeds the range length", () => {
    expect(clampGridStart(900, 800, range)).toBe(480);
  });
});

describe("buildGridMoveTarget", () => {
  const validInput = {
    weekStart,
    dayIndex: 1,
    startOffsetMinutes: 630,
    durationMinutes: 30,
    timeZone: CHICAGO,
  };

  it("builds a normal Chicago move target", () => {
    expect(buildGridMoveTarget(validInput)).toEqual({
      date: "2026-11-30",
      time: "10:30",
      durationMinutes: 30,
      startsAt: "2026-11-30T16:30:00.000Z",
    });
  });

  it("snaps the elapsed offset before building the target", () => {
    expect(
      buildGridMoveTarget({ ...validInput, startOffsetMinutes: 628 })
    ).toEqual({
      date: "2026-11-30",
      time: "10:30",
      durationMinutes: 30,
      startsAt: "2026-11-30T16:30:00.000Z",
    });
  });

  it("uses elapsed minutes across spring-forward", () => {
    expect(
      buildGridMoveTarget({
        weekStart: "2026-03-08",
        dayIndex: 0,
        startOffsetMinutes: 150,
        durationMinutes: 30,
        timeZone: CHICAGO,
      })
    ).toEqual({
      date: "2026-03-08",
      time: "03:30",
      durationMinutes: 30,
      startsAt: "2026-03-08T08:30:00.000Z",
    });
  });

  it("builds the first 01:15 across fall-back", () => {
    expect(
      buildGridMoveTarget({
        weekStart: "2026-11-01",
        dayIndex: 0,
        startOffsetMinutes: 75,
        durationMinutes: 30,
        timeZone: CHICAGO,
      })
    ).toEqual({
      date: "2026-11-01",
      time: "01:15",
      durationMinutes: 30,
      startsAt: "2026-11-01T06:15:00.000Z",
    });
  });

  it("builds the second 01:15 across fall-back", () => {
    expect(
      buildGridMoveTarget({
        weekStart: "2026-11-01",
        dayIndex: 0,
        startOffsetMinutes: 135,
        durationMinutes: 30,
        timeZone: CHICAGO,
      })
    ).toEqual({
      date: "2026-11-01",
      time: "01:15",
      durationMinutes: 30,
      startsAt: "2026-11-01T07:15:00.000Z",
    });
  });

  it.each(["not-a-date", "2026-02-30"])(
    "throws RangeError for invalid weekStart %s",
    (invalidWeekStart) => {
      expect(() =>
        buildGridMoveTarget({ ...validInput, weekStart: invalidWeekStart })
      ).toThrowError(RangeError);
    }
  );

  it.each([-1, 7, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "throws RangeError for invalid dayIndex %s",
    (invalidDayIndex) => {
      expect(() =>
        buildGridMoveTarget({ ...validInput, dayIndex: invalidDayIndex })
      ).toThrowError(RangeError);
    }
  );

  it.each([0, -30, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "throws RangeError for invalid durationMinutes %s",
    (invalidDurationMinutes) => {
      expect(() =>
        buildGridMoveTarget({
          ...validInput,
          durationMinutes: invalidDurationMinutes,
        })
      ).toThrowError(RangeError);
    }
  );
});

describe("getVisibleGridRange", () => {
  it("uses at least 8 AM through 8 PM", () => {
    expect(getVisibleGridRange(weekStart, [lesson()], [], CHICAGO)).toEqual({
      startMinutes: 480,
      endMinutes: 1200,
    });
  });

  it("expands down to the hour for an early lesson", () => {
    const early = lesson({
      startsAt: "2026-11-30T13:07:00.000Z", // 07:07 in Chicago
      durationMinutes: 30,
    });
    expect(getVisibleGridRange(weekStart, [early], [], CHICAGO)).toEqual({
      startMinutes: 420,
      endMinutes: 1200,
    });
  });

  it("expands up to the hour for a late event", () => {
    const late = event({
      startsAt: "2026-12-01T02:41:00.000Z", // 20:41 in Chicago
      endsAt: "2026-12-01T03:16:00.000Z", // 21:16 in Chicago
    });
    expect(getVisibleGridRange(weekStart, [], [late], CHICAGO)).toEqual({
      startMinutes: 480,
      endMinutes: 1320,
    });
  });

  it("derives the range from precomputed card segments", () => {
    const late = event({
      startsAt: "2026-12-01T02:41:00.000Z",
      endsAt: "2026-12-01T03:16:00.000Z",
    });
    const precomputedSegments = getGridCardSegmentsForWeek(
      weekStart,
      [
        {
          id: "early-precomputed",
          startsAt: "2026-11-30T13:07:00.000Z",
          endsAt: "2026-11-30T13:37:00.000Z",
        },
      ],
      CHICAGO
    );

    expect(
      getVisibleGridRange(weekStart, [], [late], CHICAGO, precomputedSegments)
    ).toEqual({
      startMinutes: 420,
      endMinutes: 1200,
    });
  });
});

describe("elapsed coordinate helpers", () => {
  it("round-trips a normal Chicago wall-clock time", () => {
    const offsetMinutes = localTimeToOffsetMinutes(
      "2026-11-30",
      "10:15",
      CHICAGO
    );

    expect(offsetMinutes).toBe(615);
    expect(
      offsetMinutesToLocalTime("2026-11-30", offsetMinutes, CHICAGO)
    ).toEqual({
      date: "2026-11-30",
      time: "10:15",
      startsAt: "2026-11-30T16:15:00.000Z",
    });
  });

  it("normalizes a nonexistent spring-forward wall-clock time", () => {
    const offsetMinutes = localTimeToOffsetMinutes(
      "2026-03-08",
      "02:30",
      CHICAGO
    );

    expect(offsetMinutes).toBe(90);
    expect(
      offsetMinutesToLocalTime("2026-03-08", offsetMinutes, CHICAGO)
    ).toEqual({
      date: "2026-03-08",
      time: "01:30",
      startsAt: "2026-03-08T07:30:00.000Z",
    });
  });

  it("returns the local date when an offset crosses midnight", () => {
    expect(
      offsetMinutesToLocalTime("2026-11-30", 24 * 60, CHICAGO)
    ).toEqual({
      date: "2026-12-01",
      time: "00:00",
      startsAt: "2026-12-01T06:00:00.000Z",
    });
  });
});

describe("getVisibleGridRange DST and validation", () => {
  it("uses the actual lesson end instant across spring-forward", () => {
    const dstLesson = lesson({
      lessonDate: "2026-03-08",
      startsAt: "2026-03-08T07:30:00.000Z", // 01:30 CST
      durationMinutes: 1140, // ends at 21:30 CDT
    });

    expect(
      getVisibleGridRange("2026-03-08", [dstLesson], [], CHICAGO)
    ).toEqual({
      startMinutes: 60,
      endMinutes: 1320,
    });
  });

  it("keeps a spring-forward lesson on the wall-clock range", () => {
    const dstLesson = lesson({
      lessonDate: "2026-03-08",
      startsAt: "2026-03-08T07:30:00.000Z", // 01:30 CST
      durationMinutes: 60, // 03:30 CDT after the missing hour
    });

    expect(
      getVisibleGridRange("2026-03-08", [dstLesson], [], CHICAGO)
    ).toEqual({
      startMinutes: 60,
      endMinutes: 1200,
    });
  });

  it("includes every segment of a fall-back lesson in the range", () => {
    const dstLesson = lesson({
      lessonDate: "2026-11-01",
      startsAt: "2026-11-01T06:45:00.000Z", // 01:45 CDT
      durationMinutes: 30, // 01:15 CST
    });

    expect(
      getVisibleGridRange("2026-11-01", [dstLesson], [], CHICAGO)
    ).toEqual({
      startMinutes: 60,
      endMinutes: 1200,
    });
  });

  it("uses wall-clock rather than elapsed minutes for the second fall-back occurrence", () => {
    const dstLesson = lesson({
      lessonDate: "2026-11-01",
      startsAt: "2026-11-01T07:15:00.000Z", // second 01:15 CST
      durationMinutes: 90,
    });

    expect(
      getVisibleGridRange("2026-11-01", [dstLesson], [], CHICAGO)
    ).toEqual({
      startMinutes: 60,
      endMinutes: 1200,
    });
  });

  it("keeps the event range in wall-clock minutes on spring-forward day", () => {
    const dstEvent = event({
      startsAt: "2026-03-09T00:30:00.000Z", // 19:30 CDT on Mar 8
      endsAt: "2026-03-09T01:30:00.000Z", // 20:30 CDT on Mar 8
    });

    expect(
      getVisibleGridRange("2026-03-08", [], [dstEvent], CHICAGO)
    ).toEqual({
      startMinutes: 480,
      endMinutes: 1260,
    });
  });

  it("includes a cross-midnight lesson continuation in the visible range", () => {
    const midnightLesson = lesson({
      lessonDate: "2026-11-30",
      startsAt: "2026-12-01T05:45:00.000Z", // 23:45 CST on Nov 30
      durationMinutes: 30, // ends at 00:15 CST the next day
    });

    expect(getVisibleGridRange(weekStart, [midnightLesson], [], CHICAGO)).toEqual(
      {
        startMinutes: 0,
        endMinutes: 1440,
      }
    );
  });

  it("skips lessons with invalid timestamps or durations", () => {
    const invalidLessons = [
      lesson({ startsAt: "not-a-timestamp" }),
      lesson({ durationMinutes: Number.NaN }),
      lesson({ durationMinutes: Number.POSITIVE_INFINITY }),
      lesson({ durationMinutes: 0.5 }),
      lesson({ durationMinutes: 0 }),
      lesson({ durationMinutes: -30 }),
    ];

    expect(
      getVisibleGridRange(weekStart, invalidLessons, [], CHICAGO)
    ).toEqual({
      startMinutes: 480,
      endMinutes: 1200,
    });
  });
});

describe("getGridCardSegmentsForWeek", () => {
  it("keeps a normal interval on the studio-local wall-clock axis", () => {
    const item = {
      id: "normal",
      startsAt: "2026-11-30T16:00:00.000Z",
      endsAt: "2026-11-30T17:00:00.000Z",
    };

    expect(
      getGridCardSegmentsForWeek(weekStart, [item], CHICAGO)
    ).toEqual([
      {
        item,
        date: "2026-11-30",
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        startWallMinutes: 600,
        endWallMinutes: 660,
        fold: null,
        isContinuation: false,
      },
    ]);
  });

  it("splits a timed event at local midnight and marks the continuation", () => {
    const item = {
      id: "overnight-event",
      startsAt: "2026-12-01T05:30:00.000Z",
      endsAt: "2026-12-01T06:30:00.000Z",
    };

    expect(
      getGridCardSegmentsForWeek(weekStart, [item], CHICAGO)
    ).toEqual([
      {
        item,
        date: "2026-11-30",
        startsAt: item.startsAt,
        endsAt: "2026-12-01T06:00:00.000Z",
        startWallMinutes: 1410,
        endWallMinutes: 1440,
        fold: null,
        isContinuation: false,
      },
      {
        item,
        date: "2026-12-01",
        startsAt: "2026-12-01T06:00:00.000Z",
        endsAt: item.endsAt,
        startWallMinutes: 0,
        endWallMinutes: 30,
        fold: null,
        isContinuation: true,
      },
    ]);
  });

  it("splits a lesson at local midnight and marks the continuation", () => {
    const item = {
      id: "overnight-lesson",
      startsAt: "2026-12-01T05:45:00.000Z",
      endsAt: "2026-12-01T06:15:00.000Z",
    };

    expect(
      getGridCardSegmentsForWeek(weekStart, [item], CHICAGO)
    ).toEqual([
      expect.objectContaining({
        item,
        date: "2026-11-30",
        startsAt: item.startsAt,
        endsAt: "2026-12-01T06:00:00.000Z",
        startWallMinutes: 1425,
        endWallMinutes: 1440,
        fold: null,
        isContinuation: false,
      }),
      expect.objectContaining({
        item,
        date: "2026-12-01",
        startsAt: "2026-12-01T06:00:00.000Z",
        endsAt: item.endsAt,
        startWallMinutes: 0,
        endWallMinutes: 15,
        fold: null,
        isContinuation: true,
      }),
    ]);
  });

  it("clips items to the visible week boundaries", () => {
    const item = {
      id: "whole-week",
      startsAt: "2026-11-29T05:30:00.000Z",
      endsAt: "2026-12-07T06:30:00.000Z",
    };

    const segments = getGridCardSegmentsForWeek(
      weekStart,
      [item],
      CHICAGO
    );

    expect(segments).toHaveLength(7);
    expect(segments[0]).toMatchObject({
      date: weekStart,
      startsAt: "2026-11-29T06:00:00.000Z",
      startWallMinutes: 0,
      endWallMinutes: 1440,
      isContinuation: true,
    });
    expect(segments[segments.length - 1]).toMatchObject({
      date: "2026-12-05",
      endsAt: "2026-12-06T06:00:00.000Z",
      startWallMinutes: 0,
      endWallMinutes: 1440,
      isContinuation: true,
    });
  });

  it("gives a point event a 15-minute visual block", () => {
    const item = {
      id: "point",
      startsAt: "2026-11-30T17:00:00.000Z",
      endsAt: null,
    };

    expect(
      getGridCardSegmentsForWeek(weekStart, [item], CHICAGO)
    ).toEqual([
      {
        item,
        date: "2026-11-30",
        startsAt: item.startsAt,
        endsAt: "2026-11-30T17:15:00.000Z",
        startWallMinutes: 660,
        endWallMinutes: 675,
        fold: null,
        isContinuation: false,
      },
    ]);
  });

  it("keeps a spring-forward interval as one 01:30–03:30 wall segment", () => {
    const item = {
      id: "spring-forward",
      startsAt: "2026-03-08T07:30:00.000Z",
      endsAt: "2026-03-08T08:30:00.000Z",
    };

    expect(
      getGridCardSegmentsForWeek("2026-03-08", [item], CHICAGO)
    ).toEqual([
      expect.objectContaining({
        item,
        date: "2026-03-08",
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        startWallMinutes: 90,
        endWallMinutes: 210,
        fold: null,
        isContinuation: false,
      }),
    ]);
  });

  it("splits a fall-back interval into normal, before-fold, and after-fold segments", () => {
    const item = {
      id: "fall-back",
      startsAt: "2026-11-01T05:30:00.000Z",
      endsAt: "2026-11-01T07:15:00.000Z",
    };

    expect(
      getGridCardSegmentsForWeek("2026-11-01", [item], CHICAGO)
    ).toEqual([
      expect.objectContaining({
        item,
        date: "2026-11-01",
        startsAt: item.startsAt,
        endsAt: "2026-11-01T06:00:00.000Z",
        startWallMinutes: 30,
        endWallMinutes: 60,
        fold: null,
        isContinuation: false,
      }),
      expect.objectContaining({
        item,
        date: "2026-11-01",
        startsAt: "2026-11-01T06:00:00.000Z",
        endsAt: "2026-11-01T07:00:00.000Z",
        startWallMinutes: 60,
        endWallMinutes: 120,
        fold: "before",
        isContinuation: true,
      }),
      expect.objectContaining({
        item,
        date: "2026-11-01",
        startsAt: "2026-11-01T07:00:00.000Z",
        endsAt: item.endsAt,
        startWallMinutes: 60,
        endWallMinutes: 75,
        fold: "after",
        isContinuation: true,
      }),
    ]);
  });

  it("splits an interval beginning inside the first repeated hour", () => {
    const item = {
      id: "fall-back-second",
      startsAt: "2026-11-01T06:45:00.000Z",
      endsAt: "2026-11-01T07:15:00.000Z",
    };

    expect(
      getGridCardSegmentsForWeek("2026-11-01", [item], CHICAGO)
    ).toEqual([
      expect.objectContaining({
        item,
        startsAt: item.startsAt,
        endsAt: "2026-11-01T07:00:00.000Z",
        startWallMinutes: 105,
        endWallMinutes: 120,
        fold: "before",
        isContinuation: false,
      }),
      expect.objectContaining({
        item,
        startsAt: "2026-11-01T07:00:00.000Z",
        endsAt: item.endsAt,
        startWallMinutes: 60,
        endWallMinutes: 75,
        fold: "after",
        isContinuation: true,
      }),
    ]);
  });

  it("keeps repeated fall-back segmentation correct for the same week and timezone", () => {
    const items = [
      {
        id: "cached-fold",
        startsAt: "2026-11-01T05:30:00.000Z",
        endsAt: "2026-11-01T07:15:00.000Z",
      },
      {
        id: "cached-midnight",
        startsAt: "2026-11-02T05:45:00.000Z",
        endsAt: "2026-11-02T06:15:00.000Z",
      },
    ];

    const first = getGridCardSegmentsForWeek("2026-11-01", items, CHICAGO);
    const second = getGridCardSegmentsForWeek("2026-11-01", items, CHICAGO);

    expect(second).toEqual(first);
    expect(second).toHaveLength(5);
    expect(second.map(({ item, fold, isContinuation }) => ({
      id: item.id,
      fold,
      isContinuation,
    }))).toEqual([
      { id: "cached-fold", fold: null, isContinuation: false },
      { id: "cached-fold", fold: "before", isContinuation: true },
      { id: "cached-fold", fold: "after", isContinuation: true },
      { id: "cached-midnight", fold: null, isContinuation: false },
      { id: "cached-midnight", fold: null, isContinuation: true },
    ]);
  });

  it("orders segments deterministically by date, start instant, then item id", () => {
    const items = [
      {
        id: "b",
        startsAt: "2026-11-30T16:00:00.000Z",
        endsAt: "2026-11-30T16:15:00.000Z",
      },
      {
        id: "a",
        startsAt: "2026-11-30T16:00:00.000Z",
        endsAt: "2026-11-30T16:15:00.000Z",
      },
      {
        id: "early",
        startsAt: "2026-11-30T15:00:00.000Z",
        endsAt: "2026-11-30T15:15:00.000Z",
      },
    ];

    expect(
      getGridCardSegmentsForWeek(weekStart, items, CHICAGO).map(
        (segment) => segment.item.id
      )
    ).toEqual(["early", "a", "b"]);
  });
});

describe("getEventSegmentsForWeek", () => {
  it("splits an event at local midnight into positive-length segments", () => {
    const segments = getEventSegmentsForWeek(
      weekStart,
      [
        event({
          startsAt: "2026-12-01T05:30:00.000Z", // 23:30 CST on Nov 30
          endsAt: "2026-12-01T06:30:00.000Z", // 00:30 CST on Dec 1
        }),
      ],
      CHICAGO
    );

    expect(
      segments.map(
        ({ date, startOffsetMinutes, endOffsetMinutes }) => ({
          date,
          startOffsetMinutes,
          endOffsetMinutes,
        })
      )
    ).toEqual([
      {
        date: "2026-11-30",
        startOffsetMinutes: 1410,
        endOffsetMinutes: 1440,
      },
      {
        date: "2026-12-01",
        startOffsetMinutes: 0,
        endOffsetMinutes: 30,
      },
    ]);
    expect(
      segments.every((segment) => segment.endOffsetMinutes > segment.startOffsetMinutes)
    ).toBe(true);
  });

  it("clips events to the week boundaries", () => {
    const segments = getEventSegmentsForWeek(
      weekStart,
      [
        event({
          startsAt: "2026-11-29T04:00:00.000Z", // before the local week starts
          endsAt: "2026-12-06T08:00:00.000Z", // after the local week ends
        }),
      ],
      CHICAGO
    );

    expect(segments).toHaveLength(7);
    expect(segments[0]).toMatchObject({
      date: "2026-11-29",
      startOffsetMinutes: 0,
      endOffsetMinutes: 1440,
    });
    expect(segments[segments.length - 1]).toMatchObject({
      date: "2026-12-05",
      startOffsetMinutes: 0,
      endOffsetMinutes: 1440,
    });
    expect(
      segments.every((segment) => segment.endOffsetMinutes > segment.startOffsetMinutes)
    ).toBe(true);
  });

  it("gives a 23:45 point event a 15-minute block ending at local day end", () => {
    const segments = getEventSegmentsForWeek(
      weekStart,
      [
        event({
          startsAt: "2026-12-01T05:45:00.000Z", // 23:45 CST on Nov 30
          endsAt: null,
        }),
      ],
      CHICAGO
    );

    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      date: "2026-11-30",
      startOffsetMinutes: 1425,
      endOffsetMinutes: 1440,
    });
  });

  it("preserves 60 elapsed minutes across spring-forward", () => {
    const segments = getEventSegmentsForWeek(
      "2026-03-08",
      [
        event({
          startsAt: "2026-03-08T07:30:00.000Z", // 01:30 CST
          endsAt: "2026-03-08T08:30:00.000Z", // 03:30 CDT
        }),
      ],
      CHICAGO
    );

    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      date: "2026-03-08",
      startOffsetMinutes: 90,
      endOffsetMinutes: 150,
    });
  });

  it("preserves 105 elapsed minutes across fall-back", () => {
    const segments = getEventSegmentsForWeek(
      "2026-11-01",
      [
        event({
          startsAt: "2026-11-01T05:30:00.000Z", // 00:30 CDT
          endsAt: "2026-11-01T07:15:00.000Z", // 01:15 CST
        }),
      ],
      CHICAGO
    );

    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      date: "2026-11-01",
      startOffsetMinutes: 30,
      endOffsetMinutes: 135,
    });
  });

  it("skips invalid and non-positive events without throwing", () => {
    const invalidEvents = [
      event({ startsAt: "not-a-timestamp", endsAt: null }),
      event({ startsAt: "not-a-timestamp" }),
      event({ endsAt: "not-a-timestamp" }),
      event({ endsAt: "" }),
      event({ endsAt: "2026-11-30T17:00:00.000Z" }),
      event({
        startsAt: "2026-11-30T18:00:00.000Z",
        endsAt: "2026-11-30T17:00:00.000Z",
      }),
    ];

    expect(
      getEventSegmentsForWeek(weekStart, invalidEvents, CHICAGO)
    ).toEqual([]);
    expect(
      getVisibleGridRange(weekStart, [], invalidEvents, CHICAGO)
    ).toEqual({
      startMinutes: 480,
      endMinutes: 1200,
    });
  });
});

describe("weekStart validation", () => {
  it.each(["not-a-date", "2026-02-30"])(
    "throws RangeError for invalid weekStart %s",
    (invalidWeekStart) => {
      expect(() =>
        getVisibleGridRange(invalidWeekStart, [], [], CHICAGO)
      ).toThrowError(RangeError);
      expect(() =>
        getEventSegmentsForWeek(invalidWeekStart, [], CHICAGO)
      ).toThrowError(RangeError);
      expect(() =>
        getVisibleGridRange(invalidWeekStart, [], [], CHICAGO)
      ).toThrow("weekStart must be a valid YYYY-MM-DD date");
    }
  );
});

describe("findGridConflicts", () => {
  const target = {
    lessonId: "lesson-1",
    studentId: "student-1",
    startsAt: "2026-11-30T17:00:00.000Z",
    durationMinutes: 30,
  };

  it("excludes the moving lesson and treats touching lesson intervals as clear", () => {
    const moving = lesson({ startsAt: target.startsAt });
    const touchingBefore = lesson({
      id: "lesson-before",
      startsAt: "2026-11-30T16:30:00.000Z",
      durationMinutes: 30,
    });
    const touchingAfter = lesson({
      id: "lesson-after",
      startsAt: "2026-11-30T17:30:00.000Z",
      durationMinutes: 30,
    });

    expect(
      findGridConflicts(target, [moving, touchingBefore, touchingAfter], [])
    ).toEqual({ lessons: [], events: [] });
  });

  it("returns overlapping lessons with their IDs and original objects", () => {
    const overlappingBefore = lesson({
      id: "overlap-before",
      startsAt: "2026-11-30T16:45:00.000Z",
      durationMinutes: 30,
    });
    const overlappingAfter = lesson({
      id: "overlap-after",
      startsAt: "2026-11-30T17:15:00.000Z",
      durationMinutes: 30,
    });

    const conflicts = findGridConflicts(
      target,
      [overlappingBefore, overlappingAfter],
      []
    );

    expect(conflicts.lessons.map(({ id }) => id)).toEqual([
      "overlap-before",
      "overlap-after",
    ]);
    expect(conflicts.lessons[0]).toBe(overlappingBefore);
    expect(conflicts.lessons[1]).toBe(overlappingAfter);
  });

  it("detects timed event overlap but not touching events", () => {
    const touchingBefore = event({
      id: "event-before",
      startsAt: "2026-11-30T16:30:00.000Z",
      endsAt: target.startsAt,
    });
    const overlapping = event({
      id: "event-overlap",
      startsAt: "2026-11-30T16:45:00.000Z",
      endsAt: "2026-11-30T17:15:00.000Z",
    });
    const touchingAfter = event({
      id: "event-after",
      startsAt: "2026-11-30T17:30:00.000Z",
      endsAt: "2026-11-30T18:00:00.000Z",
    });

    const conflicts = findGridConflicts(
      target,
      [],
      [touchingBefore, overlapping, touchingAfter]
    );

    expect(conflicts.events.map(({ id }) => id)).toEqual(["event-overlap"]);
    expect(conflicts.events[0]).toBe(overlapping);
  });

  it("includes point events at the target start and inside, but not at its end", () => {
    const atStart = event({
      id: "point-start",
      startsAt: target.startsAt,
      endsAt: null,
    });
    const inside = event({
      id: "point-inside",
      startsAt: "2026-11-30T17:15:00.000Z",
      endsAt: null,
    });
    const atEnd = event({
      id: "point-end",
      startsAt: "2026-11-30T17:30:00.000Z",
      endsAt: null,
    });

    const conflicts = findGridConflicts(target, [], [atStart, inside, atEnd]);

    expect(conflicts.events.map(({ id }) => id)).toEqual([
      "point-start",
      "point-inside",
    ]);
    expect(conflicts.events[0]).toBe(atStart);
    expect(conflicts.events[1]).toBe(inside);
  });

  it("uses absolute intervals for an event crossing local midnight", () => {
    const crossingMidnight = event({
      startsAt: "2026-12-01T05:50:00.000Z", // 23:50 CST on Nov 30
      endsAt: "2026-12-01T06:10:00.000Z", // 00:10 CST on Dec 1
    });

    const conflicts = findGridConflicts(
      {
        ...target,
        startsAt: "2026-12-01T06:00:00.000Z", // 00:00 CST on Dec 1
        durationMinutes: 5,
      },
      [],
      [crossingMidnight]
    );

    expect(conflicts.events.map(({ id }) => id)).toEqual([crossingMidnight.id]);
    expect(conflicts.events[0]).toBe(crossingMidnight);
  });

  it.each(["not-a-timestamp", ""])(
    "throws RangeError for invalid target startsAt %j",
    (startsAt) => {
      expect(() => findGridConflicts({ ...target, startsAt }, [], [])).toThrowError(
        RangeError
      );
    }
  );

  it.each([0, -30, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "throws RangeError for invalid target durationMinutes %s",
    (durationMinutes) => {
      expect(() =>
        findGridConflicts({ ...target, durationMinutes }, [], [])
      ).toThrowError(RangeError);
    }
  );

  it("skips invalid lesson and event rows without throwing", () => {
    const invalidLessons = [
      lesson({ id: "invalid-start", startsAt: "not-a-timestamp" }),
      lesson({ id: "nan-duration", durationMinutes: Number.NaN }),
      lesson({
        id: "infinite-duration",
        durationMinutes: Number.POSITIVE_INFINITY,
      }),
      lesson({ id: "fractional-duration", durationMinutes: 0.5 }),
      lesson({ id: "zero-duration", durationMinutes: 0 }),
      lesson({ id: "negative-duration", durationMinutes: -30 }),
    ];
    const invalidEvents = [
      event({ id: "invalid-point-start", startsAt: "not-a-timestamp", endsAt: null }),
      event({ id: "invalid-timed-start", startsAt: "not-a-timestamp" }),
      event({ id: "invalid-end", endsAt: "not-a-timestamp" }),
      event({ id: "empty-end", endsAt: "" }),
      event({ id: "zero-length", endsAt: "2026-11-30T17:00:00.000Z" }),
      event({
        id: "negative-length",
        startsAt: "2026-11-30T18:00:00.000Z",
        endsAt: "2026-11-30T17:00:00.000Z",
      }),
    ];

    expect(
      findGridConflicts(target, invalidLessons, invalidEvents)
    ).toEqual({ lessons: [], events: [] });
  });
});

describe("pickInitialDayIndex", () => {
  const dates = Array.from({ length: 7 }, (_, index) =>
    new Date(Date.UTC(2026, 10, 29 + index)).toISOString().slice(0, 10)
  );

  it("selects today when today has a lesson", () => {
    expect(
      pickInitialDayIndex(dates, "2026-12-02", [
        { lessonDate: "2026-12-02" },
        { lessonDate: "2026-11-30" },
      ])
    ).toBe(3);
  });

  it("skips an empty today for the next day with a lesson", () => {
    expect(
      pickInitialDayIndex(dates, "2026-12-02", [
        { lessonDate: "2026-11-30" },
        { lessonDate: "2026-12-03" },
      ])
    ).toBe(4);
  });

  it("falls back to earlier content when no later day has a lesson", () => {
    expect(
      pickInitialDayIndex(dates, "2026-12-04", [
        { lessonDate: "2026-11-30" },
      ])
    ).toBe(1);
  });

  it("selects the first day with a lesson when today is outside the week", () => {
    expect(
      pickInitialDayIndex(dates, "2027-01-15", [
        { lessonDate: "2026-12-03" },
        { lessonDate: "2026-11-30" },
      ])
    ).toBe(1);
  });

  it("falls back to the first day when the week has no lessons", () => {
    expect(pickInitialDayIndex(dates, "2027-01-15", [])).toBe(0);
  });

  it("ignores lessons outside the week", () => {
    expect(
      pickInitialDayIndex(dates, "2027-01-15", [
        { lessonDate: "2027-01-20" },
      ])
    ).toBe(0);
  });
});

describe("summarizeWeekLessons", () => {
  const at = (date: string, time: string) =>
    zonedTimeToUtc(date, time, CHICAGO).toISOString();

  it("counts lessons and spans their first start to last end", () => {
    const summary = summarizeWeekLessons(
      "2026-11-29",
      [
        lesson({
          id: "afternoon",
          startsAt: at("2026-11-30", "16:00"),
          durationMinutes: 30,
        }),
        lesson({
          id: "evening",
          startsAt: at("2026-12-02", "18:30"),
          durationMinutes: 60,
        }),
      ],
      CHICAGO
    );

    expect(summary).toEqual({
      lessonCount: 2,
      startTime: "16:00",
      endTime: "19:30",
    });
  });

  it("reports an empty week", () => {
    expect(summarizeWeekLessons("2026-11-29", [], CHICAGO)).toEqual({
      lessonCount: 0,
      startTime: null,
      endTime: null,
    });
  });
});

describe("pickGridScrollAnchorMinutes", () => {
  const segments = [
    { date: "2026-11-30", startWallMinutes: 16 * 60 },
    { date: "2026-12-02", startWallMinutes: 10 * 60 },
  ];

  it("prefers the current time on a day that is in range", () => {
    expect(
      pickGridScrollAnchorMinutes({
        segments,
        dates: ["2026-11-30"],
        today: "2026-11-30",
        nowMinutes: 14 * 60 + 5,
        rangeStartMinutes: 8 * 60,
        rangeEndMinutes: 20 * 60,
      })
    ).toBe(14 * 60 + 5);
  });

  it("skips the current time when today has no content", () => {
    expect(
      pickGridScrollAnchorMinutes({
        segments: [
          { date: "2026-12-02", startWallMinutes: 10 * 60 },
        ],
        dates: ["2026-11-30", "2026-12-02"],
        today: "2026-11-30",
        nowMinutes: 14 * 60 + 5,
        rangeStartMinutes: 8 * 60,
        rangeEndMinutes: 20 * 60,
      })
    ).toBe(10 * 60);
  });

  it("falls back to the first segment when now is outside the range", () => {
    expect(
      pickGridScrollAnchorMinutes({
        segments,
        dates: ["2026-11-30"],
        today: "2026-11-30",
        nowMinutes: 21 * 60,
        rangeStartMinutes: 8 * 60,
        rangeEndMinutes: 20 * 60,
      })
    ).toBe(16 * 60);
  });

  it("uses the earliest content across the visible days", () => {
    expect(
      pickGridScrollAnchorMinutes({
        segments,
        dates: ["2026-11-30", "2026-12-02"],
        today: "2026-12-01",
        nowMinutes: 12 * 60,
        rangeStartMinutes: 8 * 60,
        rangeEndMinutes: 20 * 60,
      })
    ).toBe(10 * 60);
  });

  it("returns null when the visible days have no content", () => {
    expect(
      pickGridScrollAnchorMinutes({
        segments,
        dates: ["2026-11-29"],
        today: "2026-12-01",
        nowMinutes: 12 * 60,
        rangeStartMinutes: 8 * 60,
        rangeEndMinutes: 20 * 60,
      })
    ).toBeNull();
  });
});

describe("gridScrollTopForAnchor", () => {
  it("leaves thirty minutes of context above the anchor", () => {
    expect(gridScrollTopForAnchor(16 * 60, 8 * 60, 1.5)).toBe(
      (16 * 60 - 8 * 60 - 30) * 1.5
    );
  });

  it("never scrolls above the top of the grid", () => {
    expect(gridScrollTopForAnchor(8 * 60 + 10, 8 * 60, 1.5)).toBe(0);
  });
});
