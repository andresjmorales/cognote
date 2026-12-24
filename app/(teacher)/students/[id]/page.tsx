import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { fetchAllRows } from "@/lib/server/fetch-all";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { Card } from "@/components/ui/card";
import { CopyLinkClient } from "@/components/teacher/CopyLinkClient";
import { AssignPlanToStudentButton } from "@/components/teacher/AssignPlanToStudentButton";
import { LaunchPlanToStudentButton } from "@/components/teacher/LaunchPlanToStudentButton";
import { AssignSheetMusicToStudentButton } from "@/components/music/AssignSheetMusicToStudentButton";
import { UnassignSheetMusicButton } from "@/components/music/UnassignSheetMusicButton";
import { RemoveStudentButton } from "@/components/teacher/RemoveStudentButton";
import { ArchiveStudentButton } from "@/components/teacher/ArchiveStudentButton";
import { UnassignLessonButton } from "@/components/teacher/UnassignLessonButton";
import { StudentNotesEditor } from "@/components/teacher/StudentNotesEditor";
import { StudentAiSummaryCard } from "@/components/teacher/StudentAiSummaryCard";
import { StudentLessonNotes } from "@/components/teacher/StudentLessonNotes";
import { RecentSessionsList } from "@/components/teacher/RecentSessionsList";
import { formatMoney } from "@/lib/billing";
import { studentRateHistory } from "@/lib/rate-history";
import { loadRateChanges } from "@/lib/server/rate-changes";
import { StudentInfoCard } from "@/components/teacher/StudentInfoCard";
import { EditableStudentName } from "@/components/teacher/EditableStudentName";
import { SkillsPanel } from "@/components/teacher/skills/SkillsPanel";
import { getOrSeedDimensions } from "@/lib/server/skills";
import { getPolicy } from "@/lib/server/scheduling";
import { loadStudentStreakSummary } from "@/lib/server/streaks";
import { StudentStreakCard } from "@/components/teacher/StudentStreakCard";
import { CreditPackagesCard } from "@/components/teacher/billing/CreditPackagesCard";
import { loadCreditBalances } from "@/lib/server/credits";
import { familyDisplayName } from "@/lib/guardians";
import { isActiveStudentPlan } from "@/lib/student-plans";
import { formatLabel, isActiveSheetMusicAssignment } from "@/lib/sheet-music";
import { addDays, oneToOne, toLocalDateString } from "@/lib/schedule";
import { StudentPracticeLogCard } from "@/components/teacher/StudentPracticeLogCard";
import type { MusicFormat } from "@/lib/supabase/types";

interface StudentPlanSessionRow {
  id: string;
  mode: string | null;
  started_at: string;
  completed_at: string | null;
  total_correct: number;
  total_incorrect: number;
  total_questions: number;
}

interface StudentPlanRow {
  id: string;
  token: string;
  assigned_at: string;
  due_date: string | null;
  unassigned_at: string | null;
  plans: {
    id: string;
    name: string;
    clef: string | null;
    key_signature: string | null;
    notes: string[] | null;
    plan_type: string | null;
  } | null;
  practice_sessions: StudentPlanSessionRow[] | null;
}

interface AttendedLessonRow {
  id: string;
  lesson_date: string;
  attendance: { status: string }[] | { status: string } | null;
}

interface NoteAttemptRow {
  note_displayed: string;
  is_correct: boolean;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const supabase = await createClient();
  const { data: student } = await supabase
    .from("students")
    .select("name")
    .eq("id", id)
    .single();
  return { title: student?.name ?? "Student" };
}

