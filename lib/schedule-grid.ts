import {
  addDays,
  isDateString,
  zonedTimeToUtc,
} from "@/lib/schedule";

export const GRID_SNAP_MINUTES = 15;
export const GRID_PIXELS_PER_MINUTE = 1.5;
export const MIN_GRID_START_MINUTES = 8 * 60;
export const MIN_GRID_END_MINUTES = 20 * 60;

const MINUTES_PER_DAY = 24 * 60;
const MS_PER_MINUTE = 60_000;

export interface GridRange {
  startMinutes: number;
  endMinutes: number;
}

export interface GridOffsetRange {
  startOffsetMinutes: number;
  endOffsetMinutes: number;
}

export function clampGridStart(
  startOffsetMinutes: number,
  durationMinutes: number,
  range: GridOffsetRange
): number {
  const latestStartOffsetMinutes =
    range.endOffsetMinutes - durationMinutes;
  return Math.max(
    range.startOffsetMinutes,
    Math.min(startOffsetMinutes, latestStartOffsetMinutes)
  );
}

/**
 * Whether a lesson still holds its time for overlap checks. A cancelled
 * lesson frees its time — that is exactly where a make-up often goes — while
 * attended, no-show and unmarked lessons keep it.
 */
export function occupiesTime(status: string | null | undefined): boolean {
  return status !== "student_cancel" && status !== "teacher_cancel";
}

export interface GridLesson {
  id: string;
  studentId: string;
  lessonDate: string;
  startsAt: string;
  durationMinutes: number;
}

export interface GridEvent {
  id: string;
  startsAt: string;
  endsAt: string | null;
}

export interface GridConflictTarget {
  lessonId: string;
  studentId: string;
  startsAt: string;
  durationMinutes: number;
}

export interface GridConflicts {
  lessons: GridLesson[];
  events: GridEvent[];
}

export function findGridConflicts(
  target: GridConflictTarget,
  lessons: GridLesson[],
  events: GridEvent[]
): GridConflicts {
  const targetStartMs = Date.parse(target.startsAt);
  if (!Number.isFinite(targetStartMs)) {
    throw new RangeError("startsAt must be a finite timestamp");
  }
  if (!Number.isInteger(target.durationMinutes) || target.durationMinutes <= 0) {
    throw new RangeError("durationMinutes must be a positive integer");
  }

  const targetEndMs = targetStartMs + target.durationMinutes * MS_PER_MINUTE;
  const conflicts: GridConflicts = { lessons: [], events: [] };

  for (const lesson of lessons) {
    if (lesson.id === target.lessonId) continue;

    const startMs = Date.parse(lesson.startsAt);
    if (
      !Number.isFinite(startMs) ||
      !Number.isInteger(lesson.durationMinutes) ||
      lesson.durationMinutes <= 0
    ) {
      continue;
    }

    const endMs = startMs + lesson.durationMinutes * MS_PER_MINUTE;
    if (!Number.isFinite(endMs)) continue;

    if (startMs < targetEndMs && targetStartMs < endMs) {
      conflicts.lessons.push(lesson);
    }
  }

  for (const event of events) {
    const startMs = Date.parse(event.startsAt);
    if (!Number.isFinite(startMs)) continue;

    if (event.endsAt === null) {
      if (targetStartMs <= startMs && startMs < targetEndMs) {
        conflicts.events.push(event);
      }
      continue;
    }

    const endMs = Date.parse(event.endsAt);
    if (!Number.isFinite(endMs) || endMs <= startMs) continue;

    if (startMs < targetEndMs && targetStartMs < endMs) {
      conflicts.events.push(event);
    }
  }

  return conflicts;
}

export interface GridEventSegment {
  event: GridEvent;
  date: string;
  startOffsetMinutes: number;
  endOffsetMinutes: number;
}

export interface GridCardInput {
  startsAt: string;
  endsAt: string | null;
}

export interface GridCardSegment<T> {
  item: T;
  date: string;
  startsAt: string;
  endsAt: string;
  startWallMinutes: number;
  endWallMinutes: number;
  fold: "before" | "after" | null;
  isContinuation: boolean;
}

export interface GridCardLayout {
  leftPercent: number;
  widthPercent: number;
  lane: number;
  laneCount: number;
}

