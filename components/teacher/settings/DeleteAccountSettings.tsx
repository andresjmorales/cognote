"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const inputClass =
  "w-full px-4 py-2.5 rounded-lg border border-border bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-error/40";

export function DeleteAccountSettings({
  hasSubscription,
}: {
  hasSubscription: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setOpen(false);
    setPassword("");
    setUnderstood(false);
    setError(null);
  }

  async function handleDelete(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        // A full load, so nothing of the old session stays in memory.
        window.location.assign("/login");
        return;
      }
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Your account could not be deleted");
    } catch {
      setError("Something went wrong. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <Card padding="lg">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Delete account</h2>
          <p className="text-sm text-muted mt-1">
            Permanently remove your account and everything in it.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => (open ? close() : setOpen(true))}
          aria-expanded={open}
        >
          {open ? "Cancel" : "Delete…"}
        </Button>
      </div>

      {open && (
        <form onSubmit={handleDelete} className="mt-4 space-y-4">
          <div className="space-y-2 text-sm">
            <p>
              This deletes your students, families, schedule, lesson notes,
              invoices, payment records, practice history and uploaded files.
              Family portal and practice links stop working right away.
              {hasSubscription && " Your subscription is cancelled too."}
            </p>
            <p className="font-medium">
              It can&apos;t be undone. If you might need your records, for taxes
              for example, export your data above first. Uploaded files are not in
              the export, so download those separately.
            </p>
          </div>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              className="mt-1"
              checked={understood}
              onChange={(e) => setUnderstood(e.target.checked)}
            />
            I understand that my studio will be deleted for good
          </label>
          <div>
            <label htmlFor="delete-password" className="text-sm font-medium block mb-1">
              Your password
            </label>
            <input
              id="delete-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
              required
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}
          <Button
            type="submit"
            variant="error"
            size="sm"
            disabled={busy || !understood || !password}
          >
            {busy ? "Deleting…" : "Delete my account"}
          </Button>
        </form>
      )}
    </Card>
  );
}
