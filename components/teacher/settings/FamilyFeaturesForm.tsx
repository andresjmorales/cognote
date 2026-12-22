"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { StudioPolicy } from "@/lib/schedule";

const OPTIONS = [
  {
    key: "lessonRemindersEnabled",
    label: "Lesson reminders",
    hint: "Email each family the day before a lesson, with a link to their portal.",
  },
  {
    key: "rescheduleRequestsEnabled",
    label: "Requests to move a lesson",
    hint: "Families can suggest other times from their portal. Nothing moves until you say so.",
  },
  {
    key: "practiceLogEnabled",
    label: "Practice log",
    hint: "Families can log practice away from the app: minutes, and a note if they like.",
  },
] as const;

type OptionKey = (typeof OPTIONS)[number]["key"];

export function FamilyFeaturesForm({ policy }: { policy: StudioPolicy }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<OptionKey, boolean>>({
    lessonRemindersEnabled: policy.lesson_reminders_enabled,
    rescheduleRequestsEnabled: policy.reschedule_requests_enabled,
    practiceLogEnabled: policy.practice_log_enabled,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const data = await res.json().catch(() => ({}));
      setMessage(res.ok ? "Saved" : (data.error ?? "Failed to save"));
      if (res.ok) router.refresh();
    } catch {
      setMessage("Failed to save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card padding="sm">
      <h2 className="font-semibold mb-1">For families</h2>
      <p className="text-sm text-muted mb-3">
        Extras for every family in your studio. All are off by default.
      </p>
      <form onSubmit={handleSave} className="flex flex-col gap-3">
        {OPTIONS.map(({ key, label, hint }) => (
          <label key={key} className="flex items-start gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={values[key]}
              onChange={(e) => {
                const { checked } = e.target;
                setValues((v) => ({ ...v, [key]: checked }));
              }}
            />
            <span>
              <span className="font-medium">{label}</span>
              <span className="block text-xs text-muted">{hint}</span>
            </span>
          </label>
        ))}
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? "Saving…" : "Save family options"}
          </Button>
          {message && (
            <span role="status" className="text-xs text-muted">
              {message}
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}
