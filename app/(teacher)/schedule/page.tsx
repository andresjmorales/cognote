import { createClient, getSessionUserId } from "@/lib/supabase/server";
import { fetchOverlappingLessons } from "@/lib/server/schedule-lessons";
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
  zonedTimeToUtc,
  earnsMakeupCredit,
  creditIsValid,
  oneToOne,
  type SlotRow,
} from "@/lib/schedule";
import type { AttendanceStatus } from "@/lib/supabase/types";
import { WeekView, type WeekLesson } from "@/components/teacher/schedule/WeekView";
import { BulkAttendancePanel } from "@/components/teacher/schedule/BulkAttendancePanel";
import { SlotManager } from "@/components/teacher/schedule/SlotManager";
import { MakeupPanel, type MakeupCredit } from "@/components/teacher/schedule/MakeupPanel";
import {
  MoveRequestsPanel,
  type MoveRequest,
} from "@/components/teacher/schedule/MoveRequestsPanel";
import { closuresBetween, formatClosureDates } from "@/lib/closures";
import { familyDisplayName } from "@/lib/guardians";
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
  const userId = await getSessionUserId(supabase);
  if (!userId) return null;

  // Every Supabase round trip here sits between the prev/next click and the
  // new week. Load everything that does not need the teacher's timezone
  // together, including which slot occurrences already exist across every
  // range this render could materialize (the exact local dates are only known
  // once the policy is in)...
  const requestedWeek =
    week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? startOfWeek(week) : null;
  const { earliest, latest } = possibleTodays();
  const keysFrom = requestedWeek ?? startOfWeek(earliest);
  const keysWeekEnd = addDays(requestedWeek ?? startOfWeek(latest), 6);
  const mayShowToday = keysFrom <= latest && keysWeekEnd >= earliest;
  const keysTo =
    mayShowToday && addDays(latest, 56) > keysWeekEnd
      ? addDays(latest, 56)
      : keysWeekEnd;

  const [
    policy,
    slotsRes,
    moved,
    existing,
    studentsRes,
    attendanceRes,
    redeemedRes,
    closures,
    moveRequestsRes,
  ] = await Promise.all([
      getPolicy(supabase, userId),
      // Also the slots to materialize from (inactive ones are skipped).
      supabase
        .from("lesson_slots")
        .select("*, students ( name )")
        .eq("teacher_id", userId)
        .order("day_of_week")
        .order("start_time"),
      fetchRescheduledFrom(supabase, userId),
      fetchOccurrenceKeys(supabase, userId, keysFrom, keysTo),
      supabase
        .from("students")
        .select("id, name")
        .eq("teacher_id", userId)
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
        .eq("teacher_id", userId)
        .not("makeup_for", "is", null),
      fetchClosures(supabase, userId, keysFrom, keysTo).catch(() => []),
      supabase
        .from("reschedule_requests")
        .select(
          "id, message, created_at, guardians ( name, family_name ), lessons!inner ( id, starts_at, duration_minutes, students ( name ), attendance!lesson_id ( id ) )"
        )
        .eq("teacher_id", userId)
        .eq("status", "open")
        .gte("lessons.starts_at", new Date().toISOString())
        .order("created_at"),
    ]);

  const today = toLocalDateString(new Date(), policy.timezone);
  const weekStart = requestedWeek ?? startOfWeek(today);
  const weekEnd = addDays(weekStart, 6);
  const weekStartUtc = zonedTimeToUtc(weekStart, "00:00", policy.timezone).toISOString();
  const weekEndUtc = zonedTimeToUtc(addDays(weekStart, 7), "00:00", policy.timezone).toISOString();

  // Materialize what this render shows. The 8-week forward horizon is only
  // rolled forward on the current week: re-upserting every slot × 8+ weeks on
  // each prev/next click was the bulk of week-switch latency, and the
  // dashboard and slot edits keep the horizon filled too.
  const showsToday = today >= weekStart && today <= weekEnd;
  const matTo = showsToday ? addDays(today, 56) : weekEnd;

  const missing = missingOccurrences(
    occurrenceRows(
      (slotsRes.data ?? []) as SlotRow[],
      moved,
      weekStart,
      matTo,
      policy.timezone,
      closures
    ),
    existing
  );
  // ...then the week. The usual visit finds nothing missing and writes
  // nothing. Missing occurrences in this week go in before the reads; ones
  // past it are never shown here, so they go in alongside.
  await insertOccurrences(
    supabase,
    missing.filter((row) => row.lesson_date <= weekEnd)
  );
  const [lessons, , timedEventsRes, pointEventsRes] = await Promise.all([
    fetchOverlappingLessons(supabase, userId, weekEndUtc, weekStartUtc),
    insertOccurrences(
      supabase,
      missing.filter((row) => row.lesson_date > weekEnd)
    ),
    supabase
      .from("events")
      .select("id, title, location, starts_at, ends_at")
      .eq("teacher_id", userId)
      .lt("starts_at", weekEndUtc)
      .gt("ends_at", weekStartUtc)
      .order("starts_at"),
    supabase
      .from("events")
      .select("id, title, location, starts_at, ends_at")
      .eq("teacher_id", userId)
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
        a.lesson.teacher_id === userId &&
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

  // A request for a lesson that has since been cancelled needs no answer.
  const moveRequests: MoveRequest[] = (moveRequestsRes.data ?? []).flatMap((r) => {
    const lesson = oneToOne(
      r.lessons as unknown as {
        id: string;
        starts_at: string;
        duration_minutes: number;
        students: { name: string } | null;
        attendance: { id: string }[] | { id: string } | null;
      } | null
    );
    if (!lesson || oneToOne(lesson.attendance)) return [];
    const family = oneToOne(
      r.guardians as unknown as { name: string; family_name: string | null } | null
    );
    return [
      {
        id: r.id,
        message: r.message,
        familyName: family ? familyDisplayName(family) : "Family",
        studentName: lesson.students?.name ?? "Student",
        lessonId: lesson.id,
        startsAt: lesson.starts_at,
        week: startOfWeek(toLocalDateString(new Date(lesson.starts_at), policy.timezone)),
      },
    ];
  });
  const weekClosures = closuresBetween(closures, weekStart, weekEnd);

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold">Schedule</h1>
        <p className="text-muted text-sm mt-1">
          Tap a lesson to mark attendance and jot a note for the family. Weekly
          lessons come from the recurring slots below.
        </p>
      </div>

      <MoveRequestsPanel requests={moveRequests} timezone={policy.timezone} />

      {weekClosures.map((closure) => (
        <p
          key={closure.id}
          className="text-sm rounded-lg bg-accent/15 text-accent-strong px-3 py-2 mb-4"
        >
          <span className="font-semibold">
            Studio closed{closure.title && `: ${closure.title}`}
          </span>{" "}
          · {formatClosureDates(closure)}
        </p>
      ))}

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
            timezone={policy.timezone}
          />
        </div>
        <div className="space-y-6">
          <MakeupPanel credits={credits} timezone={policy.timezone} />
          <p className="text-sm text-muted">
            Closures, cancellation window, make-up rules, and time blocks live
            in{" "}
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
