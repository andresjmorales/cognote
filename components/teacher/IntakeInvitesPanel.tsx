"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CopyLinkClient } from "@/components/teacher/CopyLinkClient";
import { intakePath, intakeShareText } from "@/lib/intake";
import { formatShortDate } from "@/lib/schedule";

export interface IntakeInvite {
  id: string;
  token: string;
  label: string;
  expires_at: string;
  created_at: string;
  /** Computed on the server: rendering stays pure. */
  expired?: boolean;
}

const inputClass =
  "w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm";

/**
 * Teacher side of family intake: create a personal, single-use link,
 * share it from the phone (Messages, Mail, …), and see which links are
 * still waiting on a family.
 */
export function IntakeInvitesPanel({
  invites,
  studioName,
  timezone,
  studentCap,
  open,
  onClose,
}: {
  invites: IntakeInvite[];
  studioName: string | null;
  timezone: string;
  /** Active-student cap on the hosted free plan; null when uncapped. */
  studentCap?: { limit: number; active: number } | null;
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justCreated, setJustCreated] = useState<IntakeInvite | null>(null);
  const shareText = intakeShareText(studioName);
  const atCap = studentCap != null && studentCap.active >= studentCap.limit;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/intake-invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: label.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Couldn't create the link");
      return;
    }
    setJustCreated(data as IntakeInvite);
    setLabel("");
    router.refresh();
  }

  async function handleRevoke(id: string) {
    const res = await fetch(`/api/intake-invites/${id}`, { method: "DELETE" });
    if (res.ok) {
      if (justCreated?.id === id) setJustCreated(null);
      router.refresh();
    }
  }

  const pending = invites.filter((i) => i.id !== justCreated?.id);

  return (
    <div className="flex flex-col gap-3 mb-4">
      {open && (
        <Card padding="sm">
          {justCreated ? (
            <div className="flex flex-col gap-3">
              <h3 className="font-semibold">Intake link ready</h3>
              <p className="text-sm text-muted">
                Send it to the family by text or email. When they fill it in,
                they show up in your Families list and get a welcome email with
                their portal link. The link works once and expires in 30 days.
              </p>
              <div className="flex gap-2 flex-wrap">
                <CopyLinkClient
                  url={intakePath(justCreated.token)}
                  title={shareText}
                  label="Intake Link"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setJustCreated(null)}
                >
                  Create another
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setJustCreated(null);
                    onClose();
                  }}
                >
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCreate} className="flex flex-col gap-3">
              <h3 className="font-semibold">Send an intake form</h3>
              <p className="text-sm text-muted">
                Make a personal link for a new family. They fill in their own
                contact details and students, and the family is added for you.
              </p>
              {atCap && (
                <p className="text-sm rounded-lg border border-warning/40 bg-warning/10 px-3 py-2">
                  You&apos;re at your {studentCap!.limit}-student limit on the
                  free plan. Families can still fill out the form, but their
                  students will be added as archived until you archive someone
                  else or{" "}
                  <Link href="/hosting" className="underline">
                    upgrade
                  </Link>
                  .
                </p>
              )}
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-muted uppercase tracking-wide">
                  Who is it for? (optional, only you see this)
                </span>
                <input
                  type="text"
                  placeholder="e.g. Parker family"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  className={inputClass}
                  maxLength={200}
                />
              </label>
              {error && <p className="text-error text-xs">{error}</p>}
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={busy}>
                  {busy ? "Creating..." : "Create Link"}
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={onClose}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </Card>
      )}

      {pending.length > 0 && (
        <Card padding="sm">
          <p className="text-xs font-semibold text-muted uppercase tracking-wide mb-2">
            Waiting on intake forms
          </p>
          <div className="flex flex-col divide-y divide-border">
            {pending.map((invite) => {
              const expired = Boolean(invite.expired);
              return (
                <div
                  key={invite.id}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 py-2"
                >
                  <div>
                    <div className="font-medium text-sm">
                      {invite.label || "Unnamed link"}
                    </div>
                    <div className={`text-xs ${expired ? "text-error" : "text-muted"}`}>
                      Created {formatShortDate(invite.created_at, timezone)} ·{" "}
                      {expired
                        ? "expired"
                        : `expires ${formatShortDate(invite.expires_at, timezone)}`}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    {!expired && (
                      <CopyLinkClient
                        url={intakePath(invite.token)}
                        title={shareText}
                        label="Link"
                      />
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-error"
                      onClick={() => handleRevoke(invite.id)}
                    >
                      {expired ? "Remove" : "Cancel link"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}
