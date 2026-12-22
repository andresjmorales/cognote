import type { SupabaseClient } from "@supabase/supabase-js";
import { oneToOne } from "@/lib/schedule";

interface ClosureLessonRow {
  id: string;
  rescheduled_from_date: string | null;
  attendance: { status: string }[] | { status: string } | null;
  lesson_notes:
    | { body: string; private_body: string }[]
    | { body: string; private_body: string }
    | null;
  invoice_items: { id: string }[] | null;
  credit_redemptions: { id: string }[] | { id: string } | null;
}

/**
 * Whether a lesson is still just what its weekly slot generated. Anything a
 * person has acted on (marked, written about, invoiced, paid with a credit or
 * moved here on purpose) is the teacher's to decide about.
 */
export function isUntouchedLesson(lesson: ClosureLessonRow): boolean {
  const note = oneToOne(lesson.lesson_notes);
  return (
    !lesson.rescheduled_from_date &&
    !oneToOne(lesson.attendance) &&
    !note?.body?.trim() &&
    !note?.private_body?.trim() &&
    (lesson.invoice_items ?? []).length === 0 &&
    !oneToOne(lesson.credit_redemptions)
  );
}

/**
 * Take the upcoming weekly lessons on closed days off the schedule. Returns how
 * many went, and how many lessons on those days were left for the teacher.
 */
export async function clearClosedLessons(
  supabase: SupabaseClient,
  teacherId: string,
  from: string,
  to: string,
  now: Date = new Date()
): Promise<{ removed: number; kept: number }> {
  const { data, error } = await supabase
    .from("lessons")
    .select(
      "id, slot_id, rescheduled_from_date, attendance!lesson_id ( status ), lesson_notes ( body, private_body ), invoice_items ( id ), credit_redemptions ( id )"
    )
    .eq("teacher_id", teacherId)
    .gte("lesson_date", from)
    .lte("lesson_date", to)
    .gt("starts_at", now.toISOString());
  if (error) throw new Error(error.message);

  const lessons = (data ?? []) as unknown as (ClosureLessonRow & {
    slot_id: string | null;
  })[];
  const removable = lessons.filter((l) => l.slot_id && isUntouchedLesson(l));
  const removableIds = new Set(removable.map((l) => l.id));
  const kept = lessons.filter((l) => {
    const status = oneToOne(l.attendance)?.status;
    return (
      !removableIds.has(l.id) &&
      status !== "teacher_cancel" &&
      status !== "student_cancel"
    );
  }).length;

  const CHUNK = 100;
  const ids = [...removableIds];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { error: deleteError } = await supabase
      .from("lessons")
      .delete()
      .eq("teacher_id", teacherId)
      .in("id", ids.slice(i, i + CHUNK));
    if (deleteError) throw new Error(deleteError.message);
  }
  return { removed: ids.length, kept };
}
