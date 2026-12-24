"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import {
  fetchRateImpact,
  RateStartDialog,
  type RateImpact,
} from "@/components/teacher/billing/RateStartDialog";
import {
  centsToDollarsInput,
  dollarsToCents,
  formatCalendarDate,
  formatMoney,
} from "@/lib/billing";
import type { RateHistoryEntry } from "@/lib/rate-history";
import {
  createdAtToPracticeStartDate,
  formatPracticeSince,
  isYearOnlyPracticeStart,
  yearToPracticeStartDate,
} from "@/lib/students-practice";

/**
 * Editable student details: level, birthday, practicing since, and optional rates.
 */
export function StudentInfoCard({
  studentId,
  initialLevel,
  initialBirthdate,
  initialPracticeStartDate,
  createdAt,
  initialDefaultRateCents,
  initialTravelFeeCents = null,
  currency,
  defaultRateText,
  defaultTravelFeeText,
  slotRateText,
  rateHistory,
}: {
  studentId: string;
  initialLevel: string | null;
  initialBirthdate: string | null;
  initialPracticeStartDate: string | null;
  createdAt: string;
  initialDefaultRateCents: number | null;
  initialTravelFeeCents?: number | null;
  currency: string;
  /** What the studio charges when this student has no rate of their own. */
  defaultRateText: string;
  defaultTravelFeeText: string;
  /** Set when the weekly slot has its own rate, which beats this one. */
  slotRateText: string | null;
  rateHistory: RateHistoryEntry[];
}) {
  return (
    <Card padding="sm" className="mb-6">
      <div className="flex flex-wrap gap-x-10 gap-y-3">
        <InfoField
          studentId={studentId}
          label="Level"
          field="level"
          type="text"
          initialValue={initialLevel}
          placeholder="e.g. RCM Level 3, Faber 2B"
          emptyLabel="Set level"
          display={(v) => v}
        />
        <InfoField
          studentId={studentId}
          label="Birthday"
          field="birthdate"
          type="date"
          initialValue={initialBirthdate}
          emptyLabel="Set birthday"
          display={(v) => {
            const age = ageFromBirthdate(v);
            return age !== null
              ? `${formatBirthdate(v)} (age ${age})`
              : formatBirthdate(v);
          }}
        />
        <PracticeSinceField
          studentId={studentId}
          initialValue={initialPracticeStartDate}
          createdAt={createdAt}
        />
        <MoneyOverrideField
          studentId={studentId}
          label="Lesson rate / hour"
          field="defaultRateCents"
          initialCents={initialDefaultRateCents}
          displaySuffix="/hr"
          editTitle="Edit lesson rate"
          currency={currency}
          defaultText={defaultRateText}
          note={
            slotRateText
              ? `Weekly slot rate of ${slotRateText} is used instead`
              : null
          }
        />
        <MoneyOverrideField
          studentId={studentId}
          label="Travel fee (home visits)"
          field="travelFeeCents"
          initialCents={initialTravelFeeCents}
          editTitle="Optional per-student travel fee. Only billed on home visits."
          currency={currency}
          defaultText={defaultTravelFeeText}
        />
      </div>
      <RateHistory entries={rateHistory} />
    </Card>
  );
}