type GridCardRegion = "normal" | "before" | "after";

interface IndexedGridCardSegment<T> {
  segment: GridCardSegment<T>;
  index: number;
}

function gridCardRegion(fold: GridCardSegment<GridCardInput>["fold"]): GridCardRegion {
  return fold ?? "normal";
}

function compareGridCardSegments<T extends GridCardInput>(
  left: IndexedGridCardSegment<T>,
  right: IndexedGridCardSegment<T>
): number {
  const startDifference =
    left.segment.startWallMinutes - right.segment.startWallMinutes;
  if (startDifference !== 0) return startDifference;

  const leftId = gridCardItemId(left.segment.item);
  const rightId = gridCardItemId(right.segment.item);
  if (leftId !== rightId) return leftId < rightId ? -1 : 1;

  const parsedLeftStart = Date.parse(left.segment.startsAt);
  const parsedRightStart = Date.parse(right.segment.startsAt);
  const leftStart = Number.isFinite(parsedLeftStart) ? parsedLeftStart : 0;
  const rightStart = Number.isFinite(parsedRightStart) ? parsedRightStart : 0;
  if (leftStart !== rightStart) return leftStart - rightStart;
  return left.index - right.index;
}

/**
 * Assign horizontal lanes within each local-date/fold region. Overlap clusters
 * are independent, so an unrelated cluster never narrows a card.
 */
export function layoutGridCardSegments<T extends GridCardInput>(
  segments: GridCardSegment<T>[]
): Array<GridCardSegment<T> & GridCardLayout> {
  const groups = new Map<
    string,
    {
      date: string;
      region: GridCardRegion;
      segments: Array<IndexedGridCardSegment<T>>;
    }
  >();

  segments.forEach((segment, index) => {
    const region = gridCardRegion(segment.fold);
    const key = `${segment.date}\u0000${region}`;
    const group = groups.get(key) ?? {
      date: segment.date,
      region,
      segments: [],
    };
    group.segments.push({ segment, index });
    groups.set(key, group);
  });

  const regionOrder: Record<GridCardRegion, number> = {
    normal: 0,
    before: 1,
    after: 2,
  };
  const sortedGroups = [...groups.values()].sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? -1 : 1;
    return regionOrder[left.region] - regionOrder[right.region];
  });

  const layout: Array<GridCardSegment<T> & GridCardLayout> = [];
  for (const group of sortedGroups) {
    const sortedSegments = [...group.segments].sort(compareGridCardSegments);
    const clusters: Array<Array<IndexedGridCardSegment<T>>> = [];
    let cluster: Array<IndexedGridCardSegment<T>> = [];
    let clusterEndMinutes = Number.NEGATIVE_INFINITY;

    for (const entry of sortedSegments) {
      if (
        cluster.length > 0 &&
        entry.segment.startWallMinutes >= clusterEndMinutes
      ) {
        clusters.push(cluster);
        cluster = [];
        clusterEndMinutes = Number.NEGATIVE_INFINITY;
      }
      cluster.push(entry);
      clusterEndMinutes = Math.max(
        clusterEndMinutes,
        entry.segment.endWallMinutes
      );
    }
    if (cluster.length > 0) clusters.push(cluster);

    const regionWidthPercent = group.region === "normal" ? 100 : 50;
    const regionLeftPercent = group.region === "after" ? 50 : 0;

    for (const overlapCluster of clusters) {
      const laneEndMinutes: number[] = [];
      const assignments = overlapCluster.map((entry) => {
        let lane = laneEndMinutes.findIndex(
          (endMinutes) => entry.segment.startWallMinutes >= endMinutes
        );
        if (lane === -1) {
          lane = laneEndMinutes.length;
          laneEndMinutes.push(entry.segment.endWallMinutes);
        } else {
          laneEndMinutes[lane] = entry.segment.endWallMinutes;
        }
        return { entry, lane };
      });
      const laneCount = laneEndMinutes.length;
      const laneWidthPercent = regionWidthPercent / laneCount;

      for (const { entry, lane } of assignments) {
        layout.push({
          ...entry.segment,
          leftPercent: regionLeftPercent + lane * laneWidthPercent,
          widthPercent: laneWidthPercent,
          lane,
          laneCount,
        });
      }
    }
  }

  return layout;
}

