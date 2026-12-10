"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  ATTENDANCE_LABELS,
  addDays,
  formatLessonTime,
} from "@/lib/schedule";
import {
  GRID_PIXELS_PER_MINUTE,
  buildGridMoveTarget,
  clampGridStart,
  findGridConflicts,
  getGridCardSegmentsForWeek,
  getVisibleGridRange,
  gridScrollTopForAnchor,
  layoutGridCardSegments,
  localTimeToOffsetMinutes,
  minutesToHourLabel,
  minutesToTime,
  pickGridScrollAnchorMinutes,
  pickInitialDayIndex,
  snapToGrid,
  type GridCardLayout,
  type GridConflicts,
  type GridOffsetRange,
} from "@/lib/schedule-grid";
import { localTimeInput } from "@/lib/reschedule";
import type { AttendanceStatus } from "@/lib/supabase/types";
import type { WeekEvent, WeekLesson } from "./WeekView";

export const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const STATUS_STYLES: Record<AttendanceStatus, string> = {
  attended: "bg-success/10 text-success",
  teacher_cancel: "bg-warning/20 text-foreground",
  student_cancel: "bg-warning/20 text-foreground",
  no_show: "bg-error/10 text-error",
};

type GridCardFold = "before" | "after" | null;

function gridCardStyle(
  segment: { startWallMinutes: number; endWallMinutes: number },
  rangeStartMinutes: number
): { top: number; height: number } {
  return {
    top: (segment.startWallMinutes - rangeStartMinutes) * GRID_PIXELS_PER_MINUTE,
    height:
      (segment.endWallMinutes - segment.startWallMinutes) *
      GRID_PIXELS_PER_MINUTE,
  };
}

function gridCardHorizontalStyle(layout: GridCardLayout): {
  left: string;
  width: string;
  boxSizing: "border-box";
} {
  return {
    left: `${layout.leftPercent}%`,
    width: `${layout.widthPercent}%`,
    boxSizing: "border-box",
  };
}

function eventSegmentAccessibleName({
  title,
  date,
  startsAt,
  fold,
  isContinuation,
  timezone,
}: {
  title: string;
  date: string;
  startsAt: string;
  fold: GridCardFold;
  isContinuation: boolean;
  timezone: string;
}): string {
  const foldLabel =
    fold === "before"
      ? " (first occurrence)"
      : fold === "after"
        ? " (second occurrence)"
        : "";
  const continuationLabel = isContinuation ? " (continued)" : "";
  return `${title}, ${date}, ${formatLessonTime(startsAt, timezone)}${foldLabel}${continuationLabel}`;
}

function lessonSegmentAccessibleName({
  studentName,
  date,
  startsAt,
  durationMinutes,
  fold,
  isContinuation,
  timezone,
}: {
  studentName: string;
  date: string;
  startsAt: string;
  durationMinutes: number;
  fold: GridCardFold;
  isContinuation: boolean;
  timezone: string;
}): string {
  const foldLabel =
    fold === "before"
      ? " (first occurrence)"
      : fold === "after"
        ? " (second occurrence)"
        : "";
  const continuationLabel = isContinuation ? " (continued)" : "";
  return `${studentName}, ${date}, ${formatLessonTime(startsAt, timezone)}, ${durationMinutes} min${foldLabel}${continuationLabel}`;
}

type LessonCardInput = WeekLesson & {
  endsAt: string;
  gridCardKind: "lesson";
};

type EventCardInput = WeekEvent & {
  gridCardKind: "event";
};

type WeekGridCardInput = LessonCardInput | EventCardInput;

type GridMoveTarget = ReturnType<typeof buildGridMoveTarget>;

/** Movement required before a pointer press becomes a drag. */
const DRAG_THRESHOLD_PX = 5;

/** Matches Tailwind's `md` breakpoint used by the single-day mobile grid. */
function isMobileViewport(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(max-width: 767px)").matches
  );
}

/** Current wall-clock minute in the studio timezone, or null if unavailable. */
function wallMinutesNow(timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date());
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}

/** Live target + conflict result shared by React state and the drag ref. */
interface DragSnapshot {
  lesson: WeekLesson;
  target: GridMoveTarget;
  targetDate: string;
  targetTime: string;
  conflicts: GridConflicts;
  conflictMessage: string | null;
}

/**
 * Synchronous pointer session. Mutated in the event handlers so pointerup
 * never reads a stale React state snapshot.
 */
interface DragSession {
  pointerId: number;
  button: HTMLButtonElement;
  lesson: WeekLesson;
  originX: number;
  originY: number;
  dragging: boolean;
  snapshot: DragSnapshot | null;
}

/**
 * While a drag is live, show the closed-hand cursor everywhere: the pointer
 * is captured by the card or handle, but it travels over other cards and
 * gutters whose own cursor would otherwise flicker back to a pointer.
 */
function setGrabbingCursor(on: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("is-grabbing", on);
}

export interface WeekGridViewProps {
  weekStart: string;
  today: string;
  timezone: string;
  lessons: WeekLesson[];
  events: WeekEvent[];
  onOpenLesson: (lesson: WeekLesson) => void;
  onMove: (lesson: WeekLesson, target: GridMoveTarget) => Promise<boolean>;
  /** Called on a blocked drop; the optional variant rides the parent toast. */
  onConflict: (message: string, variant?: "error") => void;
  disabled?: boolean;
}

