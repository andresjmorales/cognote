import type { SupabaseClient } from "@supabase/supabase-js";
import { lessonHasEnded, oneToOne } from "@/lib/schedule";
import { fetchAllRows } from "@/lib/server/fetch-all";

/** A lesson that is over but has no attendance, so billing leaves it out. */
export interface UnmarkedLesson {
  lessonId: string;
  studentId: string;
  studentName: string;
  /** YYYY-MM-DD, studio-local. */
  lessonDate: string;
}

type StudentRef = { id: string; name: string; archived_at: string | null };

interface UnmarkedLessonRow {
  id: string;
  lesson_date: string;
  starts_at: string;
  duration_minutes: number;
  students: StudentRef | StudentRef[] | null;
  attendance: { id: string }[] | { id: string } | null;
}

/**
 * Lessons in [from, to] that have ended without attendance, oldest first.
 * Lessons after a student was archived are left out: they never took place.
 */
export async function loadUnmarkedLessons(
  supabase: SupabaseClient,
  teacherId: string,
  from: string,
  to: string,
  now: Date = new Date()
): Promise<UnmarkedLesson[]> {
  const rows = await fetchAllRows<UnmarkedLessonRow>(() =>
    supabase
      .from("lessons")
      .select(
        `
        id, lesson_date, starts_at, duration_minutes,
        students ( id, name, archived_at ),
        attendance!lesson_id ( id )
      `
      )
      .eq("teacher_id", teacherId)
      .gte("lesson_date", from)
      .lte("lesson_date", to)
  );

  const unmarked: (UnmarkedLesson & { startsAt: number })[] = [];
  for (const row of rows) {
    if (oneToOne(row.attendance) || !lessonHasEnded(row, now)) continue;
    const student = oneToOne(row.students);
    if (!student) continue;
    const startsAt = Date.parse(row.starts_at);
    if (student.archived_at && startsAt > Date.parse(student.archived_at)) continue;
    unmarked.push({
      lessonId: row.id,
      studentId: student.id,
      studentName: student.name,
      lessonDate: row.lesson_date,
      startsAt,
    });
  }
  return unmarked
    .sort((a, b) => a.startsAt - b.startsAt)
    .map(({ lessonId, studentId, studentName, lessonDate }) => ({
      lessonId,
      studentId,
      studentName,
      lessonDate,
    }));
}
