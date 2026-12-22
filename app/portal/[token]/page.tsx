import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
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
  toLocalDateString,
  formatLessonTime,
  formatLessonDate,
  formatShortDate,
  lessonHasEnded,
  ATTENDANCE_LABELS,
  oneToOne,
  type SlotRow,
} from "@/lib/schedule";
import type { AttendanceStatus, RsvpStatus } from "@/lib/supabase/types";
import { Card } from "@/components/ui/card";
import { BrandMark } from "@/components/brand/BrandMark";
import { familyDisplayName } from "@/lib/guardians";
import { isActiveStudentPlan } from "@/lib/student-plans";
import {
  formatCalendarDate,
  formatMoney,
  summarizePayments,
} from "@/lib/billing";
import { describeCreditPackage } from "@/lib/credits";
import {
  loadCreditBalances,
  type CreditPackageWithBalance,
} from "@/lib/server/credits";
import { isValidPaymentQrDataUrl } from "@/lib/payment-qr";
import { formatEventWhen } from "@/lib/events";
import { closuresBetween, formatClosureDates, type StudioClosure } from "@/lib/closures";
import type { PracticeLogEntry } from "@/lib/practice-log";
import { PortalMoveRequest } from "@/components/portal/PortalMoveRequest";
import { PortalPracticeLog } from "@/components/portal/PortalPracticeLog";
import { PortalCancelButton } from "@/components/portal/PortalCancelButton";
import { PortalEventRsvp } from "@/components/portal/PortalEventRsvp";
import { PortalPolicyBanner } from "@/components/portal/PortalPolicyBanner";
import { StudioPoliciesSection } from "@/components/portal/StudioPoliciesSection";
import { loadStudentStreakSummary } from "@/lib/server/streaks";

export const metadata: Metadata = { title: "Family Portal" };

interface PortalLesson {
  id: string;
  student_id: string;
  lesson_date: string;
  starts_at: string;
  duration_minutes: number;
  makeup_for: string | null;
  attendance: { status: AttendanceStatus }[] | { status: AttendanceStatus } | null;
}

interface MoveRequest {
  lesson_id: string;
  status: string;
  reply: string;
}

function lessonIsUpcoming(
  lesson: PortalLesson,
  status: AttendanceStatus | undefined,
  cancelled: boolean
) {
  return (
    !cancelled &&
    status !== "attended" &&
    status !== "no_show" &&
    new Date(lesson.starts_at).getTime() > Date.now()
  );
}

function PortalLessonCard({
  lesson,
  timezone,
  token,
  windowHours,
  moveRequests,
}: {
  lesson: PortalLesson;
  timezone: string;
  token: string;
  windowHours: number;
  /** Each lesson's latest request to move it; null when the studio has them off. */
  moveRequests: Map<string, MoveRequest> | null;
}) {
  const moveRequest = moveRequests?.get(lesson.id);
  const status = oneToOne(lesson.attendance)?.status;
  const cancelled = status === "teacher_cancel" || status === "student_cancel";
  const upcoming = lessonIsUpcoming(lesson, status, cancelled);

  return (
    <Card padding="sm">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className={`font-medium ${cancelled ? "line-through text-muted" : ""}`}>
            {formatLessonDate(lesson.starts_at, timezone)} ·{" "}
            {formatLessonTime(lesson.starts_at, timezone)}
          </div>
          <div className="text-xs text-muted">
            {lesson.duration_minutes} min
            {lesson.makeup_for && " · make-up"}
          </div>
        </div>
        {cancelled && status && (
          <span className="text-xs text-error font-medium">
            {ATTENDANCE_LABELS[status]}
          </span>
        )}
        {upcoming && (
          <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
            {moveRequests && moveRequest?.status !== "open" && (
              <PortalMoveRequest token={token} lessonId={lesson.id} />
            )}
            <PortalCancelButton
              token={token}
              lessonId={lesson.id}
              windowHours={windowHours}
            />
          </div>
        )}
        {upcoming && moveRequest?.status === "open" && (
          <p className="text-xs text-muted basis-full">
            You asked to move this lesson. Waiting for your teacher.
          </p>
        )}
        {upcoming && moveRequest?.status === "declined" && (
          <p className="text-xs text-muted basis-full">
            Your teacher can&apos;t move this lesson.
            {moveRequest.reply && ` “${moveRequest.reply}”`}
          </p>
        )}
      </div>
    </Card>
  );
}

