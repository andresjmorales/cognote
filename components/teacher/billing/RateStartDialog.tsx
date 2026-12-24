"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatCalendarDate, formatMoney } from "@/lib/billing";
import { summarizeRateImpact, type RateImpactLesson } from "@/lib/rate-history";
import { addDays, isDateString } from "@/lib/schedule";

export interface RateImpact {
  /** YYYY-MM-DD, studio-local. */
  today: string;
  lessons: RateImpactLesson[];
}

/**
 * Which past lessons would a new rate reach? Ask before saving, so the choice
 * is only offered when there is one. Throws with a message to show.
 */
export async function fetchRateImpact(
  change: Record<string, unknown>
): Promise<RateImpact> {
  const res = await fetch("/api/billing/rate-impact", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Couldn't check past lessons");
  return data as RateImpact;
}

function lessonCount(count: number): string {
  return `${count} lesson${count === 1 ? "" : "s"}`;
}

/** "From today, or from an earlier date?" for a rate about to be saved. */
export function RateStartDialog({
  impact,
  currency,
  busy,
  error,
  onSave,
  onCancel,
}: {
  impact: RateImpact;
  currency: string;
  busy: boolean;
  error: string | null;
  /** The earlier start date, or null to start today. */
  onSave: (from: string | null) => void;
  onCancel: () => void;
}) {
  const { today, lessons } = impact;
  const [backdate, setBackdate] = useState(false);
  const [from, setFrom] = useState(lessons[0]?.lessonDate ?? today);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const validFrom = isDateString(from) && from < today;
  const reach = summarizeRateImpact(lessons, validFrom ? from : today);
  const withoutRate = lessons.filter(
    (lesson) => lesson.state === "ready" && lesson.beforeCents === null
  ).length;

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/50 border-0 cursor-default"
        aria-label="Cancel"
        onClick={onCancel}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rate-start-title"
        className="relative z-10 w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl border border-border bg-surface shadow-xl p-5 space-y-4 text-sm"
      >
        <h2 id="rate-start-title" className="text-base font-semibold">
          When does the new rate start?
        </h2>

        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="rate-start"
            className="mt-1"
            checked={!backdate}
            onChange={() => setBackdate(false)}
            autoFocus
          />
          <span>
            <span className="font-medium">Today</span>
            <span className="block text-muted">
              Lessons before today keep the rate they had.
              {withoutRate > 0 &&
                ` ${lessonCount(withoutRate)} had no rate, so ${
                  withoutRate === 1 ? "it stays" : "they stay"
                } at ${formatMoney(0, currency)}.`}
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="rate-start"
            className="mt-1"
            checked={backdate}
            onChange={() => setBackdate(true)}
          />
          <span>
            <span className="font-medium">An earlier date</span>
            <span className="block text-muted">
              Also changes past lessons from that date that aren&apos;t on a sent
              or paid invoice.
            </span>
          </span>
        </label>

        {backdate && (
          <div className="ml-6 space-y-2">
            <input
              type="date"
              aria-label="New rate starts on"
              value={from}
              max={addDays(today, -1)}
              onChange={(e) => setFrom(e.target.value)}
              className="px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm"
            />
            {validFrom ? (
              <ul className="text-xs text-muted space-y-1" aria-live="polite">
                <li>
                  {reach.readyCount > 0 ? (
                    <>
                      {lessonCount(reach.readyCount)} ready to invoice:{" "}
                      {formatMoney(reach.beforeCents, currency)} →{" "}
                      <span className="font-medium text-foreground">
                        {formatMoney(reach.afterCents, currency)}
                      </span>
                    </>
                  ) : (
                    "No lessons ready to invoice change price."
                  )}
                </li>
                {reach.draftCount > 0 && (
                  <li>
                    {lessonCount(reach.draftCount)} on a draft invoice.
                    Regenerate the draft to use the new rate.
                  </li>
                )}
                {reach.waitingCount > 0 && (
                  <li>
                    {lessonCount(reach.waitingCount)} with no attendance or no
                    family will use the new rate once billable.
                  </li>
                )}
              </ul>
            ) : (
              <p className="text-xs text-error">Choose a date before today.</p>
            )}
            {validFrom && reach.readyCount > 0 && (
              <details className="text-xs text-muted">
                <summary className="cursor-pointer">Show lessons</summary>
                <ul className="mt-1 max-h-40 overflow-y-auto space-y-0.5">
                  {lessons
                    .filter((l) => l.state === "ready" && l.lessonDate >= from)
                    .map((l) => (
                      <li key={l.lessonId}>
                        {formatCalendarDate(l.lessonDate)} · {l.studentName}:{" "}
                        {l.beforeCents === null
                          ? "no rate"
                          : formatMoney(l.beforeCents, currency)}{" "}
                        →{" "}
                        {l.afterCents === null
                          ? "no rate"
                          : formatMoney(l.afterCents, currency)}
                      </li>
                    ))}
                </ul>
              </details>
            )}
          </div>
        )}

        {error && <p className="text-error text-xs">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => onSave(backdate ? from : null)}
            disabled={busy || (backdate && !validFrom)}
          >
            {busy ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}
