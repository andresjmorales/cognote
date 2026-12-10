"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

const SLIDE_MS = 240;
const SLIDE_EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** Give up on the pending look if a navigation never lands (aborted, offline). */
const PENDING_TIMEOUT_MS = 10_000;

/**
 * Visible feedback for moving between weeks. Each week is a server round
 * trip, so a click acknowledges at once: the week label switches to the
 * target week and the old week dims. When the new week's data lands, it
 * slides in from the side it came from. Only transform and opacity animate
 * (via the Web Animations API, so nothing remounts and the grid keeps its
 * scroll position and drag state), and motion is skipped for users who
 * prefer reduced motion.
 *
 * Arrivals that did not start from a click here (Undo, moving a lesson to
 * another week, browser back/forward) slide in the same way.
 */
export function useWeekTransition(weekStart: string) {
  const [pendingWeek, setPendingWeek] = useState<string | null>(null);
  // Adjust state while rendering when the week arrives, so a stale target
  // can never come back as pending on a later visit to the same week.
  const [arrivedWeek, setArrivedWeek] = useState(weekStart);
  if (arrivedWeek !== weekStart) {
    setArrivedWeek(weekStart);
    setPendingWeek(null);
  }

  const isPending = pendingWeek !== null && pendingWeek !== weekStart;
  const shownWeek = isPending ? pendingWeek : weekStart;

  const clipRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const lastBodyWeek = useRef(weekStart);
  const lastLabelWeek = useRef(shownWeek);
  const clipToken = useRef(0);
  const pendingTimer = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    const previous = lastLabelWeek.current;
    lastLabelWeek.current = shownWeek;
    if (previous === shownWeek) return;
    slideIn(labelRef.current, shownWeek > previous ? 1 : -1, 12);
  }, [shownWeek]);

  useLayoutEffect(() => {
    const previous = lastBodyWeek.current;
    lastBodyWeek.current = weekStart;
    if (previous === weekStart) return;
    window.clearTimeout(pendingTimer.current);
    const clip = clipRef.current;
    const animation = slideIn(bodyRef.current, weekStart > previous ? 1 : -1, 32);
    if (!clip || !animation) return;
    // Clip only while sliding: the offset would otherwise flash a
    // horizontal scrollbar, and a permanent clip could cut off popovers.
    const token = ++clipToken.current;
    clip.style.overflowX = "clip";
    const unclip = () => {
      if (clipToken.current === token) clip.style.overflowX = "";
    };
    animation.finished.then(unclip, unclip);
  }, [weekStart]);

  useEffect(() => () => window.clearTimeout(pendingTimer.current), []);

  /** onClick for a link to another week: plain clicks only, not new-tab ones. */
  function navigateTo(target: string) {
    return (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      window.clearTimeout(pendingTimer.current);
      if (target === weekStart) {
        setPendingWeek(null);
        return;
      }
      setPendingWeek(target);
      pendingTimer.current = window.setTimeout(
        () => setPendingWeek(null),
        PENDING_TIMEOUT_MS
      );
    };
  }

  return { shownWeek, isPending, navigateTo, clipRef, bodyRef, labelRef };
}

function slideIn(
  el: HTMLElement | null,
  direction: 1 | -1,
  distancePx: number
): Animation | null {
  if (!el || typeof el.animate !== "function") return null;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return null;
  for (const running of el.getAnimations()) running.cancel();
  return el.animate(
    [
      { transform: `translateX(${direction * distancePx}px)`, opacity: 0 },
      { transform: "translateX(0)", opacity: 1 },
    ],
    { duration: SLIDE_MS, easing: SLIDE_EASING }
  );
}