export default async function PortalPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ welcome?: string }>;
}) {
  const { token } = await params;
  const welcome = (await searchParams).welcome;
  const justJoined = welcome === "1" || welcome === "emailed";
  const supabase = createServiceClient();

  const { data: guardian } = await supabase
    .from("guardians")
    .select("id, name, family_name, teacher_id, students ( id, name )")
    .eq("portal_token", token)
    .single();

  if (!guardian) notFound();

  const students = (guardian.students ?? []) as { id: string; name: string }[];
  const studentIds = students.map((s) => s.id);

  // Everything below is keyed by the guardian, so it loads in one round
  // (plus whatever needs the policy, which starts as soon as it arrives).
  // Lessons are read across every date "today" could be before the studio's
  // timezone is known, and narrowed in memory.
  const teacherId = guardian.teacher_id as string;
  const { earliest, latest } = possibleTodays();
  const policyPending = getPolicy(supabase, teacherId);
  const lessonsFor = (from: string, to: string) =>
    supabase
      .from("lessons")
      .select(
        "id, student_id, lesson_date, starts_at, duration_minutes, makeup_for, attendance!lesson_id ( status )"
      )
      .in("student_id", studentIds)
      .gte("lesson_date", from)
      .lte("lesson_date", to)
      .order("starts_at");
  const [policy, { data: sharedDocumentRows }, invoicesRes, family] =
    await Promise.all([
      policyPending,
      supabase
        .from("studio_documents")
        .select("id, title, description, original_filename")
        .eq("teacher_id", teacherId)
        .eq("shared_with_families", true)
        .order("created_at", { ascending: false }),
      supabase
        .from("invoices")
        .select(
          "id, period_start, period_end, status, subtotal_cents, currency, stripe_checkout_url, payments ( amount_cents )"
        )
        .eq("guardian_id", guardian.id)
        .in("status", ["sent", "paid"])
        .order("period_end", { ascending: false })
        .limit(12),
      studentIds.length === 0
        ? null
        : Promise.all([
            supabase
              .from("lesson_slots")
              .select("*")
              .eq("teacher_id", teacherId)
              .eq("active", true),
            fetchRescheduledFrom(supabase, teacherId),
            fetchOccurrenceKeys(supabase, teacherId, earliest, addDays(latest, 28)),
            lessonsFor(earliest, addDays(latest, 28)),
            supabase
              .from("student_plans")
              .select("id, token, student_id, unassigned_at, plans ( name )")
              .in("student_id", studentIds)
              .order("assigned_at", { ascending: false }),
            supabase
              .from("lesson_notes")
              .select("id, body, lessons!inner ( lesson_date, student_id )")
              .eq("shared_with_parent", true)
              .in("lessons.student_id", studentIds)
              .order("updated_at", { ascending: false })
              .limit(6),
            supabase
              .from("sheet_music_assignments")
              .select(
                `
                id, student_id, assignment_note, due_date, unassigned_at,
                music_library_items ( title, composer, format )
              `
              )
              .in("student_id", studentIds)
              .is("unassigned_at", null)
              .order("assigned_at", { ascending: false }),
            supabase
              .from("events")
              .select(
                `
                id, title, description, location, starts_at, ends_at,
                event_students!inner (
                  student_id, repertoire, sort_order,
                  students ( id, name )
                ),
                event_rsvps (
                  id, status, party_size, note, guardian_id
                )
              `
              )
              .eq("teacher_id", teacherId)
              .gte("starts_at", new Date().toISOString())
              .in("event_students.student_id", studentIds)
              .order("starts_at"),
            loadCreditBalances(supabase, teacherId, policyPending, studentIds),
            Promise.all(
              students.map(async (student) => ({
                studentId: student.id,
                summary: await loadStudentStreakSummary(
                  supabase,
                  student.id,
                  policyPending
                ),
              }))
            ),
            fetchClosures(supabase, teacherId, earliest, addDays(latest, 28)).catch(
              () => []
            ),
            supabase
              .from("reschedule_requests")
              .select("lesson_id, status, reply")
              .eq("guardian_id", guardian.id)
              .neq("status", "moved")
              .order("created_at", { ascending: false })
              .limit(100),
            supabase
              .from("practice_logs")
              .select("id, student_id, practiced_on, minutes, note")
              .eq("teacher_id", teacherId)
              .in("student_id", studentIds)
              .gte("practiced_on", addDays(earliest, -14))
              .order("practiced_on", { ascending: false })
              .order("created_at", { ascending: false }),
          ]),
    ]);
  const sharedDocuments = (sharedDocumentRows ?? []).map((d) => ({
    id: d.id as string,
    title: d.title as string,
    description: d.description as string,
    originalFilename: d.original_filename as string,
  }));
  const today = toLocalDateString(new Date(), policy.timezone);

  let lessons: PortalLesson[] = [];
  let practiceLinks: {
    id: string;
    token: string;
    student_id: string;
    unassigned_at: string | null;
    plans: { name: string } | null;
  }[] = [];
  let sheetMusic: {
    id: string;
    student_id: string;
    assignment_note: string;
    due_date: string | null;
    music_library_items: {
      title: string;
      composer: string;
      format: string;
    } | null;
  }[] = [];
  let sharedNotes: {
    id: string;
    body: string;
    lessons: { lesson_date: string; student_id: string } | null;
  }[] = [];
  let invoices: {
    id: string;
    period_start: string;
    period_end: string;
    status: string;
    subtotal_cents: number;
    currency: string;
    stripe_checkout_url: string | null;
    payments: { amount_cents: number }[] | null;
  }[] = [];
  let portalEvents: {
    id: string;
    title: string;
    description: string;
    location: string;
    starts_at: string;
    ends_at: string | null;
    performers: { name: string; repertoire: string }[];
    rsvp: {
      id: string;
      status: RsvpStatus;
      party_size: number | null;
      note: string;
    } | null;
  }[] = [];
  const streakByStudent = new Map<string, number>();
  let closures: StudioClosure[] = [];
  let moveRequests: Map<string, MoveRequest> | null = null;
  let practiceLog: (PracticeLogEntry & { student_id: string })[] = [];
  let creditPackages: CreditPackageWithBalance[] = [];

  invoices = (invoicesRes.data ?? []) as typeof invoices;
  // Rendered once below the invoice list, only while something is owed
  // without an online pay link.
  const paymentQrCode =
    policy.payment_provider === "manual" &&
    isValidPaymentQrDataUrl(policy.payment_qr_code) &&
    invoices.some((inv) => inv.status === "sent" && !inv.stripe_checkout_url)
      ? policy.payment_qr_code
      : null;

  if (family) {
    const [
      { data: slots },
      moved,
      existing,
      wideLessonsRes,
      linksRes,
      notesRes,
      musicRes,
      eventsRes,
      creditBalances,
      streaks,
      familyClosures,
      moveRequestsRes,
      practiceLogRes,
    ] = family;
    const lessonsTo = addDays(today, 28);
    const missing = missingOccurrences(
      occurrenceRows(
        (slots ?? []) as SlotRow[],
        moved,
        today,
        lessonsTo,
        policy.timezone,
        familyClosures
      ),
      existing
    );
    // Rare: an occurrence had no lesson row yet. Insert it, then read the
    // exact range (a different query from the wide read above, which this
    // render would otherwise answer from its memoized first response).
    let lessonRows = wideLessonsRes.data ?? [];
    if (missing.length > 0) {
      await insertOccurrences(supabase, missing);
      lessonRows = (await lessonsFor(today, lessonsTo)).data ?? [];
    }
    lessonRows = lessonRows.filter(
      (lesson) => lesson.lesson_date >= today && lesson.lesson_date <= lessonsTo
    );
    lessons = lessonRows as unknown as PortalLesson[];
    practiceLinks = (linksRes.data ?? []).filter(isActiveStudentPlan) as unknown as typeof practiceLinks;
    sharedNotes = (notesRes.data ?? []) as unknown as typeof sharedNotes;
    sheetMusic = (musicRes.data ?? []) as unknown as typeof sheetMusic;

    const studentIdSet = new Set(studentIds);
    portalEvents = ((eventsRes.data ?? []) as {
      id: string;
      title: string;
      description: string;
      location: string;
      starts_at: string;
      ends_at: string | null;
      event_students:
        | {
            student_id: string;
            repertoire: string;
            sort_order: number;
            students: { id: string; name: string } | { id: string; name: string }[] | null;
          }[]
        | null;
      event_rsvps:
        | {
            id: string;
            status: RsvpStatus;
            party_size: number | null;
            note: string;
            guardian_id: string;
          }[]
        | null;
    }[])
      .map((event) => {
        const performers = (event.event_students ?? [])
          .filter((es) => studentIdSet.has(es.student_id))
          .sort((a, b) => a.sort_order - b.sort_order)
          .map((es) => {
            const student = oneToOne(es.students);
            return {
              name: student?.name ?? "Student",
              repertoire: es.repertoire?.trim() ?? "",
            };
          });
        const rsvp =
          (event.event_rsvps ?? []).find((r) => r.guardian_id === guardian.id) ??
          null;
        return {
          id: event.id,
          title: event.title,
          description: event.description,
          location: event.location,
          starts_at: event.starts_at,
          ends_at: event.ends_at,
          performers,
          rsvp: rsvp
            ? {
                id: rsvp.id,
                status: rsvp.status,
                party_size: rsvp.party_size,
                note: rsvp.note,
              }
            : null,
        };
      })
      .filter((e) => e.performers.length > 0);

    closures = closuresBetween(familyClosures, today, lessonsTo);
    if (policy.reschedule_requests_enabled) {
      moveRequests = new Map();
      // Newest first, so the first one seen for a lesson is its latest.
      for (const r of (moveRequestsRes.data ?? []) as MoveRequest[]) {
        if (!moveRequests.has(r.lesson_id)) moveRequests.set(r.lesson_id, r);
      }
    }
    practiceLog = (practiceLogRes.data ?? []) as typeof practiceLog;
    // Only packages the family can still use; used-up and expired ones drop off.
    creditPackages = creditBalances.filter(
      (pkg) => pkg.balance.state === "active"
    );

    for (const { studentId, summary } of streaks) {
      if (summary && summary.currentStreak > 0) {
        streakByStudent.set(studentId, summary.currentStreak);
      }
    }
  }

  const nameById = new Map(students.map((s) => [s.id, s.name]));
  const calendarPath = `/api/portal/${token}/calendar`;

  // Today's finished lessons drop off; a cancelled one stays until its time.
  const upcomingLessons = lessons.filter((lesson) => {
    const status = oneToOne(lesson.attendance)?.status;
    return status !== "attended" && status !== "no_show" && !lessonHasEnded(lesson);
  });

  return (
    <div className="min-h-screen bg-background">
      <header className="bg-surface border-b border-border">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center gap-2">
          <BrandMark size={28} className="h-7 w-7" />
          <span className="text-lg font-bold text-primary tracking-tight">
            {policy.studio_name || "CogNote"}
          </span>
          <span className="text-muted text-sm ml-2">Family Portal</span>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-8">
        {policy.policies_updated_at && (
          <PortalPolicyBanner
            token={token}
            policiesUpdatedAt={policy.policies_updated_at}
          />
        )}
        {justJoined && (
          <Card className="border-primary/40 bg-primary/5">
            <p className="font-semibold">You&apos;re all set!</p>
            <p className="text-sm text-muted mt-1">
              This is your family portal. Bookmark this page (or add it to
              your home screen){welcome === "emailed" ? "; we’ve also emailed you the link" : ""}. Your
              lesson schedule and practice assignments will show up here once
              they&apos;re set up.
            </p>
          </Card>
        )}
        <div>
          <h1 className="text-2xl font-bold">
            Welcome, {familyDisplayName(guardian)}
          </h1>
          <p className="text-muted text-sm mt-1">
            Practice links, lesson schedule, and notes for your family. No
            login needed; keep this link private.
          </p>
        </div>

        {/* Practice links */}
        <section>
          <h2 className="text-lg font-semibold mb-3">Practice</h2>
          {practiceLinks.length === 0 ? (
            <Card className="text-center text-muted">No practice assignments yet.</Card>
          ) : students.length > 1 ? (
            <div className="space-y-5">
              {students.map((student) => {
                const studentLinks = practiceLinks.filter(
                  (link) => link.student_id === student.id
                );
                if (studentLinks.length === 0) return null;
                const streak = streakByStudent.get(student.id);
                return (
                  <div key={student.id}>
                    <h3 className="text-sm font-semibold text-muted uppercase tracking-wide mb-2">
                      {student.name}
                    </h3>
                    {streak != null && streak > 0 && (
                      <p className="text-xs text-muted mb-2">
                        Practice streak: {streak} day{streak === 1 ? "" : "s"}
                      </p>
                    )}
                    <div className="space-y-2">
                      {studentLinks.map((link) => (
                        <Card key={link.id} padding="sm">
                          <div className="flex items-center justify-between gap-3">
                            <div className="font-medium">
                              {link.plans?.name ?? "Lesson"}
                            </div>
                            <a
                              href={`/practice/${link.token}`}
                              className="inline-flex items-center justify-center font-semibold bg-primary text-white hover:bg-primary-dark px-4 py-2 text-sm rounded-lg transition-colors"
                            >
                              Practice
                            </a>
                          </div>
                        </Card>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              {(() => {
                const streak =
                  students[0] != null
                    ? streakByStudent.get(students[0].id)
                    : undefined;
                return streak != null && streak > 0 ? (
                  <p className="text-xs text-muted">
                    Practice streak: {streak} day{streak === 1 ? "" : "s"}
                  </p>
                ) : null;
              })()}
              {practiceLinks.map((link) => (
                <Card key={link.id} padding="sm">
                  <div className="flex items-center justify-between gap-3">
                    <div className="font-medium">{link.plans?.name ?? "Lesson"}</div>
                    <a
                      href={`/practice/${link.token}`}
                      className="inline-flex items-center justify-center font-semibold bg-primary text-white hover:bg-primary-dark px-4 py-2 text-sm rounded-lg transition-colors"
                    >
                      Practice
                    </a>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </section>

        {policy.practice_log_enabled && students.length > 0 && (
          <section>
            <h2 className="text-lg font-semibold mb-3">Practice Log</h2>
            <div className="space-y-3">
              {students.map((student) => (
                <PortalPracticeLog
                  key={student.id}
                  token={token}
                  studentId={student.id}
                  studentName={students.length > 1 ? student.name : undefined}
                  today={today}
                  entries={practiceLog.filter((e) => e.student_id === student.id)}
                />
              ))}
            </div>
          </section>
        )}

        {/* Sheet music assignments */}
        <section>
          <h2 className="text-lg font-semibold mb-3">Sheet Music</h2>
          {sheetMusic.length === 0 ? (
            <Card className="text-center text-muted">No sheet music assigned yet.</Card>
          ) : students.length > 1 ? (
            <div className="space-y-5">
              {students.map((student) => {
                const studentScores = sheetMusic.filter(
                  (row) => row.student_id === student.id
                );
                if (studentScores.length === 0) return null;
                return (
                  <div key={student.id}>
                    <h3 className="text-sm font-semibold text-muted uppercase tracking-wide mb-2">
                      {student.name}
                    </h3>
                    <div className="space-y-2">
                      {studentScores.map((row) => (
                        <Card key={row.id} padding="sm">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="font-medium">
                                {row.music_library_items?.title ?? "Score"}
                              </div>
                              <div className="text-xs text-muted mt-0.5">
                                {[
                                  row.music_library_items?.composer || null,
                                  row.due_date ? `Due ${row.due_date}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </div>
                              {row.assignment_note && (
                                <p className="text-xs text-muted mt-1 line-clamp-2">
                                  {row.assignment_note}
                                </p>
                              )}
                            </div>
                            <div className="flex flex-col gap-1.5 shrink-0">
                              <a
                                href={`/portal/${token}/music/${row.id}`}
                                className="inline-flex items-center justify-center font-semibold bg-primary text-white hover:bg-primary-dark px-4 py-2 text-sm rounded-lg transition-colors"
                              >
                                View
                              </a>
                              <a
                                href={`/api/portal/${token}/music/${row.id}/file?download=1`}
                                className="inline-flex items-center justify-center font-semibold bg-surface border border-border text-foreground hover:border-primary/50 px-4 py-2 text-xs rounded-lg transition-colors"
                              >
                                Download
                              </a>
                            </div>
                          </div>
                        </Card>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              {sheetMusic.map((row) => (
                <Card key={row.id} padding="sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-medium">
                        {row.music_library_items?.title ?? "Score"}
                      </div>
                      <div className="text-xs text-muted mt-0.5">
                        {[
                          row.music_library_items?.composer || null,
                          row.due_date ? `Due ${row.due_date}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                      {row.assignment_note && (
                        <p className="text-xs text-muted mt-1 line-clamp-2">
                          {row.assignment_note}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5 shrink-0">
                      <a
                        href={`/portal/${token}/music/${row.id}`}
                        className="inline-flex items-center justify-center font-semibold bg-primary text-white hover:bg-primary-dark px-4 py-2 text-sm rounded-lg transition-colors"
                      >
                        View
                      </a>
                      <a
                        href={`/api/portal/${token}/music/${row.id}/file?download=1`}
                        className="inline-flex items-center justify-center font-semibold bg-surface border border-border text-foreground hover:border-primary/50 px-4 py-2 text-xs rounded-lg transition-colors"
                      >
                        Download
                      </a>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </section>

        {/* Events */}
        {portalEvents.length > 0 && (
          <section>
            <h2 className="text-lg font-semibold mb-3">Events</h2>
            <div className="space-y-2">
              {portalEvents.map((event) => (
                <Card key={event.id} padding="sm">
                  <div className="font-medium">{event.title}</div>
                  <div className="text-sm text-muted mt-0.5">
                    {formatEventWhen(
                      event.starts_at,
                      event.ends_at,
                      policy.timezone
                    )}
                  </div>
                  {event.location?.trim() && (
                    <div className="text-xs text-muted mt-0.5">
                      {event.location.trim()}
                    </div>
                  )}
                  {event.performers.length > 0 && (
                    <ul className="mt-2 text-sm space-y-0.5">
                      {event.performers.map((p, i) => (
                        <li key={`${p.name}-${i}`}>
                          {p.repertoire
                            ? `${p.name} — ${p.repertoire}`
                            : p.name}
                        </li>
                      ))}
                    </ul>
                  )}
                  {event.description?.trim() && (
                    <p className="text-xs text-muted mt-2 whitespace-pre-wrap">
                      {event.description.trim()}
                    </p>
                  )}
                  {event.rsvp && (
                    <PortalEventRsvp
                      token={token}
                      eventId={event.id}
                      initialStatus={event.rsvp.status}
                      initialPartySize={event.rsvp.party_size}
                      initialNote={event.rsvp.note}
                    />
                  )}
                </Card>
              ))}
            </div>
          </section>
        )}

        {/* Upcoming lessons */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-semibold">Upcoming Lessons</h2>
            <a
              href={calendarPath}
              download
              className="inline-flex items-center justify-center font-semibold bg-surface border border-border text-foreground hover:border-primary/50 px-3 py-1.5 text-xs rounded-lg transition-colors"
            >
              Download Calendar Events
            </a>
          </div>
          {closures.length > 0 && (
            <Card padding="sm" className="mb-3 bg-accent/10 border-accent/40">
              {closures.map((closure) => (
                <p key={closure.id} className="text-sm">
                  <span className="font-medium">
                    Studio closed{closure.title && `: ${closure.title}`}
                  </span>{" "}
                  · {formatClosureDates(closure)}
                </p>
              ))}
            </Card>
          )}
          {upcomingLessons.length === 0 ? (
            <Card className="text-center text-muted">No lessons scheduled.</Card>
          ) : students.length > 1 ? (
            <div className="space-y-5">
              {students.map((student) => {
                const studentLessons = upcomingLessons.filter(
                  (lesson) => lesson.student_id === student.id
                );
                if (studentLessons.length === 0) return null;
                return (
                  <div key={student.id}>
                    <h3 className="text-sm font-semibold text-muted uppercase tracking-wide mb-2">
                      {student.name}
                    </h3>
                    <div className="space-y-2">
                      {studentLessons.map((lesson) => (
                        <PortalLessonCard
                          key={lesson.id}
                          lesson={lesson}
                          timezone={policy.timezone}
                          token={token}
                          windowHours={policy.cancellation_window_hours}
                          moveRequests={moveRequests}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              {upcomingLessons.map((lesson) => (
                <PortalLessonCard
                  key={lesson.id}
                  lesson={lesson}
                  timezone={policy.timezone}
                  token={token}
                  windowHours={policy.cancellation_window_hours}
                  moveRequests={moveRequests}
                />
              ))}
            </div>
          )}
          <p className="text-xs text-muted mt-2">
            The download gives you an .ics file to import into Google Calendar,
            Apple Calendar, or Outlook. Most calendar apps can also subscribe to
            the same link so lessons stay up to date automatically.
          </p>
        </section>

        {/* Lesson notes from the teacher */}
        <section>
          <h2 className="text-lg font-semibold mb-3">Notes from the Teacher</h2>
          {sharedNotes.length === 0 ? (
            <Card className="text-center text-muted">No notes shared yet.</Card>
          ) : (
            <div className="space-y-2">
              {sharedNotes.map((note) => (
                <Card key={note.id} padding="sm">
                  <div className="text-xs text-muted mb-1">
                    {note.lessons
                      ? `${nameById.get(note.lessons.student_id) ?? "Student"} · ${formatShortDate(
                          `${note.lessons.lesson_date}T12:00:00Z`,
                          "UTC"
                        )}`
                      : ""}
                  </div>
                  <p className="text-sm whitespace-pre-wrap">{note.body}</p>
                </Card>
              ))}
            </div>
          )}
        </section>

        {creditPackages.length > 0 && (
          <section>
            <h2 className="text-lg font-semibold mb-3">Prepaid Lessons</h2>
            <div className="space-y-2">
              {creditPackages.map((pkg) => (
                <Card key={pkg.id} padding="sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-medium">
                        {students.length > 1 &&
                          `${nameById.get(pkg.studentId) ?? "Student"} · `}
                        {describeCreditPackage(pkg.credits, pkg.durationMinutes)}
                      </div>
                      <div className="text-xs text-muted">
                        {pkg.expiresOn
                          ? `Use by ${formatCalendarDate(pkg.expiresOn)}`
                          : "No expiry"}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-lg font-bold tabular-nums">
                        {pkg.balance.remainingCredits}
                        <span className="text-sm font-normal text-muted">
                          {" "}
                          / {pkg.credits} left
                        </span>
                      </div>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
            <p className="text-xs text-muted mt-2">
              Each lesson of that length uses one credit. Once they run out,
              lessons are invoiced as usual.
            </p>
          </section>
        )}

        {/* Invoices */}
        <section>
          <h2 className="text-lg font-semibold mb-3">Invoices</h2>
          {invoices.length === 0 ? (
            <Card className="text-center text-muted">No invoices yet.</Card>
          ) : (
            <div className="space-y-2">
              {invoices.map((inv) => (
                <Card key={inv.id} padding="sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-medium">
                        {inv.period_start} → {inv.period_end}
                      </div>
                      <div className="text-xs text-muted capitalize">
                        {inv.status} · {formatMoney(inv.subtotal_cents, inv.currency)}
                      </div>
                      {(() => {
                        if (inv.status !== "sent") return null;
                        const { paidCents, balanceCents } = summarizePayments(
                          inv.subtotal_cents,
                          (inv.payments ?? []).map((p) => ({
                            amountCents: p.amount_cents,
                          }))
                        );
                        if (paidCents <= 0 || balanceCents <= 0) return null;
                        return (
                          <div className="text-xs font-semibold">
                            {formatMoney(paidCents, inv.currency)} paid ·{" "}
                            {formatMoney(balanceCents, inv.currency)} due
                          </div>
                        );
                      })()}
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      {inv.status === "sent" && inv.stripe_checkout_url && (
                        <a
                          href={inv.stripe_checkout_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center justify-center font-semibold bg-primary text-white hover:bg-primary-dark px-4 py-2 text-sm rounded-lg transition-colors"
                        >
                          Pay online
                        </a>
                      )}
                      {inv.status === "sent" &&
                        !inv.stripe_checkout_url &&
                        policy.payment_instructions.trim() && (
                          <p className="text-xs text-muted whitespace-pre-wrap text-right max-w-xs">
                            {policy.payment_instructions}
                          </p>
                        )}
                      {inv.status === "paid" && (
                        <span className="text-xs font-semibold text-primary">
                          Paid
                        </span>
                      )}
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
          {paymentQrCode && (
            <Card padding="sm" className="mt-2 flex items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={paymentQrCode}
                alt="Payment QR code"
                className="h-36 w-36 shrink-0 rounded-lg border border-border bg-white object-contain p-1"
              />
              <div className="text-sm">
                <div className="font-medium">Scan to pay</div>
                <p className="text-xs text-muted">
                  Use your banking or payment app to scan this code.
                </p>
              </div>
            </Card>
          )}
        </section>

        {/* Studio policies (read-only summary) */}
        <StudioPoliciesSection
          policy={policy}
          documents={sharedDocuments}
          portalToken={token}
        />

        {/* Studio info */}
        {(policy.studio_info || policy.studio_website || policy.studio_contact) && (
          <section>
            <h2 className="text-lg font-semibold mb-3">
              About {policy.studio_name || "the Studio"}
            </h2>
            <Card padding="sm">
              {policy.studio_info && (
                <p className="text-sm whitespace-pre-wrap mb-3">
                  {policy.studio_info}
                </p>
              )}
              <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 text-sm">
                {policy.studio_website && (
                  <a
                    href={policy.studio_website}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary font-medium hover:underline"
                  >
                    Visit our website
                  </a>
                )}
                {policy.studio_contact && (
                  <span className="text-muted">{policy.studio_contact}</span>
                )}
              </div>
            </Card>
          </section>
        )}
      </main>
    </div>
  );
}
