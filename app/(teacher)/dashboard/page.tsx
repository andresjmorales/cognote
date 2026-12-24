import { stringFromUserMetadata } from "@/lib/onboarding";
import Link from "next/link";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { familyDisplayName } from "@/lib/guardians";
import { ageFromBirthdate } from "@/lib/students";
import { isActiveStudentPlan } from "@/lib/student-plans";
import {
  fetchClosures,
  fetchOccurrenceKeys,
  fetchRescheduledFrom,
  getPolicy,
  insertOccurrences,
  missingOccurrences,
  occurrenceRows,
  possibleTodays,
} from "@/lib/server/scheduling";
import {
  addDays,
  startOfWeek,
  toLocalDateString,
  formatLessonTime,
  formatLessonDate,
  lessonHasEnded,
  oneToOne,
  type SlotRow,
} from "@/lib/schedule";
import { loadUnmarkedLessons } from "@/lib/server/unmarked-lessons";
import { defaultInvoicePeriod, formatCalendarDate } from "@/lib/billing";
import type { AttendanceStatus } from "@/lib/supabase/types";
import { DASHBOARD_STUDENT_PREVIEW_LIMIT } from "@/lib/ui-constants";

export const metadata = { title: "Dashboard" };

interface SessionRow {
  id: string;
  mode: string | null;
  started_at: string;
  completed_at: string | null;
  total_correct: number;
  total_questions: number;
  student_plans: {
    students: { id: string; name: string; teacher_id: string } | null;
    plans: { name: string } | null;
  } | null;
}

interface LessonRow {
  id: string;
  lesson_date: string;
  starts_at: string;
  duration_minutes?: number;
  students: { id: string; name: string }[] | { id: string; name: string } | null;
  attendance: { status: AttendanceStatus }[] | { status: AttendanceStatus } | null;
  lesson_notes?: { id: string }[] | { id: string } | null;
}

interface StudentPracticeSession {
  id: string;
  started_at: string;
  completed_at: string | null;
  total_correct: number;
  total_questions: number;
}

interface StudentRow {
  id: string;
  name: string;
  birthdate: string | null;
  created_at: string;
  guardians: { name: string; family_name: string | null } | null;
  student_plans:
    | {
        id: string;
        unassigned_at: string | null;
        practice_sessions: StudentPracticeSession[] | null;
      }[]
    | null;
}

