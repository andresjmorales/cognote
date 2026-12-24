"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatCalendarDate, formatMoney } from "@/lib/billing";
import { startOfWeek } from "@/lib/schedule";
import type { NoFamilyStudentLessons } from "@/lib/server/billing";
import type { UnmarkedLesson } from "@/lib/server/unmarked-lessons";

const inputClass =
  "px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm";

interface PreviewDraft {
  guardianId: string;
  familyName: string;
  subtotalCents: number;
  missingRateCount: number;
  creditedLessonCount: number;
  existingInvoice: "draft" | "sent" | null;
  items: { description: string; amountCents: number; missingRate: boolean }[];
}

export function GenerateInvoicesModal({
  defaultStart,
  defaultEnd,
  currency,
  onClose,
}: {
  defaultStart: string;
  defaultEnd: string;
  currency: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [periodStart, setPeriodStart] = useState(defaultStart);
  const [periodEnd, setPeriodEnd] = useState(defaultEnd);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    drafts: PreviewDraft[];
    totalCents: number;
    skippedAlreadyInvoiced: number;
    noFamilyLessons: NoFamilyStudentLessons[];
    unmarkedLessons: UnmarkedLesson[];
    creditsToUse: number;
  } | null>(null);

  async function runPreview() {
    if (periodEnd < periodStart) {
      setError("End date must be on or after the start date");
      return;
    }
    setBusy(true);
    setError(null);
    setPreview(null);
    const res = await fetch("/api/billing/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ periodStart, periodEnd, commit: false }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Preview failed");
      return;
    }
    setPreview({
      drafts: data.drafts,
      totalCents: data.totalCents,
      skippedAlreadyInvoiced: data.skippedAlreadyInvoiced ?? 0,
      noFamilyLessons: data.noFamilyLessons ?? [],
      unmarkedLessons: data.unmarkedLessons ?? [],
      creditsToUse: data.creditsToUse ?? 0,
    });
  }

  async function commit() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/billing/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ periodStart, periodEnd, commit: true }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Failed to create invoices");
      return;
    }
    if (data.notInvoiced?.length > 0) {
      const names = (preview?.drafts ?? [])
        .filter((d) => data.notInvoiced.includes(d.guardianId))
        .map((d) => d.familyName);
      setPreview(null);
      setError(
        `The other invoices were saved, but not ${names.join(", ")}: those days already have a sent invoice. Add the lessons by hand to another draft.`
      );
      router.refresh();
      return;
    }
    onClose();
    router.refresh();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-4">
      <Card className="w-full max-w-lg max-h-[90vh] overflow-y-auto" padding="lg">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">Generate invoices</h2>
          <button
            onClick={onClose}
            className="text-muted hover:text-foreground text-sm cursor-pointer"
          >
            Close
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 mb-4">
          <label className="text-sm">
            <span className="block text-xs font-semibold text-muted mb-1">
              From
            </span>
            <input
              type="date"
              value={periodStart}
              onChange={(e) => setPeriodStart(e.target.value)}
              className={`${inputClass} w-full`}
            />
          </label>
          <label className="text-sm">
            <span className="block text-xs font-semibold text-muted mb-1">
              To
            </span>
            <input
              type="date"
              value={periodEnd}
              onChange={(e) => setPeriodEnd(e.target.value)}
              className={`${inputClass} w-full`}
            />
          </label>
        </div>

        <div className="flex gap-2 mb-4">
          <Button size="sm" onClick={runPreview} disabled={busy}>
            {busy && !preview ? "Loading..." : "Preview"}
          </Button>
        </div>

        {error && <p className="text-error text-sm mb-3">{error}</p>}

        {preview && (
          <div className="space-y-3 mb-4">
            {preview.unmarkedLessons.length > 0 && (
              <UnmarkedLessonsNote lessons={preview.unmarkedLessons} />
            )}
            {preview.skippedAlreadyInvoiced > 0 && (
              <p className="text-xs text-muted bg-surface-dim rounded-lg px-3 py-2">
                Skipping {preview.skippedAlreadyInvoiced} lesson
                {preview.skippedAlreadyInvoiced === 1 ? "" : "s"} already on
                another invoice (avoids double-billing). Void an invoice to
                free its lessons, or use Regenerate on a draft to refresh it.
              </p>
            )}
            {preview.noFamilyLessons.length > 0 && (
              <div className="text-xs bg-surface-dim rounded-lg px-3 py-2">
                <p className="font-medium mb-1">
                  Not invoiced: no family linked
                </p>
                <ul className="text-muted mb-1">
                  {preview.noFamilyLessons.map((s) => (
                    <li key={s.studentId}>
                      <Link
                        href={`/students/${s.studentId}`}
                        className="underline hover:text-foreground"
                      >
                        {s.studentName}
                      </Link>{" "}
                      · {s.lessonCount} billable lesson
                      {s.lessonCount === 1 ? "" : "s"}
                    </li>
                  ))}
                </ul>
                <p className="text-muted">
                  Invoices go to a family. Link these students to a family (or
                  give them contact info) and preview again to bill them.
                </p>
              </div>
            )}
            {preview.creditsToUse > 0 && (
              <p className="text-xs text-muted bg-surface-dim rounded-lg px-3 py-2">
                {preview.creditsToUse} lesson
                {preview.creditsToUse === 1 ? "" : "s"} will use prepaid
                credits instead of being invoiced.
              </p>
            )}
            {preview.drafts.length === 0 && preview.creditsToUse > 0 ? (
              <>
                <p className="text-sm text-muted">
                  Nothing new to invoice. Save to record the credits used.
                </p>
                <Button size="sm" onClick={commit} disabled={busy}>
                  {busy ? "Saving..." : "Use credits"}
                </Button>
              </>
            ) : preview.drafts.length === 0 ? (
              <p className="text-sm text-muted">
                {preview.noFamilyLessons.length > 0
                  ? "Nothing new to invoice. The billable lessons left in this period are for students with no family (above)."
                  : preview.skippedAlreadyInvoiced > 0
                    ? "Nothing new to invoice. Everything billable in this period is already covered."
                    : "No billable lessons in this period. Mark attendance first, or adjust billability in Studio."}
              </p>
            ) : (
              <>
                <p className="text-sm text-muted">
                  {preview.drafts.length} famil
                  {preview.drafts.length === 1 ? "y" : "ies"} ·{" "}
                  {formatMoney(preview.totalCents, currency)} total
                </p>
                {preview.drafts.map((d) => (
                  <div
                    key={d.guardianId}
                    className="border border-border rounded-lg p-3 text-sm"
                  >
                    <div className="flex justify-between font-medium mb-1">
                      <span>{d.familyName}</span>
                      <span>{formatMoney(d.subtotalCents, currency)}</span>
                    </div>
                    {d.existingInvoice && (
                      <p className="text-xs text-muted mb-1">
                        {d.existingInvoice === "draft"
                          ? "Will be added to this family's draft for the period"
                          : "This family's invoice was already sent, so these go on a second one"}
                      </p>
                    )}
                    {d.creditedLessonCount > 0 && (
                      <p className="text-xs text-muted mb-1">
                        {d.creditedLessonCount} lesson
                        {d.creditedLessonCount === 1 ? "" : "s"} paid by
                        prepaid credits
                      </p>
                    )}
                    {d.missingRateCount > 0 && (
                      <p className="text-xs text-error mb-1">
                        {d.missingRateCount} line
                        {d.missingRateCount === 1 ? "" : "s"} missing a rate
                      </p>
                    )}
                    <ul className="text-xs text-muted space-y-0.5">
                      {d.items.slice(0, 4).map((item, i) => (
                        <li key={i}>
                          {item.description}
                          {item.missingRate ? " (no rate)" : ""}
                        </li>
                      ))}
                      {d.items.length > 4 && (
                        <li>+{d.items.length - 4} more</li>
                      )}
                    </ul>
                  </div>
                ))}
                <Button
                  size="sm"
                  onClick={commit}
                  disabled={busy || preview.drafts.length === 0}
                >
                  {busy
                    ? "Creating..."
                    : preview.drafts.every((d) => d.existingInvoice === "draft")
                      ? "Add to drafts"
                      : "Create draft invoices"}
                </Button>
              </>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

/** Past lessons billing leaves out until someone marks attendance. */
function UnmarkedLessonsNote({ lessons }: { lessons: UnmarkedLesson[] }) {
  const byStudent = new Map<string, { name: string; dates: string[] }>();
  for (const lesson of lessons) {
    const entry = byStudent.get(lesson.studentId) ?? {
      name: lesson.studentName,
      dates: [],
    };
    entry.dates.push(lesson.lessonDate);
    byStudent.set(lesson.studentId, entry);
  }
  return (
    <div className="text-xs border border-warning/30 bg-warning/5 rounded-lg px-3 py-2">
      <p className="font-medium mb-1">
        Not included: {lessons.length} past lesson
        {lessons.length === 1 ? " has" : "s have"} no attendance
      </p>
      <ul className="text-muted mb-1">
        {[...byStudent].map(([studentId, { name, dates }]) => (
          <li key={studentId}>
            {name} ·{" "}
            <Link
              href={`/schedule?week=${startOfWeek(dates[0])}`}
              className="underline hover:text-foreground"
            >
              {dates.length === 1
                ? formatCalendarDate(dates[0])
                : `${dates.length} lessons from ${formatCalendarDate(dates[0])}`}
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-muted">
        Mark {lessons.length === 1 ? "it" : "them"} on the schedule, then preview
        again.
      </p>
    </div>
  );
}

export function BillingListActions({
  defaultStart,
  defaultEnd,
  currency,
}: {
  defaultStart: string;
  defaultEnd: string;
  currency: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => setOpen(true)}>
          Generate invoices
        </Button>
        <a
          href="/api/billing/export"
          className="inline-flex items-center justify-center font-semibold bg-surface border border-border text-foreground hover:border-primary/50 px-3 py-1.5 text-sm rounded-lg transition-colors"
        >
          Export payments CSV
        </a>
      </div>
      {open && (
        <GenerateInvoicesModal
          defaultStart={defaultStart}
          defaultEnd={defaultEnd}
          currency={currency}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function InvoiceStatusBadge({
  status,
  partiallyPaid = false,
}: {
  status: string;
  /** Sent invoice with some, but not all, of its total paid. */
  partiallyPaid?: boolean;
}) {
  const styles: Record<string, string> = {
    draft: "bg-surface-dim text-muted",
    sent: "bg-primary/10 text-primary",
    partial: "bg-warning/25 text-foreground",
    paid: "bg-success/15 text-success-strong",
    void: "bg-surface-dim text-error line-through",
  };
  const partial = partiallyPaid && status === "sent";
  return (
    <span
      className={`inline-block px-2 py-0.5 rounded text-xs font-semibold capitalize ${
        styles[partial ? "partial" : status] ?? styles.draft
      }`}
    >
      {partial ? "Partly paid" : status}
    </span>
  );
}

export function InvoiceRowLink({
  id,
  familyName,
  periodStart,
  periodEnd,
  status,
  subtotalCents,
  currency,
}: {
  id: string;
  familyName: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  subtotalCents: number;
  currency: string;
}) {
  return (
    <Link
      href={`/billing/${id}`}
      className="flex items-center justify-between gap-3 py-3 px-1 border-b border-border last:border-0 hover:bg-surface-dim/50 transition-colors rounded"
    >
      <div className="min-w-0">
        <div className="font-medium truncate">{familyName}</div>
        <div className="text-xs text-muted">
          {periodStart} → {periodEnd}
        </div>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <InvoiceStatusBadge status={status} />
        <span className="text-sm font-semibold tabular-nums">
          {formatMoney(subtotalCents, currency)}
        </span>
      </div>
    </Link>
  );
}