export function WeekGridView({
  weekStart,
  today,
  timezone,
  lessons,
  events,
  onOpenLesson,
  onMove,
  onConflict,
  disabled = false,
}: WeekGridViewProps) {
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)),
    [weekStart]
  );
  /**
   * Mobile renders one full-width day column; desktop keeps all seven. The
   * selection only affects sub-md layout, but resetting it on a week change
   * keeps the strip honest after navigation.
   */
  const [selectedDay, setSelectedDay] = useState(() =>
    pickInitialDayIndex(days, today, lessons)
  );
  useEffect(() => {
    setSelectedDay(pickInitialDayIndex(days, today, lessons));
    // Only a new week should move the mobile selection off the user's choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart]);
  const lessonIdsByDate = useMemo(() => {
    const grouped = new Map<string, string[]>();
    for (const lesson of lessons) {
      const ids = grouped.get(lesson.lessonDate) ?? [];
      if (!ids.includes(lesson.id)) ids.push(lesson.id);
      grouped.set(lesson.lessonDate, ids);
    }
    return grouped;
  }, [lessons]);
  const lessonCards = useMemo<LessonCardInput[]>(
    () =>
      lessons.map((lesson) => {
        const startMs = Date.parse(lesson.startsAt);
        const endMs = startMs + lesson.durationMinutes * 60_000;
        const endsAt =
          Number.isFinite(startMs) &&
          Number.isInteger(lesson.durationMinutes) &&
          lesson.durationMinutes > 0 &&
          Number.isFinite(endMs)
            ? new Date(endMs).toISOString()
            : "";
        return { ...lesson, endsAt, gridCardKind: "lesson" };
      }),
    [lessons]
  );
  const eventCards = useMemo<EventCardInput[]>(
    () => events.map((event) => ({ ...event, gridCardKind: "event" })),
    [events]
  );
  const cardInputs = useMemo(
    () => [...lessonCards, ...eventCards],
    [lessonCards, eventCards]
  );
  const cardSegments = useMemo(
    () =>
      getGridCardSegmentsForWeek<WeekGridCardInput>(
        weekStart,
        cardInputs,
        timezone
      ),
    [weekStart, cardInputs, timezone]
  );
  // Render on the wall-clock axis; move/conflict logic keeps exact elapsed offsets.
  const range = useMemo(
    () =>
      getVisibleGridRange(
        weekStart,
        lessons,
        events,
        timezone,
        cardSegments
      ),
    [weekStart, lessons, events, timezone, cardSegments]
  );
  const bodyHeight =
    (range.endMinutes - range.startMinutes) * GRID_PIXELS_PER_MINUTE;
  const hourLabels = useMemo(
    () =>
      Array.from(
        { length: Math.ceil((range.endMinutes - range.startMinutes) / 60) },
        (_, index) => range.startMinutes + index * 60
      ),
    [range]
  );

  const cardSegmentsByDay = useMemo(() => {
    const grouped = new Map<string, typeof cardSegments>();
    for (const segment of cardSegments) {
      const daySegments = grouped.get(segment.date) ?? [];
      daySegments.push(segment);
      grouped.set(segment.date, daySegments);
    }
    return grouped;
  }, [cardSegments]);
  const dayCardLayouts = useMemo(
    () =>
      days.map((date) =>
        layoutGridCardSegments(cardSegmentsByDay.get(date) ?? [])
      ),
    [days, cardSegmentsByDay]
  );

  const daysRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const didDragRef = useRef(false);
  const dragRef = useRef<DragSession | null>(null);
  const [dragPreview, setDragPreview] = useState<DragSnapshot | null>(null);
  // Never leave the page stuck on a closed-hand cursor if we unmount mid-drag.
  useEffect(() => () => setGrabbingCursor(false), []);
  /** Select-then-place mode: keyboard/touch destination for one lesson. */
  const [moveMode, setMoveMode] = useState<{
    lesson: WeekLesson;
    dayIndex: number;
    startOffsetMinutes: number;
  } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const moveOriginRef = useRef<HTMLButtonElement | null>(null);
  /**
   * Set only while an exit path returns focus to the origin Move control, so
   * the move-mode focus capture below does not yank focus back to the root
   * before the mode has actually closed.
   */
  const restoringMoveFocusRef = useRef(false);
  /**
   * Lesson whose card should take focus once the optimistic move commits.
   * The origin Move control unmounts when the re-keyed card re-renders, so
   * focus restoration has to wait for the moved card itself.
   */
  const pendingMoveFocusRef = useRef<string | null>(null);
  /**
   * Move-mode destination rendered through the same target/conflict math as
   * a pointer drag, so both input paths share one preview and one save path.
   */
  const moveModeSnapshot =
    moveMode &&
    Number.isInteger(moveMode.lesson.durationMinutes) &&
    moveMode.lesson.durationMinutes > 0
      ? snapshotFromTarget(
          moveMode.lesson,
          buildTargetFromOffset(
            moveMode.dayIndex,
            moveMode.startOffsetMinutes,
            moveMode.lesson
          )
        )
      : null;
  /** A live pointer drag wins; otherwise Move mode drives the preview. */
  const activePreview = dragPreview ?? moveModeSnapshot;
  const previewCard: LessonCardInput | null = activePreview
    ? previewCardFromSnapshot(activePreview)
    : null;
  const previewSegments = previewCard
    ? getGridCardSegmentsForWeek<LessonCardInput>(weekStart, [previewCard], timezone)
    : [];
  const previewSegmentsByDay = new Map<string, typeof previewSegments>();
  for (const segment of previewSegments) {
    const daySegments = previewSegmentsByDay.get(segment.date) ?? [];
    daySegments.push(segment);
    previewSegmentsByDay.set(segment.date, daySegments);
  }
  const previewDayLayouts = days.map((date) =>
    layoutGridCardSegments(previewSegmentsByDay.get(date) ?? [])
  );

  function conflictMessageFor(
    lesson: WeekLesson,
    target: GridMoveTarget,
    conflicts: GridConflicts
  ): string | null {
    if (conflicts.lessons.length > 0) {
      const other = lessonCards.find(
        (card) => card.id === conflicts.lessons[0].id
      );
      return `Cannot move ${lesson.studentName} to ${target.time}: overlaps ${
        other?.studentName ?? "another lesson"
      }`;
    }
    if (conflicts.events.length > 0) {
      const other = eventCards.find(
        (card) => card.id === conflicts.events[0].id
      );
      return `Cannot move ${lesson.studentName} to ${
        target.time
      }: occupied by event ${other?.title ?? "another event"}`;
    }
    return null;
  }

  /** Visible grid window expressed as elapsed offsets for one target date. */
  function visibleOffsetRangeForDate(date: string): GridOffsetRange {
    return {
      startOffsetMinutes: localTimeToOffsetMinutes(
        date,
        minutesToTime(range.startMinutes),
        timezone
      ),
      endOffsetMinutes: localTimeToOffsetMinutes(
        date,
        minutesToTime(Math.min(range.endMinutes, 24 * 60 - 1)),
        timezone
      ),
    };
  }

  /** Clamp a day + offset pair into a strict grid move target. */
  function buildTargetFromOffset(
    dayIndex: number,
    startOffset: number,
    lesson: WeekLesson
  ): GridMoveTarget {
    return buildGridMoveTarget({
      weekStart,
      dayIndex,
      startOffsetMinutes: clampGridStart(
        startOffset,
        lesson.durationMinutes,
        visibleOffsetRangeForDate(addDays(weekStart, dayIndex))
      ),
      durationMinutes: lesson.durationMinutes,
      timeZone: timezone,
    });
  }

  /** Conflicts + message for a target: shared by drag, tap, and keyboard. */
  function snapshotFromTarget(
    lesson: WeekLesson,
    target: GridMoveTarget
  ): DragSnapshot {
    const conflicts = findGridConflicts(
      {
        lessonId: lesson.id,
        studentId: lesson.studentId,
        startsAt: target.startsAt,
        durationMinutes: lesson.durationMinutes,
      },
      lessonCards,
      eventCards
    );

    return {
      lesson,
      target,
      targetDate: target.date,
      targetTime: target.time,
      conflicts,
      conflictMessage: conflictMessageFor(lesson, target, conflicts),
    };
  }

  /**
   * Map a pointer position to a move target plus its conflicts: day column
   * from the grid rect, wall minute from y (snapped to the grid), converted
   * to an elapsed offset for that date and clamped to the visible range.
   */
  function buildDragSnapshot(
    clientX: number,
    clientY: number,
    lesson: WeekLesson
  ): DragSnapshot | null {
    const container = daysRef.current;
    if (!container) return null;
    if (
      !Number.isInteger(lesson.durationMinutes) ||
      lesson.durationMinutes <= 0
    ) {
      return null;
    }

    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const daySpan = rect.width / 7;
    // Below md the grid renders one full-width day, so the strip's selected
    // day IS the target day. Deriving it from clientX would read the six
    // hidden columns and silently move a same-day tap onto another weekday.
    const dayIndex = isMobileViewport()
      ? selectedDay
      : Math.max(
          0,
          Math.min(6, Math.floor((clientX - rect.left) / daySpan))
        );

    const rawWallMinutes =
      range.startMinutes + (clientY - rect.top) / GRID_PIXELS_PER_MINUTE;
    const snappedWallMinutes = Math.max(
      0,
      Math.min(24 * 60 - 1, snapToGrid(rawWallMinutes))
    );
    const offsetMinutes = localTimeToOffsetMinutes(
      addDays(weekStart, dayIndex),
      minutesToTime(snappedWallMinutes),
      timezone
    );
    return snapshotFromTarget(
      lesson,
      buildTargetFromOffset(dayIndex, offsetMinutes, lesson)
    );
  }

  /**
   * Park the initial viewport on real content instead of the 08:00 gutter.
   * Runs only when the visible week or mobile day changes; optimistic moves
   * and refreshes must not yank the user's scroll position later.
   */
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const visibleDates = isMobileViewport()
      ? [days[selectedDay]]
      : days;
    const anchor = pickGridScrollAnchorMinutes({
      segments: cardSegments,
      dates: visibleDates,
      today,
      nowMinutes: wallMinutesNow(timezone),
      rangeStartMinutes: range.startMinutes,
      rangeEndMinutes: range.endMinutes,
    });
    const applyAnchor = () => {
      if (isMobileViewport()) {
        // Below md the grid expands to full height and the page scrolls;
        // this element never scrolls, so park the document on the same
        // anchor the desktop scroller would reveal.
        const anchorTop =
          anchor === null
            ? 0
            : gridScrollTopForAnchor(
                anchor,
                range.startMinutes,
                GRID_PIXELS_PER_MINUTE
              );
        const gridTop =
          element.getBoundingClientRect().top + window.scrollY;
        // Park the anchor just below the sticky day strip so the first
        // lesson is not hidden behind it.
        const strip =
          gridRef.current?.querySelector<HTMLElement>(
            '[data-testid="mobile-day-strip"]'
          );
        const stripHeight = strip?.offsetHeight ?? 0;
        // A fixed 8px clearance keeps the anchor row clear of the strip
        // without chasing its rect (the page header re-reveals as you scroll
        // up, so a measured correction would feedback-loop).
        window.scrollTo(
          0,
          Math.max(0, gridTop + anchorTop - stripHeight - 8)
        );
        return;
      }
      if (anchor === null) {
        element.scrollTop = 0;
      } else {
        const maxScrollTop = Math.max(
          0,
          element.scrollHeight - element.clientHeight
        );
        element.scrollTop = Math.min(
          maxScrollTop,
          gridScrollTopForAnchor(
            anchor,
            range.startMinutes,
            GRID_PIXELS_PER_MINUTE
          )
        );
      }
    };

    // The first layout pass can measure before the scroll body has its final
    // height (web font / sticky header settle). Apply again over the next two
    // frames so the anchor cannot clamp against a still-short scroller.
    applyAnchor();
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      applyAnchor();
      secondFrame = requestAnimationFrame(applyAnchor);
    });
    // The scroller can still be short when the first paint lands (sticky
    // header/font metrics), then grow after the browser has clamped the
    // assignment. One deferred pass after layout is the reliable settle.
    // scrollReady marks that last pass: until then the parking can still
    // move the scroll position (tests wait on it before measuring).
    element.dataset.scrollReady = "false";
    const settleTimer = window.setTimeout(() => {
      applyAnchor();
      element.dataset.scrollReady = "true";
    }, 120);
    return () => {
      cancelAnimationFrame(firstFrame);
      if (secondFrame) cancelAnimationFrame(secondFrame);
      window.clearTimeout(settleTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart, selectedDay]);

  /**
   * Keep focus on the Move-mode root while the mode is active; refocus only
   * when a target change finds focus elsewhere (for example after a tap).
   */
  useLayoutEffect(() => {
    if (!moveMode) return;
    if (document.activeElement !== gridRef.current) {
      gridRef.current?.focus();
    }
  }, [moveMode]);

  /**
   * A move-mode save re-keys the lesson card, unmounting the origin Move
   * control. Focus the moved card on the commit that renders it instead of
   * dropping focus to the document.
   */
  useLayoutEffect(() => {
    const pendingLessonId = pendingMoveFocusRef.current;
    if (!pendingLessonId) return;
    const card = gridRef.current?.querySelector<HTMLButtonElement>(
      `[data-grid-card-kind="lesson"][data-lesson-id="${pendingLessonId}"]`
    );
    if (!card) return;
    pendingMoveFocusRef.current = null;
    card.focus();
  });

  /**
   * Move mode owns the keyboard on the root: a Tab step onto any descendant
   * (lesson card, event link, Move control) is pulled straight back to the
   * grid so arrow keys and Escape keep reaching handleMoveModeKeyDown. The
   * guard keeps focus where an exit path deliberately places it, and the
   * handler detaches entirely once the mode closes — no focus trap outside
   * move mode.
   */
  function handleMoveModeFocusCapture(event: ReactFocusEvent<HTMLDivElement>) {
    if (!moveMode || event.target === event.currentTarget) return;
    if (restoringMoveFocusRef.current) return;
    gridRef.current?.focus();
  }

  /**
   * Close Move mode when focus genuinely leaves the grid. Descendant focus
   * transitions (including the exit focus restoration to the origin Move
   * button) remain contained by the root and keep the mode armed.
   */
  function handleMoveModeBlur(event: ReactFocusEvent<HTMLDivElement>) {
    if (!moveMode) return;
    const nextTarget = event.relatedTarget;
    if (
      nextTarget instanceof Node &&
      gridRef.current?.contains(nextTarget)
    ) {
      return;
    }
    setMoveMode(null);
  }

  /**
   * Keyboard select-then-place. Only handles keys that target the root
   * itself, so a focused child button never triggers a duplicate move.
   */
  function handleMoveModeKeyDown(
    event: ReactKeyboardEvent<HTMLDivElement>
  ): void {
    if (!moveMode || event.target !== event.currentTarget) return;
    const { lesson, dayIndex, startOffsetMinutes } = moveMode;

    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const nextDayIndex = Math.max(
        0,
        Math.min(6, dayIndex + (event.key === "ArrowRight" ? 1 : -1))
      );
      if (nextDayIndex !== dayIndex) {
        setMoveMode({ ...moveMode, dayIndex: nextDayIndex });
        // On a phone only one column is on screen; follow the destination so
        // the preview being chosen stays visible.
        if (isMobileViewport()) setSelectedDay(nextDayIndex);
      }
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (
        !Number.isInteger(lesson.durationMinutes) ||
        lesson.durationMinutes <= 0
      ) {
        return;
      }
      const nextOffset = clampGridStart(
        startOffsetMinutes + (event.key === "ArrowDown" ? 15 : -15),
        lesson.durationMinutes,
        visibleOffsetRangeForDate(addDays(weekStart, dayIndex))
      );
      if (nextOffset !== startOffsetMinutes) {
        setMoveMode({ ...moveMode, startOffsetMinutes: nextOffset });
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const snapshot = moveModeSnapshot;
      if (!snapshot) return;
      if (snapshot.conflictMessage) {
        // Blocked: report it and keep the mode so the target can be changed.
        onConflict(snapshot.conflictMessage, "error");
        return;
      }
      setMoveMode(null);
      pendingMoveFocusRef.current = snapshot.lesson.id;
      void onMove(snapshot.lesson, snapshot.target);
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      cancelMoveMode();
    }
  }

  /** Leave Move mode and hand focus back to the originating Move control. */
  function cancelMoveMode(): void {
    if (!moveMode) return;
    setMoveMode(null);
    restoringMoveFocusRef.current = true;
    moveOriginRef.current?.focus();
    restoringMoveFocusRef.current = false;
  }

  /**
   * Tap-to-place: clicking empty grid space while Move mode is active builds
   * the same snapshot a pointer drag would and commits (or reports conflict).
   */
  function handleDayColumnClick(event: ReactMouseEvent<HTMLDivElement>): void {
    if (!moveMode) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest("[data-grid-card-kind], button, a")
    ) {
      // Lesson cards, event links, and Move controls handle their own clicks.
      return;
    }
    const snapshot = buildDragSnapshot(
      event.clientX,
      event.clientY,
      moveMode.lesson
    );
    if (!snapshot) return;
    if (snapshot.conflictMessage) {
      onConflict(snapshot.conflictMessage, "error");
      // The click blurred the root; restore keyboard control of the mode.
      gridRef.current?.focus();
      return;
    }
    setMoveMode(null);
    pendingMoveFocusRef.current = snapshot.lesson.id;
    void onMove(snapshot.lesson, snapshot.target);
  }

  function clearDragSession(session: DragSession): void {
    if (dragRef.current === session) {
      dragRef.current = null;
    }
    setDragPreview(null);
    session.button.style.touchAction = "";
    setGrabbingCursor(false);
    if (session.button.hasPointerCapture(session.pointerId)) {
      session.button.releasePointerCapture(session.pointerId);
    }
  }

  function handleLessonPointerDown(
    event: ReactPointerEvent<HTMLButtonElement>,
    lesson: WeekLesson,
    fromHandle = false
  ): void {
    if (disabled || moveMode || lesson.attendance?.status) return;
    if (event.button !== 0) return;
    // The grip handle is a dedicated drag affordance, so fingers may drag it
    // (it carries touch-action: none). The card body stays scrollable by touch.
    if (event.pointerType === "touch" && !fromHandle) {
      // A pen may have left touch-action off on this card; let fingers scroll it again.
      event.currentTarget.style.touchAction = "";
      return;
    }
    if (dragRef.current) return;

    if (event.pointerType === "pen") {
      // Set before the first pointermove so the UA pan gesture sees it.
      event.currentTarget.style.touchAction = "none";
    }

    didDragRef.current = false;
    setDragPreview(null);
    const session: DragSession = {
      pointerId: event.pointerId,
      button: event.currentTarget,
      lesson,
      originX: event.clientX,
      originY: event.clientY,
      dragging: false,
      snapshot: null,
    };
    dragRef.current = session;
    try {
      session.button.setPointerCapture(event.pointerId);
    } catch {
      // Capture is best-effort; without it drags degrade to in-card tracking.
    }
  }

  function handleLessonPointerMove(
    event: ReactPointerEvent<HTMLButtonElement>
  ): void {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    if (!session.dragging) {
      const moved = Math.hypot(
        event.clientX - session.originX,
        event.clientY - session.originY
      );
      if (moved < DRAG_THRESHOLD_PX) return;
      session.dragging = true;
      didDragRef.current = true;
      setGrabbingCursor(true);
    }

    const snapshot = buildDragSnapshot(
      event.clientX,
      event.clientY,
      session.lesson
    );
    session.snapshot = snapshot;
    setDragPreview(snapshot);
  }

  function handleLessonPointerUp(
    event: ReactPointerEvent<HTMLButtonElement>
  ): void {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    const { dragging, snapshot, lesson } = session;
    clearDragSession(session);
    if (!dragging || !snapshot) return;

    if (snapshot.conflictMessage) {
      onConflict(snapshot.conflictMessage, "error");
      return;
    }
    void onMove(lesson, snapshot.target);
  }

  function handleLessonPointerCancel(
    event: ReactPointerEvent<HTMLButtonElement>
  ): void {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    clearDragSession(session);
  }

  const dragAnnouncement = activePreview
    ? (activePreview.conflictMessage ??
      `Move ${activePreview.lesson.studentName} to ${activePreview.targetDate} ${activePreview.targetTime}`)
    : "";

  return (
    <div
      ref={gridRef}
      data-testid={moveMode ? "move-mode" : "calendar-view"}
      data-range-start-minutes={range.startMinutes}
      data-pixels-per-minute={GRID_PIXELS_PER_MINUTE}
      aria-busy={disabled || undefined}
      className="w-full min-w-0 max-w-full overflow-x-visible md:overflow-x-auto"
      {...(moveMode
        ? {
            tabIndex: 0,
            role: "group" as const,
            "aria-label": "Move lesson destination",
          }
        : {})}
      onKeyDown={moveMode ? handleMoveModeKeyDown : undefined}
      onFocusCapture={moveMode ? handleMoveModeFocusCapture : undefined}
      onBlur={moveMode ? handleMoveModeBlur : undefined}
    >
      {moveMode && (
        <div
          data-move-banner="true"
          data-testid="move-banner"
          className="mb-2 flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2"
        >
          <p
            role="status"
            aria-live="polite"
            className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
          >
            Moving {moveMode.lesson.studentName}
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onMouseDown={(event) => event.preventDefault()}
            onClick={cancelMoveMode}
          >
            Cancel
          </Button>
        </div>
      )}
      <div
        data-testid="mobile-day-strip"
        role="group"
        aria-label="Choose day"
        className="sticky top-0 z-30 grid grid-cols-7 gap-1 bg-background pb-2 md:hidden"
      >
        {days.map((date, index) => {
          const dayLessonIds = lessonIdsByDate.get(date) ?? [];
          const isSelected = index === selectedDay;
          const isToday = date === today;
          return (
            <button
              key={date}
              type="button"
              aria-pressed={isSelected}
              aria-label={`${DAY_LABELS[index]} ${fmtDate(date)}${
                dayLessonIds.length
                  ? `, ${dayLessonIds.length} lesson${
                      dayLessonIds.length === 1 ? "" : "s"
                    }`
                  : ""
              }`}
              data-day-index={index}
              data-selected={isSelected}
              onClick={() => setSelectedDay(index)}
              className={`flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border px-1 py-1.5 transition-colors ${
                isSelected
                  ? "border-primary bg-primary text-primary-contrast"
                  : isToday
                    ? "border-primary/50 bg-primary/5 text-primary"
                    : "border-border bg-surface text-foreground hover:bg-surface-dim"
              }`}
            >
              <span className="text-xs font-semibold">{DAY_LABELS[index]}</span>
              <span
                className={`text-xs ${isSelected ? "" : isToday ? "" : "text-muted"}`}
              >
                {Number(date.slice(8))}
              </span>
              <span className="flex h-1.5 items-center gap-0.5" aria-hidden>
                {dayLessonIds.slice(0, 3).map((lessonId) => (
                  <span
                    key={lessonId}
                    className={`h-1 w-1 rounded-full ${
                      isSelected ? "bg-primary-contrast" : "bg-primary"
                    }`}
                  />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <div
        ref={scrollRef}
        data-testid="week-grid-scroll"
        className="max-h-none md:max-h-[70vh] md:min-w-[980px] md:overflow-y-auto"
      >
        <div className="z-30 hidden grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-border bg-surface md:sticky md:top-0 md:grid">
          <div className="border-r border-border" />
          {days.map((date, index) => (
            <div
              key={date}
              className={`border-r border-border px-2 py-2 text-center last:border-r-0 ${
                date === today ? "bg-primary/5 text-primary" : "text-foreground"
              }`}
            >
              <div className="text-xs font-semibold">{DAY_LABELS[index]}</div>
              <div className="text-xs text-muted">{fmtDate(date)}</div>
            </div>
          ))}
        </div>

        <div
          className="relative grid grid-cols-[56px_minmax(0,1fr)] md:grid-cols-[56px_repeat(7,minmax(0,1fr))]"
          style={{ height: bodyHeight }}
        >
          <div
            data-testid="grid-time-column"
            className="relative border-r border-border bg-surface"
          >
            {hourLabels.map((minutes) => (
              <span
                key={minutes}
                data-time-label={minutes}
                className="absolute right-2 text-xs text-muted"
                style={{
                  // Hang every label just under its hour line so the first row
                  // never gets its top shaved by the sticky day strip, and the
                  // label reads as naming the hour band below the rule.
                  top:
                    (minutes - range.startMinutes) * GRID_PIXELS_PER_MINUTE +
                    4,
                }}
              >
                {minutesToHourLabel(minutes)}
              </span>
            ))}
          </div>

          <div
            ref={daysRef}
            data-grid-days="true"
            className="relative grid col-span-1 h-full min-w-0 grid-cols-1 md:col-span-7 md:grid-cols-7"
          >
            {hourLabels.map((minutes) => (
              <div
                key={minutes}
                className="pointer-events-none absolute inset-x-0 z-0 border-t border-border/60"
                style={{
                  top: (minutes - range.startMinutes) * GRID_PIXELS_PER_MINUTE,
                }}
              />
            ))}

            {days.map((date, dayIndex) => {
              const dayCardSegments = dayCardLayouts[dayIndex];
              const isToday = date === today;

              return (
                <div
                  key={date}
                  data-grid-day={date}
                  data-day-index={dayIndex}
                  onClick={handleDayColumnClick}
                  className={`relative min-w-0 overflow-hidden border-r border-border last:border-r-0 ${
                    dayIndex === selectedDay ? "" : "hidden md:block"
                  } ${isToday ? "bg-primary/5" : ""}`}
                >
                  {dayCardSegments.map((segment) => {
                    const fold = segment.fold ?? "none";
                    const horizontalStyle = gridCardHorizontalStyle(segment);
                    const isDense = segment.laneCount > 8;

                    if (segment.item.gridCardKind === "event") {
                      const event = segment.item;
                      return (
                        <Link
                          key={`event-${event.id}-${segment.date}-${segment.startsAt}-${fold}`}
                          href={`/events/${event.id}`}
                          data-grid-card-kind="event"
                          data-grid-card-id={event.id}
                          data-grid-segment-start={segment.startsAt}
                          data-grid-fold={fold}
                          data-grid-lane={segment.lane}
                          data-grid-lane-count={segment.laneCount}
                          aria-label={eventSegmentAccessibleName({
                            title: event.title,
                            date: segment.date,
                            startsAt: segment.startsAt,
                            fold: segment.fold,
                            isContinuation: segment.isContinuation,
                            timezone,
                          })}
                          onClick={(clickEvent) => {
                            if (moveMode) {
                              // Stay in move mode: no navigation, no tap place.
                              clickEvent.preventDefault();
                              clickEvent.stopPropagation();
                              // The link takes focus; hand it back to the grid
                              // so arrow keys and Escape keep working.
                              gridRef.current?.focus();
                              return;
                            }
                            clickEvent.stopPropagation();
                          }}
                          className={
                            isDense
                              ? "absolute z-10 min-w-0 overflow-hidden rounded-sm border-0 bg-accent/20 p-0 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.15)] hover:bg-accent/30"
                              : "absolute z-10 overflow-hidden rounded-lg border border-accent/50 bg-accent/10 p-1.5 hover:border-accent"
                          }
                          style={{
                            ...gridCardStyle(segment, range.startMinutes),
                            ...horizontalStyle,
                          }}
                        >
                          {!isDense && (
                            <>
                              <div className="truncate text-xs font-semibold uppercase tracking-wide text-accent">
                                Event
                              </div>
                              <div className="truncate text-xs font-semibold">
                                {event.title}
                              </div>
                              <div className="truncate text-xs text-muted">
                                {formatLessonTime(segment.startsAt, timezone)}
                                {event.location ? ` · ${event.location}` : ""}
                              </div>
                            </>
                          )}
                        </Link>
                      );
                    }

                    const lesson = segment.item;
                    const status = lesson.attendance?.status ?? null;
                    // A 30-minute card is ~45px tall, which fits the name and
                    // time rows but not a note row or the bottom status badge.
                    // Short cards get a compact status chip in the name row
                    // instead, so nothing overlaps the time text.
                    const cardHeight =
                      (segment.endWallMinutes - segment.startWallMinutes) *
                      GRID_PIXELS_PER_MINUTE;
                    const compactStatus = status !== null && cardHeight < 76;
                    const showNote =
                      Boolean(lesson.note) &&
                      cardHeight >= (status ? 76 : 60);

                    return (
                      <div
                        key={`lesson-${lesson.id}-${segment.date}-${segment.startsAt}-${fold}`}
                        className={`group absolute z-20 min-w-0 ${
                          isDense ? "overflow-hidden " : ""
                        }${
                          activePreview?.lesson.id === lesson.id
                            ? "opacity-50"
                            : ""
                        }`}
                        style={{
                          ...gridCardStyle(segment, range.startMinutes),
                          ...horizontalStyle,
                        }}
                      >
                        <button
                          type="button"
                          aria-label={lessonSegmentAccessibleName({
                            studentName: lesson.studentName,
                            date: segment.date,
                            startsAt: segment.startsAt,
                            durationMinutes: lesson.durationMinutes,
                            fold: segment.fold,
                            isContinuation: segment.isContinuation,
                            timezone,
                          })}
                          data-lesson-id={lesson.id}
                          data-grid-card-kind="lesson"
                          data-grid-card-id={lesson.id}
                          data-grid-segment-start={segment.startsAt}
                          data-grid-fold={fold}
                          data-grid-lane={segment.lane}
                          data-grid-lane-count={segment.laneCount}
                          data-date={segment.date}
                          data-time={localTimeInput(segment.startsAt, timezone)}
                          onPointerDown={(event) =>
                            handleLessonPointerDown(event, lesson)
                          }
                          onPointerMove={handleLessonPointerMove}
                          onPointerUp={handleLessonPointerUp}
                          onPointerCancel={handleLessonPointerCancel}
                          onClick={(clickEvent) => {
                            if (moveMode) {
                              // A card tap never opens the modal in move mode.
                              clickEvent.stopPropagation();
                              // The card takes focus; hand it back to the grid
                              // so arrow keys and Escape keep working.
                              gridRef.current?.focus();
                              return;
                            }
                            if (didDragRef.current) {
                              didDragRef.current = false;
                              return;
                            }
                            onOpenLesson(lesson);
                          }}
                          className={
                            isDense
                              ? "h-full w-full min-w-0 cursor-pointer overflow-hidden rounded-sm border-0 bg-background p-0 text-left shadow-[inset_0_0_0_1px_rgba(0,0,0,0.15)] hover:bg-primary/5"
                              : `h-full w-full overflow-hidden rounded-lg border border-border bg-background p-1.5 pr-10 text-left cursor-pointer hover:border-primary/50 ${
                                  status && !compactStatus ? "pb-5" : ""
                                }`
                          }
                          style={{ boxSizing: "border-box" }}
                        >
                          {!isDense && (
                            <>
                              <div className="flex items-baseline justify-between gap-1 text-xs font-semibold">
                                <span className="truncate">
                                  {lesson.studentName}
                                  {lesson.isMakeup && (
                                    <span className="text-primary font-normal">
                                      {" · make-up"}
                                    </span>
                                  )}
                                </span>
                                {lesson.rescheduledFromDate && (
                                  <span
                                    data-testid="lesson-card-moved-from"
                                    className="shrink-0 font-normal text-primary"
                                    title={`Moved from ${fmtDate(
                                      lesson.rescheduledFromDate
                                    )}`}
                                  >
                                    ↪{" "}
                                    {fmtDate(lesson.rescheduledFromDate)}
                                  </span>
                                )}
                                {status && compactStatus && (
                                  <span
                                    data-testid="lesson-card-status"
                                    className={`shrink-0 rounded px-1 text-[10px] font-normal leading-4 ${STATUS_STYLES[status]}`}
                                  >
                                    {ATTENDANCE_LABELS[status]}
                                  </span>
                                )}
                              </div>
                              <div
                                data-testid="lesson-card-time"
                                className="truncate text-xs text-muted"
                              >
                                {formatLessonTime(segment.startsAt, timezone)} ·{" "}
                                {lesson.durationMinutes}m
                                {lesson.isHomeVisit ? " · home" : ""}
                              </div>
                              {showNote &&
                                (lesson.note!.body.trim() ||
                                  lesson.note!.privateBody.trim()) && (
                                  <div className="truncate text-xs text-muted">
                                    📝 note
                                    {lesson.note!.sharedWithParent
                                      ? " · family"
                                      : " · private"}
                                  </div>
                                )}
                              {status && !compactStatus && (
                                <div
                                  className={`absolute bottom-1 left-1.5 inline-block rounded px-1.5 py-0.5 text-xs ${STATUS_STYLES[status]}`}
                                >
                                  {ATTENDANCE_LABELS[status]}
                                </div>
                              )}
                            </>
                          )}
                        </button>

                        {!isDense && !segment.isContinuation && (
                          <button
                            type="button"
                            aria-label={`Move ${lesson.studentName}`}
                            title="Drag to move, or click to pick a new time"
                            disabled={disabled}
                            onPointerDown={(event) =>
                              handleLessonPointerDown(event, lesson, true)
                            }
                            onPointerMove={handleLessonPointerMove}
                            onPointerUp={handleLessonPointerUp}
                            onPointerCancel={handleLessonPointerCancel}
                            onClick={(event) => {
                              // A finished drag from the handle must not also
                              // open keyboard move mode.
                              if (didDragRef.current) {
                                didDragRef.current = false;
                                return;
                              }
                              moveOriginRef.current = event.currentTarget;
                              setMoveMode({
                                lesson,
                                dayIndex,
                                startOffsetMinutes: localTimeToOffsetMinutes(
                                  segment.date,
                                  localTimeInput(segment.startsAt, timezone),
                                  timezone
                                ),
                              });
                            }}
                            className={`absolute right-1.5 top-1/2 -translate-y-1/2 z-30 flex h-7 w-7 touch-none select-none items-center justify-center ${
                              // Attended lessons can't be dragged; a tap still
                              // opens move mode, which explains why.
                              lesson.attendance?.status
                                ? "cursor-pointer"
                                : "cursor-grab active:cursor-grabbing"
                            } rounded-lg text-muted transition-colors after:absolute after:inset-x-0 after:-inset-y-2 after:content-[''] hover:bg-primary/15 hover:text-primary focus-visible:bg-primary/15 focus-visible:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50`}
                          >
                            <GripIcon />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {activePreview && previewDayLayouts[dayIndex].length > 0 && (
                    <div
                      data-testid={
                        date === activePreview.targetDate
                          ? "drag-preview"
                          : "drag-preview-continuation"
                      }
                      data-conflict={
                        activePreview.conflictMessage ? "true" : "false"
                      }
                      data-target-date={
                        date === activePreview.targetDate
                          ? activePreview.targetDate
                          : undefined
                      }
                      data-target-time={
                        date === activePreview.targetDate
                          ? activePreview.targetTime
                          : undefined
                      }
                      className="pointer-events-none absolute inset-0 z-40"
                    >
                      {previewDayLayouts[dayIndex].map((segment) => {
                        const fold = segment.fold ?? "none";
                        return (
                          <div
                            key={`preview-${segment.item.id}-${segment.date}-${segment.startsAt}-${fold}`}
                            data-drag-preview-segment="true"
                            data-preview-segment-start={segment.startsAt}
                            data-preview-segment-fold={fold}
                            aria-hidden="true"
                            className={`absolute min-w-0 overflow-hidden rounded-lg border px-1.5 py-1 text-xs font-semibold ${
                              activePreview.conflictMessage
                                ? "border-error bg-error/10 text-error"
                                : "border-success bg-success/10 text-success"
                            }`}
                            style={{
                              ...gridCardStyle(segment, range.startMinutes),
                              ...gridCardHorizontalStyle(segment),
                            }}
                          >
                            <span className="block truncate">
                              {segment.item.studentName} ·{" "}
                              {formatLessonTime(segment.startsAt, timezone)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="sr-only" aria-live="polite">
        {dragAnnouncement}
      </div>
    </div>
  );
}

/** Card used to render the segmented preview for a drag/Move-mode target. */
function previewCardFromSnapshot(snapshot: DragSnapshot): LessonCardInput {
  const startsAtMs = Date.parse(snapshot.target.startsAt);
  return {
    ...snapshot.lesson,
    startsAt: snapshot.target.startsAt,
    lessonDate: snapshot.targetDate,
    endsAt: new Date(
      startsAtMs + snapshot.target.durationMinutes * 60_000
    ).toISOString(),
    gridCardKind: "lesson",
  };
}

function GripIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="5" cy="2.5" r="1.4" />
      <circle cx="11" cy="2.5" r="1.4" />
      <circle cx="5" cy="8" r="1.4" />
      <circle cx="11" cy="8" r="1.4" />
      <circle cx="5" cy="13.5" r="1.4" />
      <circle cx="11" cy="13.5" r="1.4" />
    </svg>
  );
}

function fmtDate(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${month}/${day}`;
}
