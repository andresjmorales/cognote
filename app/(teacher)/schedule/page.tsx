import { createClient, getSessionUserId } from "@/lib/supabase/server";
import {
  fetchOverlappingLessons,
  fetchSlotOccurrences,
} from "@/lib/server/schedule-lessons";
import {
  fetchRescheduledFrom,
  getPolicy,
  insertOccurrences,
  occurrenceRows,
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
  // new week, and Vercel's functions are a network hop away from the
  // database. Load everything that does not depend on the week together...
  const [policy, slotsRes, moved, studentsRes, attendanceRes, redeemedRes] =
    await Promise.all([
      getPolicy(supabase, userId),
      // Also the slots to materialize from (inactive ones are skipped).
      supabase
        .from("lesson_slots")
        .select("*, students ( name )")
        .eq("teacher_id", userId)
        .order("day_of_week")
        .order("start_time"),
      fetchRescheduledFrom(supabase, userId),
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
    ]);

  const today = toLocalDateString(new Date(), policy.timezone);
  const weekStart = startOfWeek(
    week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : today
  );
  const weekEnd = addDays(weekStart, 6);
  const weekStartUtc = zonedTimeToUtc(weekStart, "00:00", policy.timezone).toISOString();
  const weekEndUtc = zonedTimeToUtc(addDays(weekStart, 7), "00:00", policy.timezone).toISOString();

  // Materialize what this render shows. The 8-week forward horizon is only
  // rolled forward on the current week: re-upserting every slot × 8+ weeks on
  // each prev/next click was the bulk of week-switch latency, and the
  // dashboard and slot edits keep the horizon filled too.
  const showsToday = today >= weekStart && today <= weekEnd;
  const matTo = showsToday ? addDays(today, 56) : weekEnd;

  const rows = occurrenceRows(
    (slotsRes.data ?? []) as SlotRow[],
    moved,
    weekStart,
    matTo,
    policy.timezone
  );
  const weekRows = rows.filter((row) => row.lesson_date <= weekEnd);
  const horizonRows = rows.filter((row) => row.lesson_date > weekEnd);

  // ...then the week's rows. Almost every visit finds the week already
  // materialized, so read first and only when a slot occurrence is missing
  // insert it and read those rows. (Upserting alongside the first read would
  // race a concurrent render of the same week: the request that loses the
  // insert finds nothing to add and keeps a read taken before the rows
  // existed.) Rows past this week are never shown here, so they go in
  // parallel.
  const [weekLessons, , timedEventsRes, pointEventsRes] = await Promise.all([
    fetchOverlappingLessons(supabase, userId, weekEndUtc, weekStartUtc),
    insertOccurrences(supabase, horizonRows),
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
  const present = new Set(weekLessons.map((l) => `${l.slot_id}|${l.lesson_date}`));
  const missing = weekRows.filter(
    (row) => !present.has(`${row.slot_id}|${row.lesson_date}`)
  );
  let lessons = weekLessons;
  if (missing.length > 0) {
    await insertOccurrences(supabase, missing);
    // Rows that already existed (a concurrent render inserted them first)
    // are left alone by the upsert, and read here all the same.
    const added = await fetchSlotOccurrences(supabase, userId, missing);
    lessons = [...weekLessons, ...added].sort(
      (a, b) => a.starts_at.localeCompare(b.starts_at) || a.id.localeCompare(b.id)
    );
  }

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
