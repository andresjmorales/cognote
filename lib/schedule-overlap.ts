import { formatLessonDate, formatLessonTime } from "@/lib/schedule";

/**
 * Shared overlap contract for every scheduling write (lesson moves, one-off
 * and make-up lessons, recurring slots).
 *
 * - `conflictPolicy: "block"` — the server answers 409 with the overlaps
 *   instead of writing. The UI sends this first and, on a 409, asks the
 *   teacher "schedule anyway?".
 * - `conflictPolicy: "warn"` (or omitted) — the write goes through even if it
 *   overlaps. The UI sends this after the teacher confirms.
 *
 * Overlaps are never enforced by the database, so lessons that already
 * overlap stay valid: checks only look at the time being written now.
 */
export type ConflictPolicy = "block" | "warn";

export function parseConflictPolicy(
  value: unknown
): ConflictPolicy | undefined | null {
  if (value === undefined) return undefined;
  if (value === "block" || value === "warn") return value;
  return null;
}

export interface OverlapLesson {
  id: string;
  studentName?: string;
  startsAt: string;
  durationMinutes: number;
}

export interface OverlapEvent {
  id: string;
  title?: string;
  startsAt: string;
  endsAt: string | null;
}

export interface OverlapConflicts {
  lessons: OverlapLesson[];
  events: OverlapEvent[];
}

export const OVERLAP_ERROR = "That time is already occupied";

export function hasOverlaps(conflicts: OverlapConflicts | undefined | null): boolean {
  return Boolean(
    conflicts && (conflicts.lessons.length > 0 || conflicts.events.length > 0)
  );
}

/**
 * "Maya (Mon, Dec 14 4:00 PM), Recital and 3 more" — what the
 * schedule-anyway prompt lists.
 */
export function describeOverlaps(
  conflicts: OverlapConflicts,
  timeZone: string,
  limit = 3
): string {
  const labels = [
    ...conflicts.lessons.map((lesson) => {
      const when = `${formatLessonDate(lesson.startsAt, timeZone)} ${formatLessonTime(
        lesson.startsAt,
        timeZone
      )}`;
      return `${lesson.studentName ?? "another lesson"} (${when})`;
    }),
    ...conflicts.events.map((event) => event.title || "an event"),
  ];
  const unique = [...new Set(labels)];
  if (unique.length <= limit) return joinList(unique);
  return `${unique.slice(0, limit).join(", ")} and ${unique.length - limit} more`;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
