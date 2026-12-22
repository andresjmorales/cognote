"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { localTimeInput } from "@/lib/reschedule";
import {
  formatLessonDate,
  formatLessonTime,
  toLocalDateString,
} from "@/lib/schedule";
import { sendWithOverlapCheck, useOverlapPrompt } from "./overlap-confirm";

export interface MoveRequest {
  id: string;
  message: string;
  familyName: string;
  studentName: string;
  lessonId: string;
  startsAt: string;
  /** Sunday of the lesson's week, for a link to it. */
  week: string;
}

const inputClass =
  "px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm font-normal";
const labelClass = "flex flex-col gap-1 text-xs font-medium";

/** Families' open requests to move a lesson. Hidden when there are none. */
export function MoveRequestsPanel({
  requests,
  timezone,
}: {
  requests: MoveRequest[];
  timezone: string;
}) {
  if (requests.length === 0) return null;
  return (
    <section className="mb-6">
      <h2 className="text-lg font-semibold mb-2">Requests to move a lesson</h2>
      <div className="space-y-3">
        {requests.map((request) => (
          <MoveRequestCard key={request.id} request={request} timezone={timezone} />
        ))}
      </div>
    </section>
  );
}

function MoveRequestCard({
  request,
  timezone,
}: {
  request: MoveRequest;
  timezone: string;
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const askToOverlap = useOverlapPrompt(timezone);
  const [mode, setMode] = useState<"idle" | "move" | "decline">("idle");
  const [date, setDate] = useState(() =>
    toLocalDateString(new Date(request.startsAt), timezone)
  );
  const [time, setTime] = useState(() => localTimeInput(request.startsAt, timezone));
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function finish(what: string, emailed: unknown) {
    showToast(
      emailed
        ? `${what} The family has been emailed.`
        : `${what} No email was sent, so let the family know.`
    );
    router.refresh();
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const move = () =>
    run(async () => {
      const result = await sendWithOverlapCheck(
        `/api/schedule/lessons/${request.lessonId}`,
        "PUT",
        { date, time },
        askToOverlap
      );
      if (result.cancelled) return;
      if (!result.res.ok) {
        setError(String(result.data.error ?? "Couldn't move the lesson"));
        return;
      }
      finish("Lesson moved.", result.data.familyEmailed);
    });

  const decline = () =>
    run(async () => {
      const res = await fetch(`/api/schedule/move-requests/${request.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reply }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Couldn't save your answer");
        return;
      }
      finish("Request declined.", data.emailed);
    });

  return (
    <Card padding="sm" className="border-primary/30">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">
            {request.studentName} ·{" "}
            <Link
              href={`/schedule?week=${request.week}`}
              className="text-primary hover:underline"
            >
              {formatLessonDate(request.startsAt, timezone)} at{" "}
              {formatLessonTime(request.startsAt, timezone)}
            </Link>
          </p>
          <p className="text-xs text-muted">From {request.familyName}</p>
          <p className="text-sm mt-1 whitespace-pre-wrap break-words">
            {request.message}
          </p>
        </div>
        {mode === "idle" && (
          <div className="flex gap-2 shrink-0">
            <Button size="sm" onClick={() => setMode("move")}>
              Move lesson
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setMode("decline")}>
              Decline
            </Button>
          </div>
        )}
      </div>

      {mode !== "idle" && (
        <form
          className="flex flex-wrap items-end gap-3 mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            void (mode === "move" ? move() : decline());
          }}
        >
          {mode === "move" ? (
            <>
              <label className={labelClass}>
                New date
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  className={inputClass}
                />
              </label>
              <label className={labelClass}>
                New time
                <input
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  required
                  className={inputClass}
                />
              </label>
            </>
          ) : (
            <label className={`${labelClass} basis-full`}>
              Message to the family (optional)
              <textarea
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                rows={2}
                maxLength={1000}
                className={inputClass}
              />
            </label>
          )}
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? "Saving…" : mode === "move" ? "Move and email" : "Decline and email"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setMode("idle");
              setError(null);
            }}
          >
            Back
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-error mt-2">
          {error}
        </p>
      )}
    </Card>
  );
}