function RateHistory({ entries }: { entries: RateHistoryEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <details className="mt-3 pt-3 border-t border-border text-sm">
      <summary className="text-xs text-muted font-medium cursor-pointer hover:text-foreground">
        Rate history ({entries.length})
      </summary>
      <ul className="mt-2 space-y-1.5">
        {entries.map((entry) => (
          <li key={entry.id}>
            {entry.label}: {entry.from} →{" "}
            <span className="font-medium">{entry.to}</span>
            <span className="block text-xs text-muted">
              For lessons from {formatCalendarDate(entry.effectiveFrom)} · changed{" "}
              {/* The server and the browser may be in different timezones. */}
              <span suppressHydrationWarning>
                {new Date(entry.changedAt).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function PracticeSinceField({
  studentId,
  initialValue,
  createdAt,
}: {
  studentId: string;
  initialValue: string | null;
  createdAt: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<"year" | "date">(
    initialValue && !isYearOnlyPracticeStart(initialValue) ? "date" : "year"
  );
  const [year, setYear] = useState(
    initialValue ? initialValue.slice(0, 4) : ""
  );
  const [date, setDate] = useState(
    initialValue && !isYearOnlyPracticeStart(initialValue) ? initialValue : ""
  );
  const [saving, setSaving] = useState(false);

  async function saveValue(practiceStartDate: string | null) {
    setSaving(true);
    await fetch(`/api/students/${studentId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ practiceStartDate }),
    });
    setSaving(false);
    setEditing(false);
    router.refresh();
  }

  function openEdit() {
    setMode(
      initialValue && !isYearOnlyPracticeStart(initialValue) ? "date" : "year"
    );
    setYear(initialValue ? initialValue.slice(0, 4) : "");
    setDate(
      initialValue && !isYearOnlyPracticeStart(initialValue) ? initialValue : ""
    );
    setEditing(true);
  }

  return (
    <div>
      <div className="text-xs text-muted font-medium mb-0.5">Practicing since</div>
      {editing ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => setMode("year")}
              className={`cursor-pointer ${
                mode === "year" ? "text-primary font-semibold" : "text-muted"
              }`}
            >
              Year only
            </button>
            <span className="text-muted">·</span>
            <button
              type="button"
              onClick={() => setMode("date")}
              className={`cursor-pointer ${
                mode === "date" ? "text-primary font-semibold" : "text-muted"
              }`}
            >
              Exact date
            </button>
          </div>
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {mode === "year" ? (
              <input
                autoFocus
                type="number"
                min={1950}
                max={new Date().getFullYear()}
                value={year}
                onChange={(e) => setYear(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const y = Number(year);
                    if (y >= 1950 && y <= new Date().getFullYear()) {
                      saveValue(yearToPracticeStartDate(y));
                    }
                  }
                  if (e.key === "Escape") setEditing(false);
                }}
                placeholder="e.g. 2021"
                className="px-2 py-0.5 rounded border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm w-24"
              />
            ) : (
              <input
                autoFocus
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && date) saveValue(date);
                  if (e.key === "Escape") setEditing(false);
                }}
                className="px-2 py-0.5 rounded border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm w-44"
              />
            )}
            <button
              onClick={() => {
                if (mode === "year") {
                  const y = Number(year);
                  if (y >= 1950 && y <= new Date().getFullYear()) {
                    saveValue(yearToPracticeStartDate(y));
                  }
                } else if (date) {
                  saveValue(date);
                }
              }}
              disabled={saving}
              className="text-xs text-primary hover:text-primary-dark font-semibold cursor-pointer"
            >
              {saving ? "..." : "Save"}
            </button>
            <button
              type="button"
              onClick={() => saveValue(null)}
              disabled={saving}
              className="text-xs text-muted hover:text-foreground cursor-pointer"
            >
              Clear
            </button>
          </span>
          <button
            type="button"
            onClick={() => {
              const addDate = createdAtToPracticeStartDate(createdAt);
              if (addDate) saveValue(addDate);
            }}
            disabled={saving}
            className="text-xs text-muted hover:text-primary text-left cursor-pointer"
          >
            Use date student was added
          </button>
        </div>
      ) : (
        <button
          onClick={openEdit}
          className="text-sm hover:text-primary transition-colors cursor-pointer"
          title="Edit practicing since"
        >
          {initialValue ? (
            <span className="font-medium">{formatPracticeSince(initialValue)}</span>
          ) : (
            <span className="text-muted">Set start</span>
          )}
        </button>
      )}
    </div>
  );
}

function MoneyOverrideField({
  studentId,
  label,
  field,
  initialCents,
  displaySuffix = "",
  editTitle,
  currency,
  defaultText,
  note = null,
}: {
  studentId: string;
  label: string;
  field: "defaultRateCents" | "travelFeeCents";
  initialCents: number | null;
  displaySuffix?: string;
  editTitle: string;
  currency: string;
  defaultText: string;
  note?: string | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(centsToDollarsInput(initialCents));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pending, setPending] = useState<{
    cents: number | null;
    impact: RateImpact;
  } | null>(null);

  /** Save, asking first when past lessons could take the new price too. */
  async function changeTo(cents: number | null) {
    if (cents === initialCents) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const impact = await fetchRateImpact({ studentId, [field]: cents });
      if (impact.lessons.length > 0) {
        setPending({ cents, impact });
        return;
      }
      await saveCents(cents, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  }

  async function saveCents(cents: number | null, from: string | null) {
    const res = await fetch(`/api/students/${studentId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        [field]: cents,
        ...(from && { ratesEffectiveFrom: from }),
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error ?? "Couldn't save");
    }
    setPending(null);
    setEditing(false);
    router.refresh();
  }

  async function confirmStart(from: string | null) {
    if (!pending) return;
    setSaving(true);
    setError(null);
    try {
      await saveCents(pending.cents, from);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    const cents = value.trim() === "" ? null : dollarsToCents(value);
    if (value.trim() !== "" && cents === null) {
      setError("Invalid amount");
      return;
    }
    await changeTo(cents);
  }

  return (
    <div>
      <div className="text-xs text-muted font-medium mb-0.5">{label}</div>
      {editing ? (
        <span className="inline-flex items-center gap-1.5">
          <span className="text-sm text-muted">$</span>
          <input
            autoFocus
            type="text"
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") setEditing(false);
            }}
            placeholder="Use default"
            className="px-2 py-0.5 rounded border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm w-24"
          />
          <button
            onClick={save}
            disabled={saving}
            className="text-xs text-primary hover:text-primary-dark font-semibold cursor-pointer"
          >
            {saving ? "..." : "Save"}
          </button>
          <button
            type="button"
            onClick={() => changeTo(null)}
            disabled={saving}
            className="text-xs text-muted hover:text-foreground cursor-pointer"
          >
            Use default
          </button>
          {error && <span className="text-xs text-error">{error}</span>}
        </span>
      ) : (
        <button
          onClick={() => {
            setValue(centsToDollarsInput(initialCents));
            setError(null);
            setEditing(true);
          }}
          className="text-sm hover:text-primary transition-colors cursor-pointer"
          title={editTitle}
        >
          {initialCents != null ? (
            <span className="font-medium">
              {formatMoney(initialCents, currency)}
              {displaySuffix}
            </span>
          ) : (
            <span className="text-muted">Default ({defaultText})</span>
          )}
        </button>
      )}
      {note && <div className="text-xs text-muted">{note}</div>}
      {pending && (
        <RateStartDialog
          impact={pending.impact}
          currency={currency}
          busy={saving}
          error={error}
          onSave={confirmStart}
          onCancel={() => {
            setPending(null);
            setError(null);
          }}
        />
      )}
    </div>
  );
}

function InfoField({
  studentId,
  label,
  field,
  type,
  initialValue,
  placeholder,
  emptyLabel,
  display,
}: {
  studentId: string;
  label: string;
  field: "level" | "birthdate";
  type: "text" | "date";
  initialValue: string | null;
  placeholder?: string;
  emptyLabel: string;
  display: (value: string) => string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initialValue ?? "");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    await fetch(`/api/students/${studentId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    setSaving(false);
    setEditing(false);
    router.refresh();
  }

  return (
    <div>
      <div className="text-xs text-muted font-medium mb-0.5">{label}</div>
      {editing ? (
        <span className="inline-flex items-center gap-1.5">
          <input
            autoFocus
            type={type}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") setEditing(false);
            }}
            placeholder={placeholder}
            className="px-2 py-0.5 rounded border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm w-44"
          />
          <button
            onClick={save}
            disabled={saving}
            className="text-xs text-primary hover:text-primary-dark font-semibold cursor-pointer"
          >
            {saving ? "..." : "Save"}
          </button>
        </span>
      ) : (
        <button
          onClick={() => setEditing(true)}
          className="text-sm hover:text-primary transition-colors cursor-pointer"
          title={`Edit ${label.toLowerCase()}`}
        >
          {initialValue ? (
            <span className="font-medium">{display(initialValue)}</span>
          ) : (
            <span className="text-muted">{emptyLabel}</span>
          )}
        </button>
      )}
    </div>
  );
}

/** Parse a YYYY-MM-DD date string as local date parts (avoids UTC shifting). */
function parseDateParts(dateString: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function ageFromBirthdate(birthdate: string): number | null {
  const parts = parseDateParts(birthdate);
  if (!parts) return null;
  const [year, month, day] = parts;
  const now = new Date();
  let age = now.getFullYear() - year;
  const hadBirthdayThisYear =
    now.getMonth() + 1 > month ||
    (now.getMonth() + 1 === month && now.getDate() >= day);
  if (!hadBirthdayThisYear) age--;
  return age >= 0 && age < 130 ? age : null;
}

function formatBirthdate(birthdate: string): string {
  const parts = parseDateParts(birthdate);
  if (!parts) return birthdate;
  const [year, month, day] = parts;
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
