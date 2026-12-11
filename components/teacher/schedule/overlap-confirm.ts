"use client";

import { useCallback } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  describeOverlaps,
  hasOverlaps,
  type OverlapConflicts,
} from "@/lib/schedule-overlap";

export type OverlapPrompt = (conflicts: OverlapConflicts) => Promise<boolean>;

/** "This overlaps Maya (Mon, Dec 14 4:00 PM). Schedule it anyway?" */
export function useOverlapPrompt(timeZone: string): OverlapPrompt {
  const confirm = useConfirm();
  return useCallback(
    (conflicts: OverlapConflicts) =>
      confirm({
        title: "Overlapping time",
        message: `This overlaps ${describeOverlaps(conflicts, timeZone)}. Schedule it anyway?`,
        confirmLabel: "Schedule anyway",
        cancelLabel: "Pick another time",
      }),
    [confirm, timeZone]
  );
}

export type OverlapAwareResult =
  | { cancelled: true }
  | { cancelled: false; res: Response; data: Record<string, unknown> };

/**
 * Send a scheduling write with the shared overlap flow: ask the server to
 * refuse overlaps ("block"); if it does, ask the teacher and, when they
 * agree, resend allowing the overlap ("warn"). Network errors throw.
 */
export async function sendWithOverlapCheck(
  url: string,
  method: "POST" | "PUT",
  body: Record<string, unknown>,
  askToOverlap: OverlapPrompt
): Promise<OverlapAwareResult> {
  const send = async (conflictPolicy: "block" | "warn") => {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, conflictPolicy }),
    });
    const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<
      string,
      unknown
    >;
    return { res, data };
  };

  const first = await send("block");
  const conflicts = first.data.conflicts as OverlapConflicts | undefined;
  if (first.res.status !== 409 || !hasOverlaps(conflicts)) {
    return { cancelled: false, ...first };
  }
  if (!(await askToOverlap(conflicts!))) return { cancelled: true };
  return { cancelled: false, ...(await send("warn")) };
}
