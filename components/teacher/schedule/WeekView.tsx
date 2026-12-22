"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  addDays,
  formatLessonTime,
  formatLessonDate,
  formatWallClockTime,
  startOfWeek,
  toLocalDateString,
  zonedTimeToUtc,
  ATTENDANCE_LABELS,
  type StudentCancelNoticeChoice,
} from "@/lib/schedule";
import type { AttendanceStatus } from "@/lib/supabase/types";
import type { buildGridMoveTarget } from "@/lib/schedule-grid";
import { localTimeInput } from "@/lib/reschedule";
import { summarizeWeekLessons } from "@/lib/schedule-grid";
import {
  DAY_LABELS,
  STATUS_STYLES,
  WeekGridView,
} from "./WeekGridView";
import { useWeekTransition } from "./useWeekTransition";
import { sendWithOverlapCheck, useOverlapPrompt } from "./overlap-confirm";
import { hasOverlaps, type OverlapConflicts } from "@/lib/schedule-overlap";

export interface WeekLesson {
  id: string;
  studentId: string;
  studentName: string;
  isAdHoc: boolean;
  isMakeup: boolean;
  isHomeVisit: boolean;
  rescheduledFromDate: string | null;
  lessonDate: string;
  startsAt: string;
  durationMinutes: number;
  attendance: { status: AttendanceStatus; noticeAt: string | null } | null;
  note: {
    body: string;
    privateBody: string;
    sharedWithParent: boolean;
    emailedAt: string | null;
  } | null;
}

export interface WeekEvent {
  id: string;
  title: string;
  location: string;
  startsAt: string;
  endsAt: string | null;
  /** YYYY-MM-DD in studio timezone */
  localDate: string;
}

type GridMoveTarget = ReturnType<typeof buildGridMoveTarget>;

interface MoveResponse {
  lesson_date?: string;
  starts_at?: string;
  duration_minutes?: number;
  rescheduled_from_date?: string | null;
  error?: string;
  conflicts?: OverlapConflicts;
}

const inputClass =
  "w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm";

/**
 * Whether a local date/time resolves to more than one UTC instant.
 *
 * A fall-back fold repeats a wall time, so the API's local date/time cannot
 * identify which occurrence should be restored by Undo. Probe nearby instants
 * (the fold is at most a few hours wide) and compare the formatted local
 * date/time; any second match means the exact instant is ambiguous.
 */
function isAmbiguousLocalTime(
  date: string,
  time: string,
  timeZone: string
): boolean {
  const baseMs = zonedTimeToUtc(date, time, timeZone).getTime();
  for (let offsetMinutes = -180; offsetMinutes <= 180; offsetMinutes += 1) {
    if (offsetMinutes === 0) continue;
    const candidate = new Date(baseMs + offsetMinutes * 60_000);
    if (
      toLocalDateString(candidate, timeZone) === date &&
      localTimeInput(candidate.toISOString(), timeZone) === time
    ) {
      return true;
    }
  }
  return false;
}