export default async function DashboardPage() {
  const supabase = await createClient();
  const user = await getSessionUser(supabase);

  if (!user) return null;

  // Everything that does not need the teacher's timezone loads together,
  // including which upcoming slot occurrences already exist; lessons are only
  // materialized when one is missing (rare), instead of on every visit.
  const { earliest, latest } = possibleTodays();
  const [
    policy,
    { data: slots },
    moved,
    existing,
    { data: studentsData },
    { data: recentSessionsData },
    closures,
  ] = await Promise.all([
    getPolicy(supabase, user.id),
    supabase
      .from("lesson_slots")
      .select("*")
      .eq("teacher_id", user.id)
      .eq("active", true),
    fetchRescheduledFrom(supabase, user.id),
    fetchOccurrenceKeys(supabase, user.id, earliest, addDays(latest, 28)),
    supabase
      .from("students")
      .select(
        `
        id, name, birthdate, created_at,
        guardians ( name, family_name ),
        student_plans (
          id, unassigned_at,
          practice_sessions (
            id, started_at, completed_at, total_correct, total_questions
          )
        )
      `
      )
      .eq("teacher_id", user.id)
      .order("name"),
    supabase
      .from("practice_sessions")
      .select(
        `
        id, mode, started_at, completed_at, total_correct, total_questions,
        student_plans!inner (
          students!inner ( id, name, teacher_id ),
          plans!inner ( name )
        )
      `
      )
      .order("started_at", { ascending: false })
      .limit(10),
    fetchClosures(supabase, user.id, earliest, addDays(latest, 28)).catch(() => []),
  ]);
  const today = toLocalDateString(new Date(), policy.timezone);
  await insertOccurrences(
    supabase,
    missingOccurrences(
      occurrenceRows(
        (slots ?? []) as SlotRow[],
        moved,
        today,
        addDays(today, 28),
        policy.timezone,
        closures
      ),
      existing
    )
  );

  const [
    { data: upcomingLessonsData },
    { data: recentLessonsData },
    unmarkedLessons,
  ] = await Promise.all([
      supabase
        .from("lessons")
        .select(
          `
          id, lesson_date, starts_at, duration_minutes,
          students ( id, name ),
          attendance!lesson_id ( status )
        `
        )
        .eq("teacher_id", user.id)
        .gte("lesson_date", today)
        .lte("lesson_date", addDays(today, 28))
        .order("starts_at"),
      supabase
        .from("lessons")
        .select(
          `
          id, lesson_date, starts_at,
          students ( id, name ),
          attendance!lesson_id ( status ),
          lesson_notes ( id )
        `
        )
        .eq("teacher_id", user.id)
        .lte("lesson_date", today)
        .order("starts_at", { ascending: false })
        .limit(12),
      // This month and last: the lessons an invoice run would still bill.
      loadUnmarkedLessons(
        supabase,
        user.id,
        defaultInvoicePeriod(today, "monthly").start,
        today
      ).catch(() => []),
    ]);

  const students = (studentsData ?? []) as unknown as StudentRow[];
  const recentSessions = (recentSessionsData ?? []) as unknown as SessionRow[];
  const upcomingLessons = (upcomingLessonsData ?? []) as unknown as LessonRow[];
  const recentLessons = (recentLessonsData ?? []) as unknown as LessonRow[];

  const teacherSessions = recentSessions.filter(
    (s) => s.student_plans?.students?.teacher_id === user.id
  );
  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 7);
  const sessionsThisWeek = teacherSessions.filter(
    (s) => new Date(s.started_at) > weekAgo
  );
  const weeklyQuestions = sessionsThisWeek.reduce(
    (sum, s) => sum + (s.total_questions ?? 0),
    0
  );
  const weeklyCorrect = sessionsThisWeek.reduce(
    (sum, s) => sum + (s.total_correct ?? 0),
    0
  );
  const weeklyAccuracy =
    weeklyQuestions > 0 ? Math.round((weeklyCorrect / weeklyQuestions) * 100) : null;
  const dashboardTitle =
    policy.studio_name?.trim() ||
    stringFromUserMetadata(user.user_metadata, "display_name") ||
    "Dashboard";

  const activeAssignmentCount = students.reduce(
    (count, student) =>
      count + (student.student_plans ?? []).filter(isActiveStudentPlan).length,
    0
  );
  const nextLessons = upcomingLessons.filter((lesson) => {
    // Marked lessons are done or cancelled; unmarked ones count until they end.
    return !oneToOne(lesson.attendance)?.status && !lessonHasEnded(lesson);
  });
  const nextLesson = nextLessons[0] ?? null;
  const nextByStudent = new Map<string, LessonRow>();
  for (const lesson of nextLessons) {
    const student = oneToOne(lesson.students);
    if (student && !nextByStudent.has(student.id)) {
      nextByStudent.set(student.id, lesson);
    }
  }
  const needsNoteLesson = recentLessons.find((lesson) => {
    const status = oneToOne(lesson.attendance)?.status;
    const note = oneToOne(lesson.lesson_notes);
    return status && !note;
  });

  const allStudents = students;
  const studentPreview = [...allStudents]
    .sort((a, b) => {
      const aNext = nextByStudent.get(a.id)?.starts_at;
      const bNext = nextByStudent.get(b.id)?.starts_at;
      if (aNext && bNext) return aNext.localeCompare(bNext);
      if (aNext) return -1;
      if (bNext) return 1;
      return String(a.name).localeCompare(String(b.name));
    })
    .slice(0, DASHBOARD_STUDENT_PREVIEW_LIMIT);
  const studentsHidden = Math.max(0, allStudents.length - studentPreview.length);

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="text-2xl font-bold">
            {dashboardTitle === "Dashboard"
              ? "Dashboard"
              : `${dashboardTitle} Dashboard`}
          </h1>
          <p className="text-sm text-muted mt-1">
            Today&apos;s teaching snapshot, recent practice, and quick follow-ups.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Link href="/lessons/new">
            <Button size="sm">New Lesson</Button>
          </Link>
          <Link href="/students">
            <Button size="sm" variant="secondary">
              Add Student
            </Button>
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
        <Link href="/students">
          <Card className="hover:border-primary/50 transition-colors cursor-pointer group bg-primary/5">
            <div className="text-sm text-muted">Students</div>
            <div className="text-3xl font-bold mt-1">{allStudents.length}</div>
          </Card>
        </Link>
        <Link href="/lessons">
          <Card className="hover:border-primary/50 transition-colors cursor-pointer group bg-accent/5">
            <div className="flex items-center justify-between">
              <div className="text-sm text-muted">Active Assignments</div>
              <span className="text-muted text-xs group-hover:text-primary transition-colors">View all →</span>
            </div>
            <div className="text-3xl font-bold mt-1">{activeAssignmentCount}</div>
          </Card>
        </Link>
        <Card className="bg-success/5">
          <div className="text-sm text-muted">Practice This Week</div>
          <div className="flex items-end gap-3 mt-1">
            <div className="text-3xl font-bold">{sessionsThisWeek.length}</div>
            {weeklyAccuracy !== null && (
              <div className="text-sm text-success-strong font-medium pb-1">
                {weeklyAccuracy}% avg
              </div>
            )}
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-8">
        <Card padding="sm" className="border-primary/20">
          <div className="text-xs font-semibold text-muted uppercase tracking-wide mb-2">
            Next Lesson
          </div>
          {nextLesson ? (
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-semibold">
                  {oneToOne(nextLesson.students as { name: string }[] | null)?.name ??
                    "Student"}
                </div>
                <div className="text-sm text-muted">
                  {formatLessonDate(nextLesson.starts_at, policy.timezone, "long")} at{" "}
                  {formatLessonTime(nextLesson.starts_at, policy.timezone)}
                </div>
              </div>
              <Link
                href={`/schedule?week=${startOfWeek(nextLesson.lesson_date)}`}
                className="text-sm text-primary font-medium hover:underline"
              >
                Open schedule
              </Link>
            </div>
          ) : (
            <div className="text-sm text-muted">No upcoming lessons scheduled.</div>
          )}
        </Card>
        <Card padding="sm" className="border-warning/30 bg-warning/5">
          <div className="text-xs font-semibold text-muted uppercase tracking-wide mb-2">
            Follow-Up
          </div>
          <div className="space-y-3">
            {unmarkedLessons.length > 0 && (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold">
                    Mark attendance for {unmarkedLessons.length} past lesson
                    {unmarkedLessons.length === 1 ? "" : "s"}
                  </div>
                  <div className="text-sm text-muted">
                    Since {formatCalendarDate(unmarkedLessons[0].lessonDate)}.
                    Unmarked lessons are left off invoices.
                  </div>
                </div>
                <Link
                  href={`/schedule?week=${startOfWeek(unmarkedLessons[0].lessonDate)}`}
                  className="text-sm text-primary font-medium hover:underline"
                >
                  Mark
                </Link>
              </div>
            )}
            {needsNoteLesson && (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold">
                    Add notes for{" "}
                    {oneToOne(needsNoteLesson.students as { name: string }[] | null)
                      ?.name ?? "student"}
                  </div>
                  <div className="text-sm text-muted">
                    Last marked lesson:{" "}
                    {formatLessonDate(needsNoteLesson.starts_at, policy.timezone)}
                  </div>
                </div>
                <Link
                  href={`/schedule?week=${startOfWeek(needsNoteLesson.lesson_date)}`}
                  className="text-sm text-primary font-medium hover:underline"
                >
                  Add note
                </Link>
              </div>
            )}
            {unmarkedLessons.length === 0 && !needsNoteLesson && (
              <div className="text-sm text-muted">
                No lessons waiting on attendance or notes.
              </div>
            )}
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div>
          <div className="flex items-baseline justify-between gap-3 mb-3">
            <h2 className="text-lg font-semibold">Students</h2>
            {allStudents.length > 0 && (
              <Link
                href="/students"
                className="text-sm text-primary hover:underline shrink-0"
              >
                {studentsHidden > 0
                  ? `View all ${allStudents.length} →`
                  : "Manage students →"}
              </Link>
            )}
          </div>
          {!allStudents.length ? (
            <Card className="text-center text-muted">
              <p>No students yet.</p>
              <Link href="/students" className="text-primary text-sm hover:underline">
                Add your first student
              </Link>
            </Card>
          ) : (
            <div className="flex flex-col gap-3">
              {studentPreview.map((s) => {
                const family = s.guardians ? familyDisplayName(s.guardians) : null;
                const age = s.birthdate ? ageFromBirthdate(s.birthdate) : null;
                const activeAssignments = (s.student_plans ?? []).filter(isActiveStudentPlan);
                const sessions = (s.student_plans ?? []).flatMap(
                  (sp) => sp.practice_sessions ?? []
                );
                const latestSession = sessions.sort(
                  (a, b) =>
                    new Date(b.started_at).getTime() -
                    new Date(a.started_at).getTime()
                )[0];
                const next = nextByStudent.get(s.id);
                return (
                  <Link key={s.id} href={`/students/${s.id}`} className="block">
                    <Card
                      padding="sm"
                      className="hover:border-primary/40 transition-colors cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="font-semibold">{s.name}</div>
                          <div className="text-xs text-muted mt-0.5">
                            {[family, age !== null ? `age ${age}` : null]
                              .filter(Boolean)
                              .join(" · ") || "No family linked"}
                          </div>
                          <div className="text-xs text-muted mt-1">
                            {activeAssignments.length} active lesson
                            {activeAssignments.length !== 1 && "s"}
                            {latestSession &&
                              ` · practiced ${new Date(latestSession.started_at).toLocaleDateString()}`}
                          </div>
                        </div>
                        <div className="text-right text-xs text-muted shrink-0">
                          {next ? (
                            <>
                              <div className="font-medium text-foreground">Next</div>
                              <div>{formatLessonTime(next.starts_at, policy.timezone)}</div>
                              <div>{formatLessonDate(next.starts_at, policy.timezone)}</div>
                            </>
                          ) : (
                            "No slot"
                          )}
                        </div>
                      </div>
                    </Card>
                  </Link>
                );
              })}
              {studentsHidden > 0 && (
                <Link href="/students" className="text-sm text-muted hover:text-primary hover:underline">
                  +{studentsHidden} more on the Students page
                </Link>
              )}
            </div>
          )}
        </div>

        <div>
          <h2 className="text-lg font-semibold mb-3">Recent Activity</h2>
          {!teacherSessions.length ? (
            <Card className="text-center text-muted">
              <p>No practice sessions yet.</p>
            </Card>
          ) : (
            <div className="border border-border rounded-lg overflow-hidden">
              {teacherSessions.slice(0, 5).map((s, i) => {
                const pct =
                  s.total_questions > 0
                    ? Math.round((s.total_correct / s.total_questions) * 100)
                    : 0;
                const studentId = s.student_plans?.students?.id;
                return (
                  <div
                    key={s.id}
                    className={`flex justify-between items-center px-3 py-2 text-sm${i > 0 ? " border-t border-border" : ""}`}
                  >
                    <div>
                      {studentId ? (
                        <Link href={`/students/${studentId}`} className="font-medium hover:text-primary transition-colors">
                          {s.student_plans?.students?.name}
                        </Link>
                      ) : (
                        <span className="font-medium">{s.student_plans?.students?.name}</span>
                      )}
                      <span className="text-muted ml-2">
                        {s.student_plans?.plans?.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span
                        className={
                          pct >= 80
                            ? "text-success-strong font-medium"
                            : pct >= 50
                              ? "text-accent-strong font-medium"
                              : "text-error font-medium"
                        }
                      >
                        {pct}%
                      </span>
                      <span className="text-muted">
                        {new Date(s.started_at).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
