"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatClosureDates, type StudioClosure } from "@/lib/closures";

const inputClass =
  "w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm font-normal";
const labelClass = "flex flex-col gap-1 text-sm font-medium";

function describeResult(removed: number, kept: number): string {
  const parts = [
    removed === 0
      ? "Saved. No weekly lessons were on those days yet."
      : `Saved. ${removed} weekly lesson${removed === 1 ? " was" : "s were"} taken off the schedule.`,
  ];
  if (kept > 0) {
    parts.push(
      `${kept} lesson${kept === 1 ? " is" : "s are"} still on those days because you added, moved, marked, billed or wrote notes on ${kept === 1 ? "it" : "them"}. Check the schedule.`
    );
  }
  return parts.join(" ");
}

export function StudioClosures({ closures }: { closures: StudioClosure[] }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [title, setTitle] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function send(url: string, init: RequestInit) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(url, init);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ ok: false, text: data.error ?? "Something went wrong" });
        return null;
      }
      router.refresh();
      return data;
    } catch {
      setMessage({ ok: false, text: "Something went wrong" });
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const dates = formatClosureDates({
      start_date: startDate,
      end_date: endDate || startDate,
    });
    const ok = await confirm({
      title: "Close the studio?",
      message: `Weekly lessons on ${dates} come off the schedule, and families see the closure on their portal. You can reopen the days later.`,
      confirmLabel: "Close these days",
      variant: "primary",
    });
    if (!ok) return;
    const data = await send("/api/settings/closures", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, startDate, endDate: endDate || undefined }),
    });
    if (!data) return;
    setTitle("");
    setStartDate("");
    setEndDate("");
    setMessage({ ok: true, text: describeResult(data.removed, data.kept) });
  }

  async function handleRemove(closure: StudioClosure) {
    const ok = await confirm({
      title: "Reopen these days?",
      message: `Weekly lessons on ${formatClosureDates(closure)} go back on the schedule.`,
      confirmLabel: "Reopen",
      variant: "primary",
    });
    if (!ok) return;
    await send(`/api/settings/closures/${closure.id}`, { method: "DELETE" });
  }

  return (
    <Card padding="sm">
      <h2 className="font-semibold mb-1">Studio closures</h2>
      <p className="text-sm text-muted mb-3">
        Block off a day, a week or a whole vacation. CogNote never closes for
        holidays on its own, so add the ones you take off. Weekly lessons on
        those days come off the schedule; they aren&apos;t billed and don&apos;t
        earn make-ups. Families see the dates on their portal.
      </p>

      {closures.length > 0 && (
        <ul className="divide-y divide-border mb-4">
          {closures.map((closure) => (
            <li
              key={closure.id}
              className="flex items-center justify-between gap-3 py-2 text-sm"
            >
              <span>
                <span className="font-medium">{closure.title || "Studio closed"}</span>
                <span className="block text-xs text-muted">
                  {formatClosureDates(closure)}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRemove(closure)}
                className="text-xs text-error hover:underline cursor-pointer shrink-0"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={handleAdd} className="grid gap-3 sm:grid-cols-2">
        <label className={`${labelClass} sm:col-span-2`}>
          Name (families see this)
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Winter break"
            maxLength={120}
            className={inputClass}
          />
        </label>
        <label className={labelClass}>
          First day
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            required
            className={inputClass}
          />
        </label>
        <label className={labelClass}>
          Last day (blank for one day)
          <input
            type="date"
            value={endDate}
            min={startDate || undefined}
            onChange={(e) => setEndDate(e.target.value)}
            className={inputClass}
          />
        </label>
        <div className="sm:col-span-2">
          <Button type="submit" size="sm" disabled={busy || !startDate}>
            {busy ? "Saving…" : "Add closure"}
          </Button>
          {message && (
            <p
              role="status"
              className={`text-sm mt-2 ${message.ok ? "text-muted" : "text-error"}`}
            >
              {message.text}
            </p>
          )}
        </div>
      </form>
    </Card>
  );
}