export default async function StudentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const user = await getSessionUser(supabase);

  if (!user) return null;

  // One round: the queries that need the studio policy start as soon as it
  // arrives instead of after everything else.
  const policyPending = getPolicy(supabase, user.id);
  const [
    { data: student },
    { data: studentPlansData },
    { data: allPlans },
    { data: musicAssignments },
    { data: libraryItems },
    dimensions,
    { data: assessments },
    { data: attendedLessonsData },
    { data: lessonNoteRows },
    policy,
    attempts,
    streakSummary,
    creditPackages,
    { data: activeSlot },
    { data: practiceLog },
    rateChanges,
  ] = await Promise.all([
    supabase
      .from("students")
      .select("*, guardians ( id, name, family_name, email )")
      .eq("id", id)
      .eq("teacher_id", user.id)
      .single(),
    supabase
      .from("student_plans")
      .select(
        `
          id, token, assigned_at, due_date, unassigned_at,
          plans ( id, name, clef, key_signature, notes, plan_type ),
          practice_sessions (
            id, mode, started_at, completed_at,
            total_correct, total_incorrect, total_questions
          )
        `
      )
      .eq("student_id", id)
      .order("assigned_at", { ascending: false }),
    supabase
      .from("plans")
      .select("id, name")
      .eq("teacher_id", user.id)
      .order("name"),
    supabase
      .from("sheet_music_assignments")
      .select(
        `
        id, assignment_note, due_date, assigned_at, unassigned_at,
        music_library_items ( id, title, composer, format, license_code )
      `
      )
      .eq("student_id", id)
      .order("assigned_at", { ascending: false }),
    supabase
      .from("music_library_items")
      .select("id, title, composer")
      .eq("teacher_id", user.id)
      .order("title"),
    getOrSeedDimensions(supabase, user.id),
    supabase
      .from("skill_assessments")
      .select("id, dimension_id, rating, assessed_on, created_at")
      .eq("student_id", id)
      .order("assessed_on")
      .order("created_at"),
    supabase
      .from("lessons")
      // attendance!lesson_id disambiguates from the lessons.makeup_for FK
      .select("id, lesson_date, attendance!lesson_id ( status )")
      .eq("student_id", id)
      .order("lesson_date", { ascending: false }),
    supabase
      .from("lesson_notes")
      .select(
        "id, body, private_body, shared_with_parent, emailed_at, updated_at, lessons!inner ( lesson_date, student_id )"
      )
      .eq("lessons.student_id", id)
      .order("updated_at", { ascending: false }),
    policyPending,
    // Every attempt in this student's practice sessions, filtered through the
    // join rather than by a list of session ids from the query above.
    fetchAllRows<NoteAttemptRow & { id: string }>(() =>
      supabase
        .from("note_attempts")
        .select(
          "id, note_displayed, is_correct, practice_sessions!inner ( student_plans!inner () )"
        )
        .eq("practice_sessions.student_plans.student_id", id)
    ),
    loadStudentStreakSummary(supabase, id, policyPending),
    loadCreditBalances(supabase, user.id, policyPending, [id]),
    supabase
      .from("lesson_slots")
      .select("duration_minutes, rate_cents")
      .eq("student_id", id)
      .eq("active", true)
      .order("start_date", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("practice_logs")
      .select("id, practiced_on, minutes, note")
      .eq("student_id", id)
      .gte("practiced_on", addDays(new Date().toISOString().slice(0, 10), -28))
      .order("practiced_on", { ascending: false })
      .order("created_at", { ascending: false }),
    loadRateChanges(supabase, user.id),
  ]);

  if (!student) notFound();

  // What "default" means for this student: the flat rate for their lesson
  // length when the studio has one, else the hourly rate.
  const lengthRate = activeSlot
    ? policy.duration_rate_cents[activeSlot.duration_minutes]
    : undefined;
  const perHour = policy.rate_basis === "per_hour" ? "/hr" : "";
  const defaultRateText =
    lengthRate !== undefined
      ? `${formatMoney(lengthRate, policy.currency)} for ${activeSlot?.duration_minutes} min`
      : policy.default_rate_cents != null
        ? `${formatMoney(policy.default_rate_cents, policy.currency)}${perHour}`
        : "not set";

  const studentPlans = (studentPlansData ?? []) as unknown as StudentPlanRow[];
  const attendedLessons = (attendedLessonsData ?? []) as unknown as AttendedLessonRow[];

  const activePlans = studentPlans.filter(isActiveStudentPlan);
  const pastPlans = studentPlans.filter((sp) => !isActiveStudentPlan(sp));
  const activePlanIds = new Set(
    activePlans
      .map((sp) => sp.plans?.id)
      .filter((planId): planId is string => typeof planId === "string")
  );

  const activeMusic = (musicAssignments ?? []).filter(isActiveSheetMusicAssignment);
  const activeMusicIds = new Set(
    activeMusic
      .map((a) => oneToOne(a.music_library_items)?.id)
      .filter((itemId): itemId is string => typeof itemId === "string")
  );

  const lessonNotes = (lessonNoteRows ?? [])
    .map((row) => {
      const lesson = oneToOne(
        row.lessons as
          | { lesson_date: string; student_id: string }
          | { lesson_date: string; student_id: string }[]
          | null
      );
      if (!lesson) return null;
      const body = row.body ?? "";
      const privateBody = row.private_body ?? "";
      if (!body.trim() && !privateBody.trim()) return null;
      return {
        id: row.id,
        body,
        privateBody,
        sharedWithParent: row.shared_with_parent,
        emailedAt: row.emailed_at,
        lessonDate: lesson.lesson_date,
        updatedAt: row.updated_at,
      };
    })
    .filter((n): n is NonNullable<typeof n> => n !== null);

  // Attendance summary — only lessons that have been marked count.
  const attendanceCounts: Record<string, number> = {};
  attendedLessons.forEach((l) => {
    const status = oneToOne(l.attendance)?.status;
    if (status) attendanceCounts[status] = (attendanceCounts[status] ?? 0) + 1;
  });
  const markedLessons = Object.values(attendanceCounts).reduce((a, b) => a + b, 0);
  const attendanceRate =
    markedLessons > 0
      ? Math.round(((attendanceCounts.attended ?? 0) / markedLessons) * 100)
      : null;

  const allSessions = studentPlans.flatMap((sp) =>
    (sp.practice_sessions ?? []).map((session) => ({
      ...session,
      plan: sp.plans,
    }))
  );
  const totalSessions = allSessions.length;
  const completedSessions = allSessions.filter((s) => s.completed_at).length;
  const totalCorrect = allSessions.reduce(
    (sum, s) => sum + (s.total_correct ?? 0),
    0
  );
  const totalQuestions = allSessions.reduce(
    (sum, s) => sum + (s.total_questions ?? 0),
    0
  );
  const overallAccuracy =
    totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * 100) : null;

  const noteStats: Record<string, { correct: number; total: number }> = {};
  attempts.forEach((a) => {
    if (!noteStats[a.note_displayed]) {
      noteStats[a.note_displayed] = { correct: 0, total: 0 };
    }
    noteStats[a.note_displayed].total++;
    if (a.is_correct) noteStats[a.note_displayed].correct++;
  });

  const allItems = Object.entries(noteStats)
    .map(([note, stats]) => ({
      note,
      accuracy: Math.round((stats.correct / stats.total) * 100),
      total: stats.total,
    }))
    .sort((a, b) => a.accuracy - b.accuracy);

  const isMusicalNote = (s: string) => /^[A-G][b#]?\d$/.test(s);
  const noteItems = allItems.filter((i) => isMusicalNote(i.note));
  const conceptItems = allItems.filter((i) => !isMusicalNote(i.note));

  return (
    <div>
      <div className="flex items-center gap-3 mb-6">
        <Link href="/students" className="text-muted hover:text-foreground">
          ← Students
        </Link>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
        <div>
          <EditableStudentName studentId={id} initialName={student.name} />
          {(student.guardians as { id: string; name: string } | null)?.name ? (
            <p className="text-muted text-sm">
              Family:{" "}
              <Link
                href={`/families/${(student.guardians as { id: string }).id}`}
                className="hover:text-primary transition-colors"
              >
                {familyDisplayName(
                  student.guardians as { name: string; family_name: string | null }
                )}
              </Link>
            </p>
          ) : student.parent_contact ? (
            <p className="text-muted text-sm">{student.parent_contact}</p>
          ) : (
            <p className="text-muted text-sm">
              <Link href="/families" className="hover:text-primary transition-colors">
                No family linked. Set one up
              </Link>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <LaunchPlanToStudentButton
            studentId={id}
            studentName={student.name}
            plans={allPlans ?? []}
          />
          <AssignPlanToStudentButton
            studentId={id}
            studentName={student.name}
            plans={(allPlans ?? []).map((plan) => ({
              ...plan,
              assigned: activePlanIds.has(plan.id),
            }))}
          />
          <AssignSheetMusicToStudentButton
            studentId={id}
            studentName={student.name}
            items={(libraryItems ?? []).map((item) => ({
              ...item,
              composer: item.composer ?? undefined,
              assigned: activeMusicIds.has(item.id),
            }))}
          />
          <ArchiveStudentButton
            studentId={id}
            studentName={student.name}
            archived={Boolean(student.archived_at)}
          />
          <RemoveStudentButton studentId={id} studentName={student.name} />
        </div>
      </div>

      {/* Level + birthday */}
      <StudentInfoCard
        studentId={id}
        initialLevel={student.level ?? null}
        initialBirthdate={student.birthdate ?? null}
        initialPracticeStartDate={student.practice_start_date ?? null}
        createdAt={student.created_at}
        initialDefaultRateCents={student.default_rate_cents ?? null}
        initialTravelFeeCents={student.travel_fee_cents ?? null}
        currency={policy.currency}
        defaultRateText={defaultRateText}
        defaultTravelFeeText={
          policy.travel_fee_cents != null
            ? formatMoney(policy.travel_fee_cents, policy.currency)
            : "none"
        }
        slotRateText={
          activeSlot?.rate_cents != null
            ? `${formatMoney(activeSlot.rate_cents, policy.currency)}${perHour}`
            : null
        }
        rateHistory={studentRateHistory(
          rateChanges,
          {
            id,
            createdAt: student.created_at,
            rateCents: student.default_rate_cents ?? null,
            travelFeeCents: student.travel_fee_cents ?? null,
          },
          { currency: policy.currency, rateBasis: policy.rate_basis }
        )}
      />

      <CreditPackagesCard
        studentId={id}
        hasFamily={Boolean(student.guardian_id)}
        currency={policy.currency}
        packages={creditPackages.map((pkg) => ({
          id: pkg.id,
          invoiceId: pkg.invoiceId,
          credits: pkg.credits,
          durationMinutes: pkg.durationMinutes,
          priceCents: pkg.priceCents,
          startsOn: pkg.startsOn,
          expiresOn: pkg.expiresOn,
          usedCredits: pkg.balance.usedCredits,
          pendingCredits: pkg.balance.pendingCredits,
          remainingCredits: pkg.balance.remainingCredits,
          state: pkg.balance.state,
          redemptions: pkg.redemptions,
        }))}
        defaultDurationMinutes={activeSlot?.duration_minutes ?? 30}
        rate={{
          slotRateCents: activeSlot?.rate_cents ?? null,
          studentDefaultRateCents: student.default_rate_cents ?? null,
          studioDefaultRateCents: policy.default_rate_cents,
        }}
        durationRates={policy.duration_rate_cents}
        rateBasis={policy.rate_basis}
      />

      {/* Private meta-notes about the student */}
      <StudentNotesEditor
        key={(student.teacher_notes ?? "").length}
        studentId={id}
        initialNotes={student.teacher_notes ?? ""}
      />

      <StudentAiSummaryCard
        studentId={id}
        aiConfigured={
          policy.ai_provider !== "none" && Boolean(policy.ai_api_key)
        }
        currentNotesHtml={student.teacher_notes ?? ""}
      />

      <StudentLessonNotes notes={lessonNotes} timezone={policy.timezone} />

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
        <Card padding="sm">
          <div className="text-xs text-muted">Sessions</div>
          <div className="text-2xl font-bold">{totalSessions}</div>
        </Card>
        <Card padding="sm">
          <div className="text-xs text-muted">Completed</div>
          <div className="text-2xl font-bold">{completedSessions}</div>
        </Card>
        <Card padding="sm">
          <div className="text-xs text-muted">Accuracy</div>
          <div className="text-2xl font-bold">
            {overallAccuracy !== null ? `${overallAccuracy}%` : "—"}
          </div>
        </Card>
        <Card padding="sm">
          <div className="text-xs text-muted">Questions</div>
          <div className="text-2xl font-bold">{totalQuestions}</div>
        </Card>
      </div>

      <StudentStreakCard summary={streakSummary} />

      {policy.practice_log_enabled && (
        <StudentPracticeLogCard
          entries={practiceLog ?? []}
          today={toLocalDateString(new Date(), policy.timezone)}
        />
      )}

      {/* Progress: skills + attendance */}
      <h2 className="text-lg font-semibold mb-3">Progress</h2>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
        <SkillsPanel
          studentId={id}
          dimensions={dimensions}
          assessments={assessments ?? []}
        />
        <Card padding="sm">
          <h3 className="font-semibold mb-3">Attendance</h3>
          {markedLessons === 0 ? (
            <p className="text-sm text-muted text-center py-6">
              No attendance marked yet. Mark lessons on the{" "}
              <Link href="/schedule" className="text-primary hover:underline">
                Schedule
              </Link>{" "}
              page.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div className="rounded-lg bg-surface-dim/60 p-3">
                  <div className="text-xs text-muted">Attended</div>
                  <div className="text-xl font-bold text-success-strong">
                    {attendanceCounts.attended ?? 0}
                    <span className="text-sm font-normal text-muted">
                      {" "}
                      / {markedLessons}
                    </span>
                  </div>
                </div>
                <div className="rounded-lg bg-surface-dim/60 p-3">
                  <div className="text-xs text-muted">Attendance Rate</div>
                  <div className="text-xl font-bold">
                    {attendanceRate !== null ? `${attendanceRate}%` : "—"}
                  </div>
                </div>
              </div>
              <div className="space-y-1 text-sm">
                {[
                  ["student_cancel", "Student cancellations"],
                  ["teacher_cancel", "Teacher cancellations"],
                  ["no_show", "No-shows"],
                ].map(([key, label]) => (
                  <div key={key} className="flex justify-between">
                    <span className="text-muted">{label}</span>
                    <span className="font-medium">{attendanceCounts[key] ?? 0}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      </div>

      <div className="mb-8">
        <h2 className="text-lg font-semibold mb-3">Assigned Sheet Music</h2>
        {activeMusic.length === 0 ? (
          <Card className="text-center text-muted">
            <p>No sheet music assigned yet.</p>
            <p className="text-sm mt-1">
              Use &quot;Assign Sheet Music&quot; above, or assign from the Music library.
            </p>
          </Card>
        ) : (
          <div className="space-y-2">
            {activeMusic.map((assignment) => {
              const item = oneToOne(assignment.music_library_items);
              if (!item) return null;
              return (
                <Card key={assignment.id} padding="sm">
                  <div className="flex justify-between items-start gap-3">
                    <div className="min-w-0">
                      <Link
                        href={`/music/${item.id}`}
                        className="font-medium hover:text-primary transition-colors"
                      >
                        {item.title}
                      </Link>
                      <div className="text-xs text-muted mt-0.5">
                        {[
                          item.composer || null,
                          formatLabel(item.format as MusicFormat),
                          assignment.due_date ? `Due ${assignment.due_date}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                      {assignment.assignment_note && (
                        <p className="text-xs text-muted mt-1 line-clamp-2">
                          {assignment.assignment_note}
                        </p>
                      )}
                    </div>
                    <UnassignSheetMusicButton assignmentId={assignment.id} />
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Assigned Plans */}
        <div>
          <h2 className="text-lg font-semibold mb-3">Assigned Lessons</h2>
          {!activePlans.length ? (
            <Card className="text-center text-muted">
              <p>No lessons assigned yet.</p>
              <p className="text-sm mt-1">Use the &quot;Assign Lesson&quot; button above.</p>
            </Card>
          ) : (
            <div className="space-y-2">
              {activePlans.map((sp) => {
                const sessions = sp.practice_sessions?.length ?? 0;
                const practiceUrl = `/practice/${sp.token}`;
                const isSymbolPlan = sp.plans?.plan_type === "symbol_concepts";
                return (
                  <Card key={sp.id} padding="sm">
                    <div className="flex justify-between items-start gap-2">
                      <div>
                        {sp.plans?.id ? (
                          <Link href={`/lessons/${sp.plans.id}`} className="font-medium hover:text-primary transition-colors">
                            {sp.plans.name}
                          </Link>
                        ) : (
                          <span className="font-medium">{sp.plans?.name ?? "Unknown Lesson"}</span>
                        )}
                        <div className="text-xs text-muted">
                          {isSymbolPlan ? "Symbols & Concepts" : (
                            <>{sp.plans?.clef} clef{sp.plans?.plan_type !== "note_identification" && sp.plans?.key_signature ? ` · ${sp.plans.key_signature}` : ""} · {(sp.plans?.notes as string[])?.length ?? 0} notes</>
                          )}
                        </div>
                        <div className="text-xs text-muted mt-1">
                          {sessions} session{sessions !== 1 && "s"}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={practiceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center justify-center font-semibold transition-all duration-150 focus:outline-none focus:ring-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer select-none bg-surface text-foreground border border-border hover:bg-surface-dim focus:ring-primary/20 px-3 py-1.5 text-sm rounded-lg"
                        >
                          Launch
                        </a>
                        <CopyLinkClient url={practiceUrl} />
                        <UnassignLessonButton
                          studentPlanId={sp.id}
                          lessonName={sp.plans?.name ?? "Lesson"}
                          sessionCount={sessions}
                        />
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}

          {pastPlans.length > 0 && (
            <>
              <h2 className="text-lg font-semibold mb-3 mt-6">Past Lessons</h2>
              <div className="space-y-2">
                {pastPlans.map((sp) => {
                  const sessions = sp.practice_sessions?.length ?? 0;
                  const isSymbolPlan = sp.plans?.plan_type === "symbol_concepts";
                  return (
                    <Card key={sp.id} padding="sm" className="opacity-80">
                      <div>
                        {sp.plans?.id ? (
                          <Link href={`/lessons/${sp.plans.id}`} className="font-medium hover:text-primary transition-colors">
                            {sp.plans.name}
                          </Link>
                        ) : (
                          <span className="font-medium">{sp.plans?.name ?? "Unknown Lesson"}</span>
                        )}
                        <div className="text-xs text-muted">
                          {isSymbolPlan ? "Symbols & Concepts" : (
                            <>{sp.plans?.clef} clef · {(sp.plans?.notes as string[])?.length ?? 0} notes</>
                          )}
                        </div>
                        <div className="text-xs text-muted mt-1">
                          {sessions} session{sessions !== 1 && "s"}
                          {sp.unassigned_at &&
                            ` · unassigned ${new Date(sp.unassigned_at).toLocaleDateString()}`}
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Accuracy Breakdown */}
        <div>
          <h2 className="text-lg font-semibold mb-3">Accuracy</h2>
          {allItems.length === 0 ? (
            <Card className="text-center text-muted">
              <p>No practice data yet.</p>
            </Card>
          ) : (
            <Card padding="sm">
              <div className="space-y-2">
                {noteItems.length > 0 && (
                  <>
                    <p className="text-xs font-semibold text-muted uppercase tracking-wide">Notes</p>
                    {noteItems.map(({ note, accuracy, total }) => (
                      <div key={note} className="flex items-center gap-2">
                        <span className="w-20 shrink-0 font-semibold text-xs truncate" title={note}>
                          {note}
                        </span>
                        <div className="flex-1 h-5 bg-surface-dim rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              accuracy >= 80
                                ? "bg-success"
                                : accuracy >= 50
                                  ? "bg-warning"
                                  : "bg-error"
                            }`}
                            style={{ width: `${accuracy}%` }}
                          />
                        </div>
                        <span className="text-xs text-muted w-16 text-right shrink-0">
                          {accuracy}% ({total})
                        </span>
                      </div>
                    ))}
                  </>
                )}
                {noteItems.length > 0 && conceptItems.length > 0 && (
                  <hr className="border-border my-2" />
                )}
                {conceptItems.length > 0 && (
                  <>
                    <p className="text-xs font-semibold text-muted uppercase tracking-wide">Concepts</p>
                    {conceptItems.map(({ note, accuracy, total }) => (
                      <div key={note} className="flex items-center gap-2">
                        <span className="w-20 shrink-0 font-semibold text-xs truncate" title={note}>
                          {note}
                        </span>
                        <div className="flex-1 h-5 bg-surface-dim rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              accuracy >= 80
                                ? "bg-success"
                                : accuracy >= 50
                                  ? "bg-warning"
                                  : "bg-error"
                            }`}
                            style={{ width: `${accuracy}%` }}
                          />
                        </div>
                        <span className="text-xs text-muted w-16 text-right shrink-0">
                          {accuracy}% ({total})
                        </span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </Card>
          )}

          {/* Recent Sessions */}
          <RecentSessionsList sessions={allSessions} />
        </div>
      </div>
    </div>
  );
}
