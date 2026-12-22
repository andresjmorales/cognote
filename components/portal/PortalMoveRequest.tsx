"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/** Ask the teacher to move one lesson. */
export function PortalMoveRequest({
  token,
  lessonId,
}: {
  token: string;
  lessonId: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/portal/${token}/lessons/${lessonId}/move-request`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message }),
        }
      );
      if (res.ok) {
        setOpen(false);
        router.refresh();
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Could not send your request");
      }
    } catch {
      setError("Could not send your request");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-xs text-primary hover:underline cursor-pointer shrink-0"
      >
        Ask to move
      </button>
    );
  }

  return (
    <Card padding="sm" className="mt-2 w-full basis-full">
      <form onSubmit={submit}>
        <label className="block text-sm font-medium">
          Which times would work instead?
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Thursday after 4, or any time on Friday"
            rows={2}
            maxLength={1000}
            required
            className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm font-normal mt-1"
          />
        </label>
        <p className="text-xs text-muted my-2">
          The lesson stays at its current time until your teacher moves it.
        </p>
        {error && (
          <p role="alert" className="text-xs text-error mb-2">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={busy || !message.trim()}>
            {busy ? "Sending…" : "Send request"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              setError(null);
            }}
          >
            Never mind
          </Button>
        </div>
      </form>
    </Card>
  );
}
