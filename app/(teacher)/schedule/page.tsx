import { createClient } from "@/lib/supabase/server";
import { fetchOverlappingLessons } from "@/lib/server/schedule-lessons";
import { materializeLessons, getPolicy } from "@/lib/server/scheduling";
import {
  addDays,
  startOfWeek,
  toLocalDateString,
  zonedTimeToUtc,
  earnsMakeupCredit,
  creditIsValid,
  oneToOne,
} from "@/lib/schedule";
import type { AttendanceStatus } from "@/lib/supabase/types";
import { WeekView, type WeekLesson } from "@/components/teacher/schedule/WeekView";
import { BulkAttendancePanel } from "@/components/teacher/schedule/BulkAttendancePanel";
import { SlotManager } from "@/components/teacher/schedule/SlotManager";
import { MakeupPanel, type MakeupCredit } from "@/components/teacher/schedule/MakeupPanel";
import { formatEventDateKey } from "@/lib/events";
import Link from "next/link";

export const metadata = { title: "Schedule" };

export default async function SchedulePage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string }>;
}) {
  const { week } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const policy = await getPolicy(supabase, user.id);
  const today = toLocalDateString(new Date(), policy.timezone);
  const weekStart = startOfWeek(
    week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : today
  );
  const weekEnd = addDays(weekStart, 6);
  const weekStartUtc = zonedTimeToUtc(weekStart, "00:00", policy.timezone).toISOString();
  const weekEndUtc = zonedTimeToUtc(addDays(weekStart, 7), "00:00", policy.timezone).toISOString();

  // Materialize what this render shows. The 8-week forward horizon is only
  // rolled forward on the current week: re-upserting every slot × 8+ weeks on
  // each prev/next click (and on each prefetch of the adjacent weeks) was the
  // bulk of week-switch latency, and the dashboard and slot edits keep the
  // horizon filled too.
  const showsToday = today >= weekStart && today <= weekEnd;
  const matTo = showsToday ? addDays(today, 56) : weekEnd;
  await materializeLessons(supabase, user.id, weekStart, matTo, policy);

  const [
    lessons,
    slotsRes,
    studentsRes,
    attendanceRes,
    redeemedRes,
    timedEventsRes,
    pointEventsRes,
  ] = await Promise.all([
    fetchOverlappingLessons(supabase, user.id, weekEndUtc, weekStartUtc),
    supabase
      .from("lesson_slots")
      .select("*, students ( name )")
      .eq("teacher_id", user.id)
      .order("day_of_week")
      .order("start_time"),
    supabase
      .from("students")
      .select("id, name")
      .eq("teacher_id", user.id)
      .order("name"),
    // All non-attended attendance rows — make-up credit candidates
    supabase
      .from("attendance")
      .select(
        "id, status, notice_at, marked_at, lessons!lesson_id ( id, student_id, starts_at, duration_minutes, teacher_id, students ( name ) )"
      )
      .neq("status", "attended"),
    // Which credits are already redeemed by a make-up lesson
    supabase
      .from("lessons")
      .select("makeup_for")
      .eq("teacher_id", user.id)
      .not("makeup_for", "is", null),
    supabase
      .from("events")
      .select("id, title, location, starts_at, ends_at")
      .eq("teacher_id", user.id)
      .lt("starts_at", weekEndUtc)
      .gt("ends_at", weekStartUtc)
      .order("starts_at"),
    supabase
      .from("events")
      .select("id, title, location, starts_at, ends_at")
      .eq("teacher_id", user.id)
      .gte("starts_at", weekStartUtc)
      .lt("starts_at", weekEndUtc)
      .is("ends_at", null)
      .order("starts_at"),
  ]);

  const lessonCandidates: WeekLesson[] = lessons.map((l) => {
    const att = oneToOne(l.attendance as { id: string; status: AttendanceStatus; notice_at: string | null }[] | null);
    const note = oneToOne(
      l.lesson_notes as {
        body: string;
        private_body: string;
        shared_with_parent: boolean;
        emailed_at: string | null;
      }[] | null
    );
    return {
      id: l.id,
      studentId: l.student_id,
      studentName: (oneToOne(l.students as { name: string }[] | null))?.name ?? "Student",
      isAdHoc: !l.slot_id,
      isMakeup: !!l.makeup_for,
      isHomeVisit: Boolean(l.is_home_visit),
      rescheduledFromDate: l.rescheduled_from_date,
      lessonDate: l.lesson_date,
      startsAt: l.starts_at,
      durationMinutes: l.duration_minutes,
      attendance: att ? { status: att.status, noticeAt: att.notice_at } : null,
      note: note
        ? {
            body: note.body,
            privateBody: note.private_body ?? "",
            sharedWithParent: note.shared_with_parent,
            emailedAt: note.emailed_at,
          }
        : null,
    };
  });

  const gridLessons = lessonCandidates.filter((lesson) => {
    const startsAtMs = Date.parse(lesson.startsAt);
    return (
      startsAtMs < Date.parse(weekEndUtc) &&
      startsAtMs + lesson.durationMinutes * 60_000 > Date.parse(weekStartUtc)
    );
  });
  const attendanceLessons = lessonCandidates.filter(
    (lesson) => lesson.lessonDate >= weekStart && lesson.lessonDate <= weekEnd
  );

  const weekEvents = [...(timedEventsRes.data ?? []), ...(pointEventsRes.data ?? [])]
    .map((e) => ({
      id: e.id,
      title: e.title,
      location: e.location ?? "",
      startsAt: e.starts_at,
      endsAt: e.ends_at as string | null,
      localDate: formatEventDateKey(e.starts_at, policy.timezone),
    }))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));

  const redeemed = new Set(
    (redeemedRes.data ?? []).map((l) => l.makeup_for as string)
  );
  const credits: MakeupCredit[] = (attendanceRes.data ?? [])
    .map((a) => ({
      ...a,
      lesson: oneToOne(
        a.lessons as unknown as
          | {
              id: string;
              student_id: string;
              starts_at: string;
              duration_minutes: number;
              teacher_id: string;
              students: { name: string } | { name: string }[] | null;
            }[]
          | null
      ),
    }))
    .filter(
      (a) =>
        a.lesson &&
        a.lesson.teacher_id === user.id &&
        !redeemed.has(a.id) &&
        earnsMakeupCredit(
          a.status as AttendanceStatus,
          a.notice_at,
          a.lesson.starts_at,
          policy
        ) &&
        creditIsValid(a.marked_at, policy)
    )
    .map((a) => ({
      attendanceId: a.id,
      status: a.status as AttendanceStatus,
      studentId: a.lesson!.student_id,
      studentName: oneToOne(a.lesson!.students as { name: string }[] | null)?.name ?? "Student",
      missedAt: a.lesson!.starts_at,
      durationMinutes: a.lesson!.duration_minutes,
    }));

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold">Schedule</h1>
        <p className="text-muted text-sm mt-1">
          Tap a lesson to mark attendance and jot a note for the family. Weekly
          lessons come from the recurring slots below.
        </p>
      </div>

      <WeekView
        weekStart={weekStart}
        today={today}
        timezone={policy.timezone}
        lessons={gridLessons}
        events={weekEvents}
        students={studentsRes.data ?? []}
        durationOptions={policy.lesson_duration_options}
        cancellationWindowHours={policy.cancellation_window_hours}
      />

      <BulkAttendancePanel lessons={attendanceLessons} timezone={policy.timezone} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-8">
        <div className="space-y-6">
          <SlotManager
            slots={(slotsRes.data ?? []).map((s) => ({
              ...s,
              studentName: oneToOne(s.students as { name: string }[] | null)?.name ?? "Student",
            }))}
            students={studentsRes.data ?? []}
            durationOptions={policy.lesson_duration_options}
            today={today}
          />
        </div>
        <div className="space-y-6">
          <MakeupPanel credits={credits} timezone={policy.timezone} />
          <p className="text-sm text-muted">
            Cancellation window, make-up rules, and time blocks live in{" "}
            <Link href="/studio" className="text-primary hover:underline">
              Studio
            </Link>
            .
          </p>
        </div>
      </div>
    </div>
  );
}
