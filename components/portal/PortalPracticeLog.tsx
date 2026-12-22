"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { addDays, formatShortDate } from "@/lib/schedule";
import {
  formatMinutes,
  PRACTICE_LOG_BACKDATE_DAYS,
  practiceLogTotals,
  type PracticeLogEntry,
} from "@/lib/practice-log";

const inputClass =
  "w-full px-3 py-2 rounded-lg border border-border bg-background text-sm font-normal";
const labelClass = "flex flex-col gap-1 text-xs font-medium";
const QUICK_MINUTES = [10, 15, 20, 30, 45];

export function PortalPracticeLog({
  token,
  studentId,
  studentName,
  today,
  entries,
}: {
  token: string;
  studentId: string;
  /** Shown when the family has more than one student. */
  studentName?: string;
  today: string;
  entries: PracticeLogEntry[];
}) {
  const router = useRouter();
  const [date, setDate] = useState(today);
  const [minutes, setMinutes] = useState("20");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const totals = practiceLogTotals(entries, today);

  async function send(url: string, init: RequestInit): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, init);
      if (res.ok) {
        router.refresh();
        return true;
      }
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Could not save");
    } catch {
      setError("Could not save");
    } finally {
      setBusy(false);
    }
    return false;
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const saved = await send(`/api/portal/${token}/practice-log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studentId, date, minutes: Number(minutes), note }),
    });
    if (saved) setNote("");
  }

  return (
    <Card padding="sm">
      <div className="flex items-baseline justify-between gap-3 mb-3">
        <h3 className="text-sm font-semibold">{studentName ?? "This week"}</h3>
        <p className="text-sm text-muted">
          {totals.days === 0
            ? "Nothing logged in the last 7 days"
            : `${formatMinutes(totals.minutes)} on ${totals.days} day${totals.days === 1 ? "" : "s"} in the last 7`}
        </p>
      </div>
      <form onSubmit={handleAdd} className="space-y-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Minutes">
          {QUICK_MINUTES.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={minutes === String(m)}
              onClick={() => setMinutes(String(m))}
              className={`px-3 py-1.5 rounded-lg border text-sm cursor-pointer ${
                minutes === String(m)
                  ? "border-primary bg-primary/10 text-primary font-medium"
                  : "border-border hover:border-primary/50"
              }`}
            >
              {m} min
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className={labelClass}>
            Minutes
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={600}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              required
              className={inputClass}
            />
          </label>
          <label className={labelClass}>
            Day
            <input
              type="date"
              min={addDays(today, -PRACTICE_LOG_BACKDATE_DAYS)}
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
              className={inputClass}
            />
          </label>
        </div>
        <label className={labelClass}>
          What did you work on? (optional)
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="Scales and the first page"
            className={inputClass}
          />
        </label>
        {error && (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        )}
        <Button type="submit" size="sm" disabled={busy || !minutes}>
          {busy ? "Saving…" : "Log practice"}
        </Button>
      </form>
      {entries.length > 0 && (
        <ul className="mt-4 divide-y divide-border">
          {entries.slice(0, 7).map((entry) => (
            <li key={entry.id} className="flex items-start justify-between gap-3 py-2 text-sm">
              <span className="min-w-0 break-words">
                {formatShortDate(`${entry.practiced_on}T12:00:00Z`, "UTC")} ·{" "}
                {formatMinutes(entry.minutes)}
                {entry.note && (
                  <span className="block text-xs text-muted">{entry.note}</span>
                )}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void send(`/api/portal/${token}/practice-log/${entry.id}`, {
                    method: "DELETE",
                  })
                }
                className="text-xs text-muted hover:text-error hover:underline cursor-pointer shrink-0"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
