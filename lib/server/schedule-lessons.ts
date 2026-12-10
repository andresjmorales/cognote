import type { SupabaseClient } from "@supabase/supabase-js";

const PAGE_SIZE = 1_000;
/**
 * A lesson that starts more than this long before the window can only
 * overlap it if it is longer than this. Candidates are limited to "recent
 * start OR longer than this", which is exact and keeps the scan to roughly
 * one week of lessons instead of the teacher's entire history.
 */
const LONG_LESSON_MINUTES = 24 * 60;
const CANDIDATE_SELECT = "id, starts_at, duration_minutes";
const DETAIL_SELECT = `id, student_id, slot_id, lesson_date, starts_at, duration_minutes, makeup_for, is_home_visit, rescheduled_from_date,
         students ( name ),
         attendance!lesson_id ( id, status, notice_at ),
         lesson_notes ( body, private_body, shared_with_parent, emailed_at )`;

type CandidateRow = {
  id: string;
  starts_at: string;
  duration_minutes: number;
};

type Embedded<T> = T | T[] | null;

type ScheduleLessonRow = {
  id: string;
  student_id: string;
  slot_id: string | null;
  lesson_date: string;
  starts_at: string;
  duration_minutes: number;
  makeup_for: string | null;
  is_home_visit: boolean;
  rescheduled_from_date: string | null;
  students: Embedded<{ name: string }>;
  attendance: Embedded<{ id: string; status: string; notice_at: string | null }>;
  lesson_notes: Embedded<{
    body: string;
    private_body: string;
    shared_with_parent: boolean;
    emailed_at: string | null;
  }>;
};

/**
 * Fetch complete lesson rows whose elapsed intervals overlap [endsAfter, startsBefore).
 * Candidate pages stay narrow so teachers with long histories cannot lose visible
 * lessons to PostgREST's response cap.
 */
export async function fetchOverlappingLessons(
  supabase: SupabaseClient,
  teacherId: string,
  startsBefore: string,
  endsAfter: string
): Promise<ScheduleLessonRow[]> {
  const startsBeforeMs = Date.parse(startsBefore);
  const endsAfterMs = Date.parse(endsAfter);
  const recentStartBound = new Date(
    endsAfterMs - LONG_LESSON_MINUTES * 60_000
  ).toISOString();
  const seenCandidateIds = new Set<string>();
  const overlappingIds = new Set<string>();
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from("lessons")
      .select(CANDIDATE_SELECT)
      .eq("teacher_id", teacherId)
      .lt("starts_at", startsBefore)
      .or(
        `starts_at.gte.${recentStartBound},duration_minutes.gt.${LONG_LESSON_MINUTES}`
      )
      .order("starts_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) throw error;

    const candidates = (data ?? []) as CandidateRow[];
    let newCandidateCount = 0;

    for (const candidate of candidates) {
      if (seenCandidateIds.has(candidate.id)) continue;
      seenCandidateIds.add(candidate.id);
      newCandidateCount += 1;

      const startsAtMs = Date.parse(candidate.starts_at);
      const durationMinutes = candidate.duration_minutes;
      const endsAtMs = startsAtMs + durationMinutes * 60_000;
      if (
        !Number.isFinite(startsAtMs) ||
        !Number.isFinite(durationMinutes) ||
        durationMinutes <= 0 ||
        !Number.isFinite(endsAtMs)
      ) {
        continue;
      }

      if (startsAtMs < startsBeforeMs && endsAtMs > endsAfterMs) {
        overlappingIds.add(candidate.id);
      }
    }

    if (candidates.length < PAGE_SIZE) break;
    if (newCandidateCount === 0) {
      throw new Error("Lesson candidate pagination made no progress");
    }
    offset += PAGE_SIZE;
  }

  if (overlappingIds.size === 0) return [];

  const ids = [...overlappingIds];
  const lessons: ScheduleLessonRow[] = [];

  for (let index = 0; index < ids.length; index += PAGE_SIZE) {
    const idChunk = ids.slice(index, index + PAGE_SIZE);
    const { data, error } = await supabase
      .from("lessons")
      .select(DETAIL_SELECT)
      .eq("teacher_id", teacherId)
      .in("id", idChunk)
      .order("starts_at", { ascending: true })
      .order("id", { ascending: true });

    if (error) throw error;
    lessons.push(...((data ?? []) as ScheduleLessonRow[]));
  }

  return lessons.sort(
    (a, b) => a.starts_at.localeCompare(b.starts_at) || a.id.localeCompare(b.id)
  );
}

/**
 * Complete lesson rows for specific slot occurrences, such as the ones a
 * render has just materialized. A caller must not repeat its
 * fetchOverlappingLessons call for this: Next memoizes identical GETs within
 * one server render, so the repeat would return the first, stale response.
 */
export async function fetchSlotOccurrences(
  supabase: SupabaseClient,
  teacherId: string,
  occurrences: { slot_id: string; lesson_date: string }[]
): Promise<ScheduleLessonRow[]> {
  if (occurrences.length === 0) return [];
  const wanted = new Set(occurrences.map((o) => `${o.slot_id}|${o.lesson_date}`));
  const { data, error } = await supabase
    .from("lessons")
    .select(DETAIL_SELECT)
    .eq("teacher_id", teacherId)
    .in("slot_id", [...new Set(occurrences.map((o) => o.slot_id))])
    .in("lesson_date", [...new Set(occurrences.map((o) => o.lesson_date))]);
  if (error) throw error;
  return ((data ?? []) as ScheduleLessonRow[]).filter((row) =>
    wanted.has(`${row.slot_id}|${row.lesson_date}`)
  );
}
