import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  addDays,
  computeOccurrences,
  oneToOne,
  type SlotRow,
} from "@/lib/schedule";
import { findGridConflicts, occupiesTime } from "@/lib/schedule-grid";
import { fetchOverlappingLessons } from "@/lib/server/schedule-lessons";
import {
  OVERLAP_ERROR,
  hasOverlaps,
  type OverlapConflicts,
} from "@/lib/schedule-overlap";

export interface ProposedTime {
  startsAt: string;
  durationMinutes: number;
}

/**
 * Lessons and events that overlap any of the proposed times. Cancelled
 * lessons free their time and are ignored. `excludeLessonId` is the lesson
 * being moved; `excludeSlotId` skips a slot's own lessons while that slot is
 * being re-timed (they move with it).
 */
export async function findScheduleConflicts(
  supabase: SupabaseClient,
  teacherId: string,
  proposed: ProposedTime[],
  options: { excludeLessonId?: string; excludeSlotId?: string } = {}
): Promise<OverlapConflicts> {
  const conflicts: OverlapConflicts = { lessons: [], events: [] };
  const valid = proposed.filter(
    (time) =>
      Number.isFinite(Date.parse(time.startsAt)) &&
      Number.isInteger(time.durationMinutes) &&
      time.durationMinutes > 0
  );
  if (valid.length === 0) return conflicts;

  const windowStartMs = Math.min(...valid.map((t) => Date.parse(t.startsAt)));
  const windowEndMs = Math.max(
    ...valid.map((t) => Date.parse(t.startsAt) + t.durationMinutes * 60_000)
  );
  const windowStart = new Date(windowStartMs).toISOString();
  const windowEnd = new Date(windowEndMs).toISOString();

  const [lessonRows, timedEvents, pointEvents] = await Promise.all([
    fetchOverlappingLessons(supabase, teacherId, windowEnd, windowStart),
    supabase
      .from("events")
      .select("id, title, starts_at, ends_at")
      .eq("teacher_id", teacherId)
      .lt("starts_at", windowEnd)
      .gt("ends_at", windowStart),
    supabase
      .from("events")
      .select("id, title, starts_at, ends_at")
      .eq("teacher_id", teacherId)
      .gte("starts_at", windowStart)
      .lt("starts_at", windowEnd)
      .is("ends_at", null),
  ]);
  if (timedEvents.error) throw timedEvents.error;
  if (pointEvents.error) throw pointEvents.error;

  const lessons = lessonRows
    .filter(
      (row) =>
        row.id !== options.excludeLessonId &&
        !(options.excludeSlotId && row.slot_id === options.excludeSlotId) &&
        occupiesTime(oneToOne(row.attendance)?.status)
    )
    .map((row) => ({
      id: row.id,
      studentId: row.student_id,
      studentName: oneToOne(row.students)?.name,
      lessonDate: row.lesson_date,
      startsAt: row.starts_at,
      durationMinutes: row.duration_minutes,
    }));
  const events = [...(timedEvents.data ?? []), ...(pointEvents.data ?? [])].map(
    (row) => ({
      id: row.id as string,
      title: row.title as string,
      startsAt: row.starts_at as string,
      endsAt: row.ends_at as string | null,
    })
  );

  const seenLessons = new Set<string>();
  const seenEvents = new Set<string>();
  for (const time of valid) {
    const found = findGridConflicts(
      {
        lessonId: options.excludeLessonId ?? "",
        studentId: "",
        startsAt: time.startsAt,
        durationMinutes: time.durationMinutes,
      },
      lessons,
      events
    );
    for (const lesson of found.lessons) {
      if (seenLessons.has(lesson.id)) continue;
      seenLessons.add(lesson.id);
      const full = lessons.find((l) => l.id === lesson.id)!;
      conflicts.lessons.push({
        id: full.id,
        studentName: full.studentName,
        startsAt: full.startsAt,
        durationMinutes: full.durationMinutes,
      });
    }
    for (const event of found.events) {
      if (seenEvents.has(event.id)) continue;
      seenEvents.add(event.id);
      const full = events.find((e) => e.id === event.id)!;
      conflicts.events.push(full);
    }
  }

  conflicts.lessons.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  conflicts.events.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return conflicts;
}

/** How far ahead a slot's proposed occurrences are checked (= materialize horizon). */
const SLOT_CHECK_DAYS = 56;

/**
 * 409 response listing what a slot's upcoming occurrences would overlap, or
 * null when the slot fits. When editing, pass `previous`: overlaps the slot
 * already had before the edit are left out, so a teacher who deliberately
 * overlaps (siblings, groups) isn't re-asked every time they touch the slot.
 */
export async function slotOverlapResponse(
  supabase: SupabaseClient,
  teacherId: string,
  args: {
    slot: SlotRow;
    previous?: SlotRow;
    timeZone: string;
    today: string;
  }
): Promise<NextResponse | null> {
  const nowMs = Date.now();
  const upcoming = (slot: SlotRow) =>
    computeOccurrences(
      slot,
      args.today,
      addDays(args.today, SLOT_CHECK_DAYS),
      args.timeZone
    )
      .filter((o) => Date.parse(o.starts_at) >= nowMs)
      .map((o) => ({
        startsAt: o.starts_at,
        durationMinutes: o.duration_minutes,
      }));
  const options = { excludeSlotId: args.slot.id || undefined };

  let conflicts: OverlapConflicts;
  try {
    const [next, before] = await Promise.all([
      findScheduleConflicts(supabase, teacherId, upcoming(args.slot), options),
      args.previous
        ? findScheduleConflicts(
            supabase,
            teacherId,
            upcoming(args.previous),
            options
          )
        : Promise.resolve<OverlapConflicts>({ lessons: [], events: [] }),
    ]);
    const knownLessons = new Set(before.lessons.map((l) => l.id));
    const knownEvents = new Set(before.events.map((e) => e.id));
    conflicts = {
      lessons: next.lessons.filter((l) => !knownLessons.has(l.id)),
      events: next.events.filter((e) => !knownEvents.has(e.id)),
    };
  } catch {
    return NextResponse.json(
      { error: "Failed to check schedule conflicts" },
      { status: 500 }
    );
  }
  if (!hasOverlaps(conflicts)) return null;
  return NextResponse.json(
    { error: OVERLAP_ERROR, conflicts },
    { status: 409 }
  );
}