export function timeToMinutes(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

export function minutesToTime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

/**
 * e.g. 480 -> "8 AM", 960 -> "4 PM". The gutter labels name the hour band they
 * sit on, and the cards underneath print 12-hour times, so the axis matches.
 */
export function minutesToHourLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60) % 24;
  const period = hours >= 12 ? "PM" : "AM";
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12} ${period}`;
}

export function snapToGrid(minutes: number): number {
  return Math.round(minutes / GRID_SNAP_MINUTES) * GRID_SNAP_MINUTES;
}

function floorHour(minutes: number): number {
  return Math.floor(minutes / 60) * 60;
}

function ceilHour(minutes: number): number {
  return Math.ceil(minutes / 60) * 60;
}

function assertValidWeekStart(weekStart: string): void {
  if (!isDateString(weekStart)) {
    throw new RangeError("weekStart must be a valid YYYY-MM-DD date");
  }
}

export function localMinutes(startsAt: string, timeZone: string): number {
  return wallClockMinutesAt(Date.parse(startsAt), timeZone);
}

/** Convert a studio-local wall time to elapsed minutes from local midnight. */
export function localTimeToOffsetMinutes(
  date: string,
  wallTime: string,
  timeZone: string
): number {
  const dayStartMs = zonedTimeToUtc(date, "00:00", timeZone).getTime();
  const wallTimeMs = zonedTimeToUtc(date, wallTime, timeZone).getTime();
  return (wallTimeMs - dayStartMs) / MS_PER_MINUTE;
}

/**
 * Map elapsed minutes from local midnight to a real studio-local date and time.
 * `startsAt` is the exact UTC instant; `date` changes when local midnight is crossed.
 */
export function offsetMinutesToLocalTime(
  date: string,
  offsetMinutes: number,
  timeZone: string
): { date: string; time: string; startsAt: string } {
  const dayStartMs = zonedTimeToUtc(date, "00:00", timeZone).getTime();
  const instant = new Date(dayStartMs + offsetMinutes * MS_PER_MINUTE);
  const startsAt = instant.toISOString();

  return {
    date: gridLocalDateAt(instant.getTime(), timeZone),
    time: minutesToTime(wallClockMinutesAt(instant.getTime(), timeZone)),
    startsAt,
  };
}

export function buildGridMoveTarget({
  weekStart,
  dayIndex,
  startOffsetMinutes,
  durationMinutes,
  timeZone,
}: {
  weekStart: string;
  dayIndex: number;
  startOffsetMinutes: number;
  durationMinutes: number;
  timeZone: string;
}): {
  date: string;
  time: string;
  durationMinutes: number;
  startsAt: string;
} {
  assertValidWeekStart(weekStart);
  if (!Number.isInteger(dayIndex) || dayIndex < 0 || dayIndex > 6) {
    throw new RangeError("dayIndex must be an integer from 0 through 6");
  }
  if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
    throw new RangeError("durationMinutes must be a positive integer");
  }

  const date = addDays(weekStart, dayIndex);
  const snappedOffsetMinutes = snapToGrid(startOffsetMinutes);
  const local = offsetMinutesToLocalTime(
    date,
    snappedOffsetMinutes,
    timeZone
  );

  return {
    date: local.date,
    time: local.time,
    durationMinutes,
    startsAt: local.startsAt,
  };
}

interface GridFoldTransition {
  startMs: number;
  foldMs: number;
  endMs: number;
}

interface GridCardDay {
  date: string;
  startMs: number;
  endMs: number;
  folds: GridFoldTransition[];
}

const GRID_WEEK_CACHE_MAX_ENTRIES = 32;
const gridWeekCache = new Map<string, GridCardDay[]>();

function getGridCardDays(weekStart: string, timeZone: string): GridCardDay[] {
  const key = `${weekStart}\u0000${timeZone}`;
  const cached = gridWeekCache.get(key);
  if (cached) {
    gridWeekCache.delete(key);
    gridWeekCache.set(key, cached);
    return cached;
  }

  const days: GridCardDay[] = [];
  for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
    const date = addDays(weekStart, dayIndex);
    const startMs = zonedTimeToUtc(date, "00:00", timeZone).getTime();
    const endMs = zonedTimeToUtc(addDays(date, 1), "00:00", timeZone).getTime();
    days.push({
      date,
      startMs,
      endMs,
      folds: findFallBackTransitions(startMs, endMs, timeZone),
    });
  }

  gridWeekCache.set(key, days);
  if (gridWeekCache.size > GRID_WEEK_CACHE_MAX_ENTRIES) {
    const oldestKey = gridWeekCache.keys().next().value;
    if (oldestKey !== undefined) gridWeekCache.delete(oldestKey);
  }
  return days;
}

interface GridWallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const GRID_WALL_CLOCK_LOCALE = "en-US";
const GRID_WALL_CLOCK_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
};
const GRID_WALL_CLOCK_OPTIONS_KEY = JSON.stringify(GRID_WALL_CLOCK_OPTIONS);
const gridDateTimeFormatCache = new Map<string, Intl.DateTimeFormat>();

function gridDateTimeFormat(timeZone: string): Intl.DateTimeFormat {
  const key = `${GRID_WALL_CLOCK_LOCALE}\u0000${timeZone}\u0000${GRID_WALL_CLOCK_OPTIONS_KEY}`;
  const cached = gridDateTimeFormatCache.get(key);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat(GRID_WALL_CLOCK_LOCALE, {
    ...GRID_WALL_CLOCK_OPTIONS,
    timeZone,
  });
  gridDateTimeFormatCache.set(key, formatter);
  return formatter;
}

function gridWallClockPartsAt(
  instantMs: number,
  timeZone: string
): GridWallClockParts {
  const parts = gridDateTimeFormat(timeZone).formatToParts(new Date(instantMs));
  const values: GridWallClockParts = {
    year: 0,
    month: 0,
    day: 0,
    hour: 0,
    minute: 0,
  };
  for (const part of parts) {
    switch (part.type) {
      case "year":
        values.year = Number(part.value);
        break;
      case "month":
        values.month = Number(part.value);
        break;
      case "day":
        values.day = Number(part.value);
        break;
      case "hour":
        values.hour = Number(part.value);
        break;
      case "minute":
        values.minute = Number(part.value);
        break;
    }
  }
  return values;
}

function gridLocalDateAt(instantMs: number, timeZone: string): string {
  const { year, month, day } = gridWallClockPartsAt(instantMs, timeZone);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function wallClockMinutesAt(instantMs: number, timeZone: string): number {
  const { hour, minute } = gridWallClockPartsAt(instantMs, timeZone);
  return hour * 60 + minute;
}

function utcOffsetMinutesAt(instantMs: number, timeZone: string): number {
  const { year, month, day, hour, minute } = gridWallClockPartsAt(
    instantMs,
    timeZone
  );
  const wallAsUtcMs = Date.UTC(year, month - 1, day, hour, minute);
  return (wallAsUtcMs - instantMs) / MS_PER_MINUTE;
}

function findFallBackInstant(
  lowMs: number,
  highMs: number,
  previousOffsetMinutes: number,
  timeZone: string
): number {
  let lowMinute = Math.floor(lowMs / MS_PER_MINUTE);
  let highMinute = Math.ceil(highMs / MS_PER_MINUTE);

  while (highMinute - lowMinute > 1) {
    const midpointMinute = Math.floor((lowMinute + highMinute) / 2);
    const offsetMinutes = utcOffsetMinutesAt(
      midpointMinute * MS_PER_MINUTE,
      timeZone
    );
    if (offsetMinutes < previousOffsetMinutes) {
      highMinute = midpointMinute;
    } else {
      lowMinute = midpointMinute;
    }
  }

  return highMinute * MS_PER_MINUTE;
}

function findFallBackTransitions(
  dayStartMs: number,
  dayEndMs: number,
  timeZone: string
): GridFoldTransition[] {
  const transitions: GridFoldTransition[] = [];
  const scanStepMs = 15 * MS_PER_MINUTE;

  for (
    let previousMs = dayStartMs;
    previousMs < dayEndMs;
    previousMs += scanStepMs
  ) {
    const currentMs = Math.min(previousMs + scanStepMs, dayEndMs);
    const previousOffsetMinutes = utcOffsetMinutesAt(previousMs, timeZone);
    const currentOffsetMinutes = utcOffsetMinutesAt(currentMs, timeZone);
    if (currentOffsetMinutes >= previousOffsetMinutes) continue;

    const foldMs = findFallBackInstant(
      previousMs,
      currentMs,
      previousOffsetMinutes,
      timeZone
    );
    const lengthMinutes =
      utcOffsetMinutesAt(foldMs - MS_PER_MINUTE, timeZone) -
      utcOffsetMinutesAt(foldMs, timeZone);
    if (lengthMinutes <= 0) continue;

    const startMs = foldMs - lengthMinutes * MS_PER_MINUTE;
    const endMs = foldMs + lengthMinutes * MS_PER_MINUTE;
    if (startMs < dayStartMs || endMs > dayEndMs) continue;

    transitions.push({
      startMs,
      foldMs,
      endMs,
    });
  }

  return transitions;
}

function gridCardItemId(item: GridCardInput): string {
  const id = (item as GridCardInput & { id?: unknown }).id;
  return typeof id === "string" ? id : "";
}

/**
 * Split cards into local-day and DST-fold segments with render-ready wall time.
 * The first repeated hour is projected onto the following wall-clock hour so
 * both occurrences have positive, distinct geometry on the shared day axis.
 */
export function getGridCardSegmentsForWeek<T extends GridCardInput>(
  weekStart: string,
  items: T[],
  timeZone: string
): GridCardSegment<T>[] {
  assertValidWeekStart(weekStart);

  const days = getGridCardDays(weekStart, timeZone);

  const weekStartMs = days[0].startMs;
  const weekEndMs = days[days.length - 1].endMs;
  const segments: GridCardSegment<T>[] = [];

  for (const item of items) {
    const itemStartMs = Date.parse(item.startsAt);
    if (!Number.isFinite(itemStartMs)) continue;

    let itemEndMs: number;
    if (item.endsAt === null) {
      const startDate = gridLocalDateAt(itemStartMs, timeZone);
      const nextMidnightMs = zonedTimeToUtc(
        addDays(startDate, 1),
        "00:00",
        timeZone
      ).getTime();
      itemEndMs = Math.min(
        itemStartMs + GRID_SNAP_MINUTES * MS_PER_MINUTE,
        nextMidnightMs
      );
    } else {
      itemEndMs = Date.parse(item.endsAt);
      if (!Number.isFinite(itemEndMs) || itemEndMs <= itemStartMs) continue;
    }

    if (itemStartMs >= weekEndMs || itemEndMs <= weekStartMs) continue;

    for (const day of days) {
      const overlapStartMs = Math.max(itemStartMs, day.startMs);
      const overlapEndMs = Math.min(itemEndMs, day.endMs);
      if (overlapStartMs >= overlapEndMs) continue;

      const cuts = [overlapStartMs, overlapEndMs];
      for (const fold of day.folds) {
        for (const boundaryMs of [fold.startMs, fold.foldMs, fold.endMs]) {
          if (boundaryMs > overlapStartMs && boundaryMs < overlapEndMs) {
            cuts.push(boundaryMs);
          }
        }
      }
      cuts.sort((left, right) => left - right);

      for (let cutIndex = 0; cutIndex < cuts.length - 1; cutIndex += 1) {
        const startMs = cuts[cutIndex];
        const endMs = cuts[cutIndex + 1];
        if (startMs >= endMs) continue;

        let fold: GridCardSegment<T>["fold"] = null;
        let activeFold: GridFoldTransition | null = null;
        for (const transition of day.folds) {
          if (startMs >= transition.startMs && endMs <= transition.foldMs) {
            fold = "before";
            activeFold = transition;
            break;
          }
          if (startMs >= transition.foldMs && endMs <= transition.endMs) {
            fold = "after";
            activeFold = transition;
            break;
          }
        }

        const startWallMinutes = wallClockMinutesAt(startMs, timeZone);
        const endWallMinutes =
          endMs === day.endMs
            ? MINUTES_PER_DAY
            : fold === "before" && activeFold
              ? startWallMinutes + (endMs - startMs) / MS_PER_MINUTE
              : wallClockMinutesAt(endMs, timeZone);

        segments.push({
          item,
          date: day.date,
          startsAt: new Date(startMs).toISOString(),
          endsAt: new Date(endMs).toISOString(),
          startWallMinutes,
          endWallMinutes,
          fold,
          isContinuation: startMs > itemStartMs,
        });
      }
    }
  }

  return segments.sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? -1 : 1;
    const startDifference = Date.parse(left.startsAt) - Date.parse(right.startsAt);
    if (startDifference !== 0) return startDifference;
    const leftId = gridCardItemId(left.item);
    const rightId = gridCardItemId(right.item);
    if (leftId !== rightId) return leftId < rightId ? -1 : 1;
    return 0;
  });
}

export function getVisibleGridRange(
  weekStart: string,
  lessons: GridLesson[],
  events: GridEvent[],
  timeZone: string,
  cardSegments?: GridCardSegment<GridCardInput>[]
): GridRange {
  assertValidWeekStart(weekStart);

  let startMinutes = MIN_GRID_START_MINUTES;
  let endMinutes = MIN_GRID_END_MINUTES;

  let segments: GridCardSegment<GridCardInput>[];
  if (cardSegments !== undefined) {
    segments = cardSegments;
  } else {
    const lessonCards: Array<GridCardInput & { id: string }> = [];
    for (const lesson of lessons) {
      const startMs = Date.parse(lesson.startsAt);
      if (
        !Number.isFinite(startMs) ||
        !Number.isInteger(lesson.durationMinutes) ||
        lesson.durationMinutes <= 0
      ) {
        continue;
      }

      const endMs = startMs + lesson.durationMinutes * MS_PER_MINUTE;
      const endDate = new Date(endMs);
      if (!Number.isFinite(endDate.getTime())) continue;

      lessonCards.push({
        id: lesson.id,
        startsAt: lesson.startsAt,
        endsAt: endDate.toISOString(),
      });
    }

    const cardInputs: GridCardInput[] = [...lessonCards, ...events];
    segments = getGridCardSegmentsForWeek(
      weekStart,
      cardInputs,
      timeZone
    );
  }

  for (const segment of segments) {
    startMinutes = Math.min(
      startMinutes,
      floorHour(segment.startWallMinutes)
    );
    endMinutes = Math.max(endMinutes, ceilHour(segment.endWallMinutes));
  }

  return {
    startMinutes: Math.max(0, startMinutes),
    endMinutes: Math.min(MINUTES_PER_DAY, endMinutes),
  };
}

/**
 * Mobile single-day grids default to the most useful column: today when it is
 * in the week, otherwise the first day that has a lesson, otherwise day one.
 */
export function pickInitialDayIndex(
  dates: string[],
  today: string,
  lessons: Array<{ lessonDate: string }>
): number {
  const todayIndex = dates.indexOf(today);
  const lessonDates = new Set(lessons.map((lesson) => lesson.lessonDate));

  if (todayIndex !== -1 && lessonDates.has(today)) return todayIndex;

  // Today with nothing on it is a dead end on a phone. Prefer the next day
  // that actually has a lesson, then fall back to earlier content in the week.
  if (todayIndex !== -1) {
    const nextLessonIndex = dates.findIndex(
      (date, index) => index > todayIndex && lessonDates.has(date)
    );
    if (nextLessonIndex !== -1) return nextLessonIndex;
  }

  const firstLessonIndex = dates.findIndex((date) => lessonDates.has(date));
  if (firstLessonIndex !== -1) return firstLessonIndex;

  return todayIndex === -1 ? 0 : todayIndex;
}

/**
 * Human summary of the actual lesson cards in a week: unique lesson count and
 * the first start through last end. Events are deliberately excluded.
 */
export interface WeekLessonSummary {
  lessonCount: number;
  startTime: string | null;
  endTime: string | null;
}

export function summarizeWeekLessons(
  weekStart: string,
  lessons: GridLesson[],
  timeZone: string
): WeekLessonSummary {
  const inputs: Array<GridCardInput & { id: string }> = [];
  for (const lesson of lessons) {
    const startMs = Date.parse(lesson.startsAt);
    if (
      !Number.isFinite(startMs) ||
      !Number.isInteger(lesson.durationMinutes) ||
      lesson.durationMinutes <= 0
    ) {
      continue;
    }
    const endMs = startMs + lesson.durationMinutes * MS_PER_MINUTE;
    if (!Number.isFinite(endMs)) continue;
    inputs.push({
      id: lesson.id,
      startsAt: lesson.startsAt,
      endsAt: new Date(endMs).toISOString(),
    });
  }

  const segments = getGridCardSegmentsForWeek(weekStart, inputs, timeZone);
  const lessonIds = new Set(
    segments.map((segment) => gridCardItemId(segment.item)).filter(Boolean)
  );
  if (segments.length === 0 || lessonIds.size === 0) {
    return { lessonCount: 0, startTime: null, endTime: null };
  }

  let startMinutes = Number.POSITIVE_INFINITY;
  let endMinutes = Number.NEGATIVE_INFINITY;
  for (const segment of segments) {
    startMinutes = Math.min(startMinutes, segment.startWallMinutes);
    endMinutes = Math.max(endMinutes, segment.endWallMinutes);
  }

  return {
    lessonCount: lessonIds.size,
    startTime: minutesToTime(startMinutes),
    endTime: minutesToTime(endMinutes),
  };
}

export interface GridScrollAnchorInput {
  segments: ReadonlyArray<{ date: string; startWallMinutes: number }>;
  dates: string[];
  today: string;
  nowMinutes: number | null;
  rangeStartMinutes: number;
  rangeEndMinutes: number;
}

/**
 * Minute the initial viewport should reveal: now on today when it is inside
 * the visible range, otherwise the first card in the visible days.
 */
export function pickGridScrollAnchorMinutes(
  input: GridScrollAnchorInput
): number | null {
  const dates = new Set(input.dates);
  const inScope = input.segments.filter((segment) => dates.has(segment.date));
  const todayHasContent = inScope.some(
    (segment) => segment.date === input.today
  );
  if (
    todayHasContent &&
    input.nowMinutes !== null &&
    input.nowMinutes >= input.rangeStartMinutes &&
    input.nowMinutes <= input.rangeEndMinutes
  ) {
    return input.nowMinutes;
  }

  if (inScope.length === 0) return null;
  return Math.min(...inScope.map((segment) => segment.startWallMinutes));
}

/** Scroll offset that leaves thirty minutes of context above the anchor. */
export function gridScrollTopForAnchor(
  anchorMinutes: number,
  rangeStartMinutes: number,
  pixelsPerMinute: number
): number {
  return Math.max(
    0,
    (anchorMinutes - rangeStartMinutes - 30) * pixelsPerMinute
  );
}

export function getEventSegmentsForWeek(
  weekStart: string,
  events: GridEvent[],
  timeZone: string
): GridEventSegment[] {
  assertValidWeekStart(weekStart);

  const segments: GridEventSegment[] = [];

  for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
    const date = addDays(weekStart, dayIndex);
    const dayStartMs = zonedTimeToUtc(date, "00:00", timeZone).getTime();
    const dayEndMs = zonedTimeToUtc(addDays(date, 1), "00:00", timeZone).getTime();
    const dayLengthMinutes = (dayEndMs - dayStartMs) / MS_PER_MINUTE;

    for (const event of events) {
      const eventStartMs = Date.parse(event.startsAt);
      if (!Number.isFinite(eventStartMs)) continue;

      if (event.endsAt === null) {
        if (eventStartMs < dayStartMs || eventStartMs >= dayEndMs) continue;
        const startOffsetMinutes =
          (eventStartMs - dayStartMs) / MS_PER_MINUTE;
        segments.push({
          event,
          date,
          startOffsetMinutes,
          endOffsetMinutes: Math.min(
            dayLengthMinutes,
            startOffsetMinutes + GRID_SNAP_MINUTES
          ),
        });
        continue;
      }

      const eventEndMs = Date.parse(event.endsAt);
      if (!Number.isFinite(eventEndMs) || eventEndMs <= eventStartMs) continue;

      const overlapStartMs = Math.max(eventStartMs, dayStartMs);
      const overlapEndMs = Math.min(eventEndMs, dayEndMs);
      if (overlapStartMs >= overlapEndMs) continue;

      segments.push({
        event,
        date,
        startOffsetMinutes: (overlapStartMs - dayStartMs) / MS_PER_MINUTE,
        endOffsetMinutes: (overlapEndMs - dayStartMs) / MS_PER_MINUTE,
      });
    }
  }

  return segments;
}