export function WeekView({
  weekStart,
  today,
  timezone,
  lessons,
  events = [],
  students,
  durationOptions,
  cancellationWindowHours,
}: {
  weekStart: string;
  today: string;
  timezone: string;
  lessons: WeekLesson[];
  events?: WeekEvent[];
  students: { id: string; name: string }[];
  durationOptions: number[];
  cancellationWindowHours: number;
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const askToOverlap = useOverlapPrompt(timezone);
  const [openLesson, setOpenLesson] = useState<WeekLesson | null>(null);
  const [showAdHoc, setShowAdHoc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"calendar" | "agenda">("agenda");
  // Optimistic attendance overrides so cards update before the server
  // round-trip finishes (undefined = no override; null = cleared)
  const [statusOverrides, setStatusOverrides] = useState<
    Record<string, AttendanceStatus | null>
  >({});
  const [moveOverrides, setMoveOverrides] = useState<
    Record<string, Partial<WeekLesson>>
  >({});
  const [movingId, setMovingId] = useState<string | null>(null);
  const moveLockRef = useRef(false);
  const latestMoveRef = useRef<{
    lessonId: string;
    token: number;
    previous: GridMoveTarget;
    current: WeekLesson | null;
  } | null>(null);
  const moveTokenRef = useRef(0);
  const modalOriginRef = useRef<HTMLElement | null>(null);
  const modalReturnLessonRef = useRef<string | null>(null);
  const weekNav = useWeekTransition(weekStart);
  const prevWeek = addDays(weekNav.shownWeek, -7);
  const nextWeek = addDays(weekNav.shownWeek, 7);
  const todayWeek = startOfWeek(today);

  function openLessonModal(lesson: WeekLesson): void {
    modalOriginRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setOpenLesson(lesson);
  }

  /**
   * Close the modal and hand focus back to the card (or other control) that
   * opened it. A manual move keeps the modal pinned, so the lock wins first.
   */
  function closeLessonModal(): void {
    if (moveLockRef.current) return;
    if (openLesson) modalReturnLessonRef.current = openLesson.id;
    setOpenLesson(null);
  }

  useLayoutEffect(() => {
    if (openLesson) return;
    const lessonId = modalReturnLessonRef.current;
    if (!lessonId) return;
    modalReturnLessonRef.current = null;
    const card = document.querySelector<HTMLButtonElement>(
      `[data-grid-card-kind="lesson"][data-lesson-id="${CSS.escape(lessonId)}"]`
    );
    const target = card ?? modalOriginRef.current;
    if (target?.isConnected) target.focus();
  }, [openLesson]);

  const effectiveLessons = useMemo(
    () => lessons.map((lesson) => ({ ...lesson, ...moveOverrides[lesson.id] })),
    [lessons, moveOverrides]
  );

  useEffect(() => {
    setMoveOverrides((overrides) => {
      let next: Record<string, Partial<WeekLesson>> | null = null;
      for (const [lessonId, override] of Object.entries(overrides)) {
        const serverLesson = lessons.find((lesson) => lesson.id === lessonId);
        if (!serverLesson) {
          // The server no longer has this lesson (deleted or moved out of
          // scope); an old override would otherwise resurrect a ghost card.
          next ??= { ...overrides };
          delete next[lessonId];
          continue;
        }
        if (
          override.lessonDate !== serverLesson.lessonDate ||
          override.startsAt !== serverLesson.startsAt ||
          override.durationMinutes !== serverLesson.durationMinutes ||
          override.rescheduledFromDate !== serverLesson.rescheduledFromDate
        ) {
          continue;
        }
        next ??= { ...overrides };
        delete next[lessonId];
      }
      return next ?? overrides;
    });
  }, [lessons]);

  const mutationBusy = busy || movingId !== null;

  const notify = showToast;

  function beginLessonMove(lessonId: string): boolean {
    if (moveLockRef.current) return false;
    moveLockRef.current = true;
    setMovingId(lessonId);
    return true;
  }

  function endLessonMove(): void {
    moveLockRef.current = false;
    setMovingId(null);
  }

  /**
   * Move a lesson. Every move path (drag, tap, keyboard, the lesson dialog)
   * comes through here: the server refuses an overlap first, the teacher is
   * asked "schedule anyway?", and a yes resends allowing it.
   */
  async function moveLesson(
    lesson: WeekLesson,
    target: GridMoveTarget,
    options?: { undoable?: boolean; allowOverlap?: boolean }
  ): Promise<boolean> {
    const result = await sendLessonMove(lesson, target, options);
    if (typeof result === "boolean") return result;
    if (!(await askToOverlap(result.overlap))) return false;
    return (
      (await sendLessonMove(lesson, target, {
        ...options,
        allowOverlap: true,
      })) === true
    );
  }

  async function sendLessonMove(
    lesson: WeekLesson,
    target: GridMoveTarget,
    options?: { undoable?: boolean; allowOverlap?: boolean }
  ): Promise<boolean | { overlap: OverlapConflicts }> {
    if (!beginLessonMove(lesson.id)) return false;
    const current =
      options?.undoable === false
        ? lesson
        : (effectiveLessons.find((item) => item.id === lesson.id) ?? lesson);
    const token = options?.undoable === false ? null : ++moveTokenRef.current;
    if (token !== null) {
      const previousTarget = {
        date: current.lessonDate,
        time: localTimeInput(current.startsAt, timezone),
        durationMinutes: current.durationMinutes,
        startsAt: current.startsAt,
      };
      // A repeated fall-back wall time cannot be restored from local date and
      // time alone, so do not offer an Undo that would pick the other fold.
      latestMoveRef.current = isAmbiguousLocalTime(
        previousTarget.date,
        previousTarget.time,
        timezone
      )
        ? null
        : {
            lessonId: lesson.id,
            token,
            previous: previousTarget,
            current: null,
          };
    }
    const previous = {
      lessonDate: current.lessonDate,
      startsAt: current.startsAt,
      durationMinutes: current.durationMinutes,
      rescheduledFromDate: current.rescheduledFromDate,
    };
    const optimistic: Partial<WeekLesson> = {
      lessonDate: target.date,
      startsAt: target.startsAt,
      durationMinutes: target.durationMinutes,
      // Match the server's planLessonMove semantics: only slot lessons carry
      // an origin, only a date change sets it, the FIRST origin is preserved,
      // and moving back to that origin clears it.
      rescheduledFromDate:
        !current.isAdHoc && target.date !== current.lessonDate
          ? current.rescheduledFromDate &&
            target.date === current.rescheduledFromDate
            ? null
            : (current.rescheduledFromDate ?? current.lessonDate)
          : current.rescheduledFromDate,
    };

    setMoveOverrides((prev) => ({ ...prev, [lesson.id]: optimistic }));
    try {
      const res = await fetch(`/api/schedule/lessons/${lesson.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: target.date,
          time: target.time,
          durationMinutes: target.durationMinutes,
          conflictPolicy: options?.allowOverlap ? "warn" : "block",
        }),
      });
      const data = ((await res.json().catch(() => ({}))) ?? {}) as MoveResponse;
      if (!res.ok) {
        setMoveOverrides((prev) => ({ ...prev, [lesson.id]: previous }));
        if (
          res.status === 409 &&
          !options?.allowOverlap &&
          hasOverlaps(data.conflicts)
        ) {
          if (token !== null && latestMoveRef.current?.token === token) {
            latestMoveRef.current = null;
          }
          return { overlap: data.conflicts! };
        }
        notify(data.error ?? "Failed to move lesson", "error");
        return false;
      }

      const canonical: Partial<WeekLesson> = {
        lessonDate: data.lesson_date ?? target.date,
        startsAt: data.starts_at ?? target.startsAt,
        durationMinutes: data.duration_minutes ?? target.durationMinutes,
        rescheduledFromDate:
          data.rescheduled_from_date !== undefined
            ? data.rescheduled_from_date
            : previous.rescheduledFromDate,
      };
      setMoveOverrides((prev) => ({ ...prev, [lesson.id]: canonical }));
      if (token === null) {
        latestMoveRef.current = null;
        notify("Move undone");
      } else {
        const latest = latestMoveRef.current;
        if (latest?.lessonId === lesson.id && latest.token === token) {
          latest.current = { ...current, ...canonical };
        }
        const canUndo = Boolean(
          latest &&
            latest.lessonId === lesson.id &&
            latest.token === token &&
            latest.current
        );
        notify(
          "Lesson moved",
          "success",
          canUndo
            ? {
                ttlMs: 8000,
                action: {
                  label: "Undo",
                  onAction: () => {
                    const latest = latestMoveRef.current;
                    if (
                      !latest ||
                      latest.lessonId !== lesson.id ||
                      latest.token !== token ||
                      !latest.current
                    ) {
                      return;
                    }
                    // Undo restores where the lesson already was, even if
                    // that spot overlapped something; don't ask again.
                    void moveLesson(latest.current, latest.previous, {
                      undoable: false,
                      allowOverlap: true,
                    });
                  },
                },
              }
            : undefined
        );
      }
      router.refresh();
      return true;
    } catch {
      setMoveOverrides((prev) => ({ ...prev, [lesson.id]: previous }));
      notify("Failed to move lesson. Check your connection.", "error");
      return false;
    } finally {
      endLessonMove();
    }
  }

  async function markAttendance(
    lesson: WeekLesson,
    status: AttendanceStatus | null,
    extra?: {
      noticeChoice?: "now" | "timely" | "late" | "custom";
      noticeAt?: string;
      cancelNote?: string;
      notifyFamily?: boolean;
    }
  ) {
    const hadOverride = lesson.id in statusOverrides;
    const previous = statusOverrides[lesson.id];
    const rollback = () =>
      setStatusOverrides((prev) => {
        const next = { ...prev };
        if (hadOverride) next[lesson.id] = previous;
        else delete next[lesson.id];
        return next;
      });
    setStatusOverrides((prev) => ({ ...prev, [lesson.id]: status }));
    setBusy(true);
    try {
      const res = await fetch(`/api/schedule/lessons/${lesson.id}/attendance`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status,
          noticeChoice: extra?.noticeChoice,
          noticeAt: extra?.noticeAt,
          cancelNote: extra?.cancelNote,
          notifyFamily: extra?.notifyFamily,
        }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (status === "teacher_cancel") {
          if (extra?.notifyFamily !== false) {
            notify(
              data.emailed
                ? "Cancelled — family emailed"
                : (data.emailError
                    ? `Cancelled — ${data.emailError}`
                    : "Cancelled")
            );
          } else {
            notify("Cancelled (family not emailed)");
          }
        } else if (status === "attended") {
          notify("Marked attended");
        } else if (status === "no_show") {
          notify("Marked no-show");
        } else if (status === null) {
          notify("Attendance cleared");
        }
        router.refresh();
      } else {
        rollback();
        const data = await res.json().catch(() => ({}));
        notify(data.error ?? "Failed to save attendance", "error");
      }
    } catch {
      rollback();
      notify("Failed to save attendance. Check your connection.", "error");
    } finally {
      setBusy(false);
    }
  }

  function effectiveStatus(lesson: WeekLesson): AttendanceStatus | null {
    return lesson.id in statusOverrides
      ? statusOverrides[lesson.id]
      : (lesson.attendance?.status ?? null);
  }

  async function deleteAdHoc(lesson: WeekLesson) {
    const ok = await confirm({
      title: "Delete one-off lesson?",
      message: `Delete ${lesson.studentName}'s lesson on ${formatLessonDate(
        lesson.startsAt,
        timezone,
        "long"
      )} at ${formatLessonTime(lesson.startsAt, timezone)}? This cannot be undone.`,
      confirmLabel: "Delete",
      cancelLabel: "Keep lesson",
      variant: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/schedule/lessons/${lesson.id}`, { method: "DELETE" });
      if (res.ok) {
        if (latestMoveRef.current?.lessonId === lesson.id) {
          latestMoveRef.current = null;
          moveTokenRef.current += 1;
        }
        setOpenLesson(null);
        router.refresh();
      } else {
        const data = await res.json().catch(() => ({}));
        notify(data.error ?? "Failed to delete lesson", "error");
      }
    } catch {
      notify("Failed to delete lesson. Check your connection.", "error");
    } finally {
      setBusy(false);
    }
  }

  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const byDay = new Map<string, WeekLesson[]>();
  for (const lesson of effectiveLessons) {
    const list = byDay.get(lesson.lessonDate) ?? [];
    list.push(lesson);
    byDay.set(lesson.lessonDate, list);
  }

  // Follows a pending click right away; the lessons below catch up.
  const weekLabel = `${fmtDate(weekNav.shownWeek)} – ${fmtDate(
    addDays(weekNav.shownWeek, 6)
  )}`;
  const gridLessons = useMemo(
    () =>
      effectiveLessons.map((lesson) => {
        const status =
          lesson.id in statusOverrides
            ? statusOverrides[lesson.id]
            : (lesson.attendance?.status ?? null);
        if (status === (lesson.attendance?.status ?? null)) return lesson;
        return {
          ...lesson,
          attendance: status
            ? { status, noticeAt: lesson.attendance?.noticeAt ?? null }
            : null,
        };
      }),
    [effectiveLessons, statusOverrides]
  );
  const weekSummary = useMemo(
    () => summarizeWeekLessons(weekStart, gridLessons, timezone),
    [weekStart, gridLessons, timezone]
  );
  const summaryText =
    weekSummary.lessonCount === 0 ||
    !weekSummary.startTime ||
    !weekSummary.endTime
      ? "No lessons this week"
      : `${weekSummary.lessonCount} lesson${
          weekSummary.lessonCount === 1 ? "" : "s"
        } · ${formatWallClockTime(weekSummary.startTime)}–${formatWallClockTime(
          weekSummary.endTime
        )}`;

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between">
        <div className="flex min-w-0 items-start justify-between gap-2 md:w-auto md:items-center">
          <div className="flex items-center gap-2">
            <Link
              href={`/schedule?week=${prevWeek}`}
              onClick={weekNav.navigateTo(prevWeek)}
              className="flex items-center justify-center w-9 h-9 rounded-lg border border-border bg-surface text-foreground hover:bg-surface-dim hover:border-primary/50 transition-colors"
              aria-label="Previous week"
            >
              <ChevronIcon direction="left" />
            </Link>
            <span
              ref={weekNav.labelRef}
              aria-live="polite"
              className="font-medium text-sm min-w-24 text-center"
            >
              {weekLabel}
            </span>
            <Link
              href={`/schedule?week=${nextWeek}`}
              onClick={weekNav.navigateTo(nextWeek)}
              className="flex items-center justify-center w-9 h-9 rounded-lg border border-border bg-surface text-foreground hover:bg-surface-dim hover:border-primary/50 transition-colors"
              aria-label="Next week"
            >
              <ChevronIcon direction="right" />
            </Link>
            <Link
              href="/schedule"
              onClick={weekNav.navigateTo(todayWeek)}
              className="ml-1 hidden text-xs text-primary hover:underline md:inline"
            >
              Today
            </Link>
          </div>
          <div className="flex min-w-0 flex-col items-end gap-1 md:hidden">
            <Link
              href="/schedule"
              onClick={weekNav.navigateTo(todayWeek)}
              className="rounded-lg border border-primary/40 bg-primary/5 px-2.5 py-1.5 text-xs font-semibold text-primary"
            >
              Today
            </Link>
            <span
              data-testid="week-summary-mobile"
              className="max-w-[180px] truncate text-xs text-muted"
            >
              {summaryText}
            </span>
          </div>
        </div>
        <div className="grid w-full grid-cols-2 gap-2 md:flex md:w-auto md:flex-wrap md:items-center">
          <div
            role="group"
            aria-label="Schedule view"
            className="col-span-2 flex w-full items-center gap-1 rounded-xl border border-border bg-surface p-1 md:col-span-1 md:w-auto"
          >
            <Button
              size="sm"
              variant="secondary"
              className={`flex-1 md:flex-none ${
                view === "agenda"
                  ? "border-primary/40 bg-primary/10! text-primary"
                  : ""
              }`}
              aria-pressed={view === "agenda"}
              onClick={() => setView("agenda")}
            >
              Agenda
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className={`flex-1 md:flex-none ${
                view === "calendar"
                  ? "border-primary/40 bg-primary/10! text-primary"
                  : ""
              }`}
              aria-pressed={view === "calendar"}
              onClick={() => setView("calendar")}
            >
              Calendar
            </Button>
          </div>
          <Button
            size="sm"
            variant="primary"
            className="h-11 w-full self-center md:w-auto"
            onClick={async () => {
              if (students.length === 0) {
                const go = await confirm({
                  title: "No students yet",
                  message:
                    "Add a student before scheduling a one-off lesson.",
                  confirmLabel: "Go to Students",
                  cancelLabel: "Not now",
                });
                if (go) router.push("/students");
                return;
              }
              setShowAdHoc(true);
            }}
          >
            Add One-off Lesson
          </Button>
          <Link href={`/events/new?date=${today}`} className="min-w-0">
            <Button
              size="sm"
              variant="secondary"
              className="h-11 w-full self-center md:w-auto"
            >
              + Event
            </Button>
          </Link>
        </div>
      </div>

      <div ref={weekNav.clipRef}>
      <div
        ref={weekNav.bodyRef}
        aria-busy={weekNav.isPending}
        className={`transition-opacity duration-150 ${
          weekNav.isPending ? "opacity-50" : ""
        }`}
      >
      {view === "calendar" ? (
        <>
          <p
            data-testid="week-summary"
            className="mb-2 hidden text-xs text-muted md:block"
          >
            {summaryText}
          </p>
          <WeekGridView
            weekStart={weekStart}
            today={today}
            timezone={timezone}
            lessons={gridLessons}
            events={events}
            onOpenLesson={openLessonModal}
            onMove={moveLesson}
            disabled={mutationBusy}
          />
        </>
      ) : (
        <div
          data-testid="agenda-view"
          className="grid grid-cols-1 md:grid-cols-7 gap-2"
        >
        {days.map((date, i) => {
          const dayLessons = byDay.get(date) ?? [];
          const dayEvents = events.filter((e) => e.localDate === date);
          const isToday = date === today;
          return (
            <div
              key={date}
              className={`rounded-xl border p-2 min-h-24 ${
                isToday ? "border-primary/60 bg-primary/5" : "border-border bg-surface"
              }`}
            >
              <div
                className={`text-xs font-semibold mb-2 ${
                  isToday ? "text-primary" : "text-muted"
                }`}
              >
                {DAY_LABELS[i]} {fmtDate(date)}
              </div>
              <div className="space-y-1.5">
                {dayEvents.map((event) => (
                  <Link
                    key={event.id}
                    href={`/events/${event.id}`}
                    className="block w-full text-left rounded-lg border border-accent/50 bg-accent/10 hover:border-accent transition-colors p-2"
                  >
                    <div className="text-xs font-semibold uppercase tracking-wide text-accent-strong">
                      Event
                    </div>
                    <div className="text-xs font-semibold truncate">{event.title}</div>
                    <div className="text-xs text-muted truncate">
                      {formatLessonTime(event.startsAt, timezone)}
                      {event.location ? ` · ${event.location}` : ""}
                    </div>
                  </Link>
                ))}
                {dayLessons.map((lesson) => {
                  const status = effectiveStatus(lesson);
                  return (
                    <div key={lesson.id} className="flex items-stretch gap-1">
                      <button
                        onClick={() => openLessonModal(lesson)}
                        disabled={mutationBusy}
                        className={`min-w-0 flex-1 text-left rounded-lg border border-border bg-background transition-colors p-2 ${
                          mutationBusy
                            ? "cursor-not-allowed opacity-50"
                            : "hover:border-primary/50 cursor-pointer"
                        }`}
                      >
                      <div className="text-xs font-semibold truncate">
                        {lesson.studentName}
                        {lesson.isMakeup && (
                          <span className="text-primary font-normal"> · make-up</span>
                        )}
                      </div>
                      <div className="text-xs text-muted">
                        {formatLessonTime(lesson.startsAt, timezone)} ·{" "}
                        {lesson.durationMinutes}m
                        {lesson.isHomeVisit ? " · home" : ""}
                      </div>
                      {lesson.rescheduledFromDate && (
                        <div className="text-xs text-primary mt-0.5">
                          ↪ moved from {fmtDate(lesson.rescheduledFromDate)}
                        </div>
                      )}
                      {status && (
                        <div
                          className={`text-xs mt-1 inline-block px-1.5 py-0.5 rounded ${STATUS_STYLES[status]}`}
                        >
                          {ATTENDANCE_LABELS[status]}
                        </div>
                      )}
                      {lesson.note &&
                        (lesson.note.body.trim() ||
                          lesson.note.privateBody.trim()) && (
                        <div className="text-xs text-muted mt-0.5">
                          📝 note
                          {lesson.note.sharedWithParent
                            ? " · family"
                            : " · private"}
                        </div>
                      )}
                      </button>
                      {!status && !mutationBusy && (
                        <button
                          type="button"
                          aria-label={`Mark ${lesson.studentName} attended`}
                          title="Mark attended"
                          onClick={() =>
                            void markAttendance(lesson, "attended")
                          }
                          className="flex h-11 w-11 shrink-0 items-center justify-center self-center rounded-lg border border-success/40 bg-success/10 text-success-strong transition-colors hover:bg-success/20"
                        >
                          <span className="sr-only">Mark attended</span>
                          <AgendaCheckIcon />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
        </div>
      )}
      </div>
      </div>

      {openLesson && (
        <LessonModal
          key={openLesson.id}
          lesson={openLesson}
          currentStatus={effectiveStatus(openLesson)}
          timezone={timezone}
          cancellationWindowHours={cancellationWindowHours}
          durationOptions={durationOptions}
          weekStart={weekStart}
          onMoved={(patch) => {
            const lessonId = openLesson.id;
            setOpenLesson(null);
            setMoveOverrides((prev) => ({ ...prev, [lessonId]: patch }));
            if (
              patch.lessonDate < weekStart ||
              patch.lessonDate > addDays(weekStart, 6)
            ) {
              router.push(`/schedule?week=${patch.lessonDate}`);
            } else {
              router.refresh();
            }
          }}
          busy={mutationBusy}
          onMoveRequest={(target) => moveLesson(openLesson, target)}
          onClose={closeLessonModal}
          onMark={(status, extra) => markAttendance(openLesson, status, extra)}
          onDelete={() => deleteAdHoc(openLesson)}
          onSaved={() => {
            setOpenLesson(null);
            router.refresh();
          }}
          onLessonPatched={(patch) => {
            setOpenLesson((prev) => (prev ? { ...prev, ...patch } : prev));
            router.refresh();
          }}
          notify={notify}
        />
      )}

      {showAdHoc && (
        <AdHocModal
          students={students}
          durationOptions={durationOptions}
          defaultDate={
            today >= weekStart && today <= addDays(weekStart, 6) ? today : weekStart
          }
          timezone={timezone}
          busy={mutationBusy}
          setBusy={setBusy}
          onClose={() => setShowAdHoc(false)}
          onSaved={(date) => {
            setShowAdHoc(false);
            if (date < weekStart || date > addDays(weekStart, 6)) {
              // Scheduled outside the visible week — go there so it's visible
              router.push(`/schedule?week=${date}`);
              notify(`Scheduled for ${fmtDate(date)}`);
            } else {
              router.refresh();
            }
          }}
          notify={notify}
        />
      )}
    </div>
  );
}

function fmtDate(dateStr: string): string {
  const [, m, d] = dateStr.split("-").map(Number);
  return `${m}/${d}`;
}

function AgendaCheckIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function ChevronIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {direction === "left" ? (
        <polyline points="15 18 9 12 15 6" />
      ) : (
        <polyline points="9 6 15 12 9 18" />
      )}
    </svg>
  );
}

function LessonModal({
  lesson,
  currentStatus,
  timezone,
  cancellationWindowHours,
  durationOptions,
  onMoved,
  onMoveRequest,
  busy,
  onClose,
  onMark,
  onDelete,
  onSaved,
  onLessonPatched,
  notify,
}: {
  lesson: WeekLesson;
  currentStatus: AttendanceStatus | null;
  timezone: string;
  cancellationWindowHours: number;
  durationOptions: number[];
  weekStart: string;
  onMoved: (patch: {
    lessonDate: string;
    startsAt: string;
    durationMinutes: number;
    rescheduledFromDate: string | null;
  }) => void;
  onMoveRequest: (target: {
    date: string;
    time: string;
    durationMinutes: number;
    startsAt: string;
  }) => Promise<boolean>;
  busy: boolean;
  onClose: () => void;
  onMark: (
    status: AttendanceStatus | null,
    extra?: {
      noticeChoice?: StudentCancelNoticeChoice;
      noticeAt?: string;
      cancelNote?: string;
      notifyFamily?: boolean;
    }
  ) => void;
  onDelete: () => void;
  onSaved: () => void;
  onLessonPatched: (patch: Partial<WeekLesson>) => void;
  notify: (message: string, variant?: "success" | "error" | "info") => void;
}) {
  const [familyBody, setFamilyBody] = useState(lesson.note?.body ?? "");
  const [privateBody, setPrivateBody] = useState(lesson.note?.privateBody ?? "");
  const [savingNote, setSavingNote] = useState(false);
  const [isHomeVisit, setIsHomeVisit] = useState(lesson.isHomeVisit);
  const [savingHomeVisit, setSavingHomeVisit] = useState(false);
  const [cancelPrompt, setCancelPrompt] = useState<"student" | "teacher" | null>(
    null
  );
  const [noticeChoice, setNoticeChoice] =
    useState<StudentCancelNoticeChoice>("now");
  const [customNotice, setCustomNotice] = useState("");
  const [cancelNote, setCancelNote] = useState("");
  const [notifyFamily, setNotifyFamily] = useState(true);
  const [moveDate, setMoveDate] = useState(lesson.lessonDate);
  const [moveTime, setMoveTime] = useState(
    localTimeInput(lesson.startsAt, timezone)
  );
  const [moveDuration, setMoveDuration] = useState(lesson.durationMinutes);
  const [moving, setMoving] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const initialNotesRef = useRef({
    family: lesson.note?.body ?? "",
    private: lesson.note?.privateBody ?? "",
  });
  const confirmingRef = useRef(false);
  const confirm = useConfirm();

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const hasUnsavedNote =
    familyBody !== initialNotesRef.current.family ||
    privateBody !== initialNotesRef.current.private;

  /** Route every close path through the unsaved-note guard. */
  async function requestClose(): Promise<void> {
    if (busy || moving || confirmingRef.current) return;
    if (!hasUnsavedNote) {
      onClose();
      return;
    }
    confirmingRef.current = true;
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    try {
      const discard = await confirm({
        title: "Discard changes?",
        message:
          "Your note changes haven't been saved. Close the lesson anyway?",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        variant: "danger",
      });
      if (discard) {
        onClose();
      } else if (previousFocus?.isConnected) {
        // Returning from the prompt keeps Escape and typing on the form.
        previousFocus.focus();
      }
    } finally {
      confirmingRef.current = false;
    }
  }

  /**
   * Keep focus inside the dialog and let Escape request a guarded close.
   * Escapes handled here never reach the document, so an open confirm prompt
   * is not cancelled by the same key press that opened it.
   */
  function handleDialogKeyDown(
    event: ReactKeyboardEvent<HTMLDivElement>
  ): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      void requestClose();
      return;
    }
    if (event.key !== "Tab") return;

    const root = dialogRef.current;
    if (!root) return;
    const focusable = Array.from(
      root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(
      (element) =>
        element.tabIndex !== -1 &&
        !element.hasAttribute("disabled") &&
        element.getAttribute("aria-hidden") !== "true"
    );
    if (focusable.length === 0) {
      event.preventDefault();
      titleRef.current?.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === titleRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const originalMoveTime = localTimeInput(lesson.startsAt, timezone);
  /**
   * A save that would leave the occurrence exactly where it is is a no-op;
   * the button stays disabled instead of sending a pointless PUT.
   */
  const moveUnchanged =
    !moveDate ||
    !moveTime ||
    (moveDate === lesson.lessonDate &&
      moveTime === originalMoveTime &&
      moveDuration === lesson.durationMinutes);

  async function moveLesson() {
    if (moveUnchanged) return;
    const startsAt = zonedTimeToUtc(moveDate, moveTime, timezone).toISOString();
    setMoving(true);
    try {
      const moved = await onMoveRequest({
        date: moveDate,
        time: moveTime,
        durationMinutes: moveDuration,
        startsAt,
      });
      if (moved) {
        onMoved({
          lessonDate: moveDate,
          startsAt,
          durationMinutes: moveDuration,
          rescheduledFromDate: lesson.rescheduledFromDate,
        });
      }
    } finally {
      setMoving(false);
    }
  }

  const hasAnyNote = Boolean(familyBody.trim() || privateBody.trim());
  const hadExistingNote = Boolean(
    lesson.note &&
      (lesson.note.body.trim() || lesson.note.privateBody.trim())
  );

  async function saveNote(sendEmail: boolean) {
    if (!hasAnyNote && !hadExistingNote) return;
    setSavingNote(true);
    try {
      const res = await fetch(`/api/schedule/lessons/${lesson.id}/note`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body: familyBody,
          privateBody,
          sendEmail,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (sendEmail) {
          notify(
            data.emailed
              ? "Note emailed to the family"
              : (data.emailError ?? "Saved — email not sent")
          );
        } else {
          notify("Notes saved");
        }
        onSaved();
      } else {
        const data = await res.json().catch(() => ({}));
        notify(data.error ?? "Failed to save note", "error");
      }
    } catch {
      notify("Failed to save note. Check your connection.", "error");
    } finally {
      setSavingNote(false);
    }
  }

  async function toggleHomeVisit(next: boolean) {
    const previous = isHomeVisit;
    setIsHomeVisit(next);
    setSavingHomeVisit(true);
    try {
      const res = await fetch(`/api/schedule/lessons/${lesson.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isHomeVisit: next }),
      });
      if (res.ok) {
        onLessonPatched({ isHomeVisit: next });
      } else {
        setIsHomeVisit(previous);
        const data = await res.json().catch(() => ({}));
        notify(data.error ?? "Failed to update home visit", "error");
      }
    } catch {
      setIsHomeVisit(previous);
      notify("Failed to update home visit. Check your connection.", "error");
    } finally {
      setSavingHomeVisit(false);
    }
  }

  function handleStatusClick(status: AttendanceStatus) {
    if (status === "student_cancel") {
      setCancelPrompt("student");
      return;
    }
    if (status === "teacher_cancel") {
      setCancelPrompt("teacher");
      setNotifyFamily(true);
      return;
    }
    setCancelPrompt(null);
    onMark(status);
  }

  function confirmStudentCancel() {
    onMark("student_cancel", {
      noticeChoice,
      noticeAt: noticeChoice === "custom" ? customNotice : undefined,
      cancelNote,
    });
    setCancelPrompt(null);
  }

  function confirmTeacherCancel() {
    onMark("teacher_cancel", {
      cancelNote,
      notifyFamily,
    });
    setCancelPrompt(null);
  }

  const statuses: AttendanceStatus[] = [
    "attended",
    "student_cancel",
    "teacher_cancel",
    "no_show",
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) void requestClose();
      }}
    >
      <Card
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="lesson-modal-title"
        onKeyDown={handleDialogKeyDown}
        className="max-w-md w-full max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-start justify-between mb-1 gap-2">
          <h3
            id="lesson-modal-title"
            ref={titleRef}
            tabIndex={-1}
            className="font-semibold text-lg min-w-0 break-words focus:outline-none"
          >
            {lesson.studentName}
          </h3>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void requestClose()}
              disabled={busy || moving}
              className={`flex h-11 w-11 items-center justify-center rounded-lg text-muted ${
                busy || moving
                  ? "opacity-50 cursor-not-allowed"
                  : "hover:text-foreground hover:bg-surface-dim cursor-pointer"
              }`}
              aria-label="Close lesson"
              title="Close lesson"
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
        <p className="text-sm text-muted mb-3">
          {formatLessonDate(lesson.startsAt, timezone, "long")} at{" "}
          {formatLessonTime(lesson.startsAt, timezone)} · {lesson.durationMinutes} min
          {lesson.isMakeup && " · make-up lesson"}
          {lesson.rescheduledFromDate && (
            <span className="text-primary">
              {" "}
              · moved from {fmtDate(lesson.rescheduledFromDate)}
            </span>
          )}
        </p>

        <label className="flex items-center gap-2 text-sm cursor-pointer mb-4">
          <input
            type="checkbox"
            checked={isHomeVisit}
            disabled={busy || savingHomeVisit}
            onChange={(e) => toggleHomeVisit(e.target.checked)}
          />
          Home visit (travel fee if configured)
        </label>

        <p className="text-xs font-semibold text-muted uppercase tracking-wide mb-2">
          Attendance
        </p>
        <div className="grid grid-cols-2 gap-2 mb-2">
          {statuses.map((status) => {
            const active =
              currentStatus === status && cancelPrompt === null;
            const prompting =
              (status === "student_cancel" && cancelPrompt === "student") ||
              (status === "teacher_cancel" && cancelPrompt === "teacher");
            return (
              <Button
                key={status}
                size="sm"
                className="h-full"
                variant={active || prompting ? "primary" : "secondary"}
                disabled={busy}
                onClick={() => handleStatusClick(status)}
              >
                {ATTENDANCE_LABELS[status]}
              </Button>
            );
          })}
        </div>

        {cancelPrompt === "student" && (
          <div className="rounded-lg border border-border bg-surface-dim/40 p-3 mb-3 space-y-2">
            <p className="text-xs font-semibold text-muted uppercase tracking-wide">
              When did they cancel?
            </p>
            <p className="text-[11px] text-muted">
              Sets notice time for billing / make-ups (window:{" "}
              {cancellationWindowHours}h).
            </p>
            {(
              [
                ["now", "Just now"],
                ["timely", `Timely (≥${cancellationWindowHours}h before)`],
                ["late", `Late (<${cancellationWindowHours}h before)`],
                ["custom", "Pick date/time"],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className="flex items-center gap-2 text-sm cursor-pointer"
              >
                <input
                  type="radio"
                  name="noticeChoice"
                  checked={noticeChoice === value}
                  onChange={() => setNoticeChoice(value)}
                />
                {label}
              </label>
            ))}
            {noticeChoice === "custom" && (
              <input
                type="datetime-local"
                value={customNotice}
                onChange={(e) => setCustomNotice(e.target.value)}
                className={inputClass}
              />
            )}
            <textarea
              value={cancelNote}
              onChange={(e) => setCancelNote(e.target.value)}
              placeholder="Optional cancel note…"
              rows={2}
              className={inputClass}
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={
                  busy ||
                  (noticeChoice === "custom" && !customNotice)
                }
                onClick={confirmStudentCancel}
              >
                Save cancellation
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setCancelPrompt(null)}
              >
                Back
              </Button>
            </div>
          </div>
        )}

        {cancelPrompt === "teacher" && (
          <div className="rounded-lg border border-border bg-surface-dim/40 p-3 mb-3 space-y-2">
            <p className="text-xs font-semibold text-muted uppercase tracking-wide">
              Cancel this lesson
            </p>
            <p className="text-[11px] text-muted">
              The family will be emailed unless you turn that off below.
            </p>
            <textarea
              value={cancelNote}
              onChange={(e) => setCancelNote(e.target.value)}
              placeholder="Optional note for the family (included in the email)…"
              rows={2}
              className={inputClass}
            />
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={notifyFamily}
                onChange={(e) => setNotifyFamily(e.target.checked)}
              />
              Email the family
            </label>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={confirmTeacherCancel}>
                Confirm cancel
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setCancelPrompt(null)}
              >
                Back
              </Button>
            </div>
          </div>
        )}

        {currentStatus && cancelPrompt === null && (
          <button
            onClick={() => onMark(null)}
            className="text-xs text-muted hover:text-foreground underline cursor-pointer mb-2"
          >
            Clear attendance
          </button>
        )}

        <div className="rounded-lg border border-border bg-surface-dim/40 p-3 mt-1 mb-3 space-y-3">
          <p className="text-xs font-semibold text-muted uppercase tracking-wide">
            Reschedule
          </p>
          <p className="text-[11px] text-muted">This occurrence only</p>
            <label className="block text-sm">
              <span className="block text-xs font-semibold text-muted mb-1">
                Date
              </span>
              <input
                type="date"
                value={moveDate}
                onChange={(e) => setMoveDate(e.target.value)}
                className={inputClass}
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm">
                <span className="block text-xs font-semibold text-muted mb-1">
                  Time
                </span>
                <input
                  type="time"
                  value={moveTime}
                  onChange={(e) => setMoveTime(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className="text-sm">
                <span className="block text-xs font-semibold text-muted mb-1">
                  Duration
                </span>
                <select
                  value={moveDuration}
                  onChange={(e) => setMoveDuration(Number(e.target.value))}
                  className={inputClass}
                >
                  {(durationOptions.includes(lesson.durationMinutes)
                    ? durationOptions
                    : [lesson.durationMinutes, ...durationOptions]
                  ).map((m) => (
                    <option key={m} value={m}>
                      {m} min
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={busy || moving || !moveDate || !moveTime || moveUnchanged}
                onClick={moveLesson}
              >
                {moving ? "Moving..." : "Move lesson"}
              </Button>
            </div>
        </div>

        <hr className="border-border my-4" />

        <label className="block text-xs font-semibold text-muted uppercase tracking-wide mb-1">
          Private notes
        </label>
        <textarea
          value={privateBody}
          onChange={(e) => setPrivateBody(e.target.value)}
          placeholder="Teacher-only (not shown to the family)"
          rows={3}
          className={inputClass}
        />

        <label className="block text-xs font-semibold text-muted uppercase tracking-wide mb-1 mt-3">
          Notes for student / parent
        </label>
        <textarea
          value={familyBody}
          onChange={(e) => setFamilyBody(e.target.value)}
          placeholder="Shown in the family portal: practice this week…"
          rows={4}
          className={inputClass}
        />
        {lesson.note?.emailedAt && (
          <p className="text-xs text-muted mt-1">
            Emailed {formatLessonDate(lesson.note.emailedAt, timezone)}
          </p>
        )}
        <div className="flex gap-2 mt-3">
          <Button
            size="sm"
            disabled={savingNote || (!hasAnyNote && !hadExistingNote)}
            onClick={() => saveNote(false)}
          >
            {savingNote ? "Saving..." : "Save Notes"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={savingNote || !familyBody.trim()}
            onClick={() => saveNote(true)}
            title={
              !familyBody.trim()
                ? "Add notes for student/parent to email the family"
                : undefined
            }
          >
            Save &amp; Email Family
          </Button>
        </div>

        {lesson.isAdHoc && (
          <>
            <hr className="border-border my-4" />
            <button
              onClick={onDelete}
              disabled={busy}
              className="text-xs text-error hover:underline cursor-pointer"
            >
              Delete this one-off lesson
            </button>
          </>
        )}
      </Card>
    </div>
  );
}

function AdHocModal({
  students,
  durationOptions,
  defaultDate,
  timezone,
  busy,
  setBusy,
  onClose,
  onSaved,
  notify,
}: {
  students: { id: string; name: string }[];
  durationOptions: number[];
  defaultDate: string;
  timezone: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onClose: () => void;
  onSaved: (date: string) => void;
  notify: (message: string, variant?: "success" | "error" | "info") => void;
}) {
  const askToOverlap = useOverlapPrompt(timezone);
  const [studentId, setStudentId] = useState(students[0]?.id ?? "");
  const [date, setDate] = useState(defaultDate);
  const [time, setTime] = useState("16:00");
  const [duration, setDuration] = useState(durationOptions[0] ?? 30);
  const [isHomeVisit, setIsHomeVisit] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!studentId) return;
    setBusy(true);
    try {
      const result = await sendWithOverlapCheck(
        "/api/schedule/lessons",
        "POST",
        {
          studentId,
          date,
          time,
          durationMinutes: duration,
          isHomeVisit,
        },
        askToOverlap
      );
      if (result.cancelled) return;
      if (result.res.ok) {
        onSaved(date);
      } else {
        notify(
          (result.data.error as string | undefined) ?? "Failed to schedule lesson",
          "error"
        );
      }
    } catch {
      notify("Failed to schedule lesson. Check your connection.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <Card className="max-w-sm w-full max-h-[90vh] overflow-y-auto">
        <h3 className="font-semibold mb-3">One-off Lesson</h3>
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <label className="text-sm">
            <span className="block text-xs font-semibold text-muted mb-1">
              Student
            </span>
            <select
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              className={inputClass}
              required
            >
              {students.length === 0 ? (
                <option value="">No students</option>
              ) : (
                students.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))
              )}
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-xs font-semibold text-muted mb-1">
              Date
            </span>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={inputClass}
              required
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm">
              <span className="block text-xs font-semibold text-muted mb-1">
                Time
              </span>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className={inputClass}
                required
              />
            </label>
            <label className="text-sm">
              <span className="block text-xs font-semibold text-muted mb-1">
                Duration
              </span>
              <select
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                className={inputClass}
              >
                {durationOptions.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes} min
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={isHomeVisit}
              onChange={(e) => setIsHomeVisit(e.target.checked)}
            />
            Home visit (adds travel fee if configured)
          </label>
          <div className="flex gap-2 justify-end">
            <Button type="button" size="sm" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy || !studentId || !date}>
              {busy ? "Scheduling..." : "Schedule"}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
