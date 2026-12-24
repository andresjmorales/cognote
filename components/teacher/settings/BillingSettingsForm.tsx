"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { centsToDollarsInput, dollarsToCents } from "@/lib/billing";
import {
  fetchRateImpact,
  RateStartDialog,
  type RateImpact,
} from "@/components/teacher/billing/RateStartDialog";
import {
  serializeDurationRates,
  type StudioPolicy,
  type InvoiceCadence,
} from "@/lib/schedule";

const inputClass =
  "px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm";

function durationInputsFromPolicy(
  policy: StudioPolicy
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const minutes of policy.lesson_duration_options) {
    const cents = policy.duration_rate_cents[minutes];
    out[String(minutes)] = cents != null ? centsToDollarsInput(cents) : "";
  }
  return out;
}

function sameRates(
  a: Record<string, number>,
  b: Record<number, number>
): boolean {
  const saved = serializeDurationRates(b);
  const keys = new Set([...Object.keys(a), ...Object.keys(saved)]);
  return [...keys].every((key) => a[key] === saved[key]);
}

export function BillingSettingsForm({ policy }: { policy: StudioPolicy }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const [defaultRate, setDefaultRate] = useState(
    centsToDollarsInput(policy.default_rate_cents)
  );
  const [travelFee, setTravelFee] = useState(
    centsToDollarsInput(policy.travel_fee_cents)
  );
  const [durationRates, setDurationRates] = useState(() =>
    durationInputsFromPolicy(policy)
  );
  const [currency, setCurrency] = useState(policy.currency || "USD");
  const [cadence, setCadence] = useState<InvoiceCadence>(policy.invoice_cadence);
  const [terms, setTerms] = useState(String(policy.payment_terms_days));
  const [autoDraft, setAutoDraft] = useState(
    policy.invoice_cadence === "monthly" && policy.auto_draft_invoices
  );
  const [remindersOn, setRemindersOn] = useState(
    policy.invoice_reminders_enabled_at !== null
  );
  const [billAttended, setBillAttended] = useState(policy.bill_attended);
  const [billNoShow, setBillNoShow] = useState(policy.bill_no_show);
  const [billTeacherCancel, setBillTeacherCancel] = useState(
    policy.bill_teacher_cancel
  );
  const [billTimelyCancel, setBillTimelyCancel] = useState(
    policy.bill_timely_student_cancel
  );
  const [billLateCancel, setBillLateCancel] = useState(
    policy.bill_late_student_cancel
  );
  const [billMakeup, setBillMakeup] = useState(policy.bill_makeup);

  const durationOptions = useMemo(
    () => [...policy.lesson_duration_options].sort((a, b) => a - b),
    [policy.lesson_duration_options]
  );

  /** A validated save waiting for the teacher to pick when new rates start. */
  const [pending, setPending] = useState<{
    body: Record<string, unknown>;
    impact: RateImpact;
  } | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  async function put(body: Record<string, unknown>): Promise<string | null> {
    const res = await fetch("/api/settings/policy", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.error ?? "Failed to save";
  }

  function finish(error: string | null) {
    setMessage(error ?? "Saved");
    if (!error) router.refresh();
    setTimeout(() => setMessage(null), 2500);
  }

  async function confirmStart(from: string | null) {
    if (!pending) return;
    setBusy(true);
    setDialogError(null);
    const error = await put({
      ...pending.body,
      ...(from && { ratesEffectiveFrom: from }),
    });
    setBusy(false);
    if (error) {
      setDialogError(error);
      return;
    }
    setPending(null);
    finish(null);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const rateCents =
      defaultRate.trim() === "" ? null : dollarsToCents(defaultRate);
    if (defaultRate.trim() !== "" && rateCents === null) {
      setMessage("Enter a valid default rate (e.g. 45.00)");
      setTimeout(() => setMessage(null), 2500);
      return;
    }
    const travelFeeCents =
      travelFee.trim() === "" ? null : dollarsToCents(travelFee);
    if (travelFee.trim() !== "" && travelFeeCents === null) {
      setMessage("Enter a valid travel fee (e.g. 10.00)");
      setTimeout(() => setMessage(null), 2500);
      return;
    }

    const durationRateCents: Record<string, number> = {};
    for (const minutes of durationOptions) {
      const raw = (durationRates[String(minutes)] ?? "").trim();
      if (!raw) continue;
      const cents = dollarsToCents(raw);
      if (cents === null) {
        setMessage(`Enter a valid rate for ${minutes} min lessons`);
        setTimeout(() => setMessage(null), 2500);
        return;
      }
      durationRateCents[String(minutes)] = cents;
    }

    // A blank terms field must never be sent as 0 (which would mean "due on
    // send"): the teacher erased the value, they did not choose immediate
    // payment. Block instead of guessing.
    if (terms.trim() === "") {
      setMessage("Enter payment terms in days (0 = due on send)");
      setTimeout(() => setMessage(null), 2500);
      return;
    }
    const termsDays = Number(terms);
    if (!Number.isInteger(termsDays) || termsDays < 0 || termsDays > 120) {
      setMessage("Payment terms must be a whole number of days between 0 and 120");
      setTimeout(() => setMessage(null), 2500);
      return;
    }

    setBusy(true);
    setMessage(null);
    const body = {
      defaultRateCents: rateCents,
      // UI only offers hourly pricing; per_lesson remains supported in the API.
      rateBasis: "per_hour",
      durationRateCents,
      travelFeeCents,
      currency: currency.trim().toUpperCase() || "USD",
      invoiceCadence: cadence,
      // Only send the column when it changed: an always-sent new column
      // fails the whole policy upsert on a database without the migration.
      ...(termsDays !== policy.payment_terms_days && {
        paymentTermsDays: termsDays,
      }),
      ...(autoDraft !== policy.auto_draft_invoices && {
        autoDraftInvoices: autoDraft,
      }),
      ...(
        remindersOn !== (policy.invoice_reminders_enabled_at !== null) && {
          invoiceRemindersEnabled: remindersOn,
        }
      ),
      billAttended,
      billNoShow,
      billTeacherCancel,
      billTimelyStudentCancel: billTimelyCancel,
      billLateStudentCancel: billLateCancel,
      billMakeup,
    };

    const ratesChanged =
      rateCents !== policy.default_rate_cents ||
      travelFeeCents !== policy.travel_fee_cents ||
      policy.rate_basis !== "per_hour" ||
      !sameRates(durationRateCents, policy.duration_rate_cents);
    try {
      if (ratesChanged) {
        const impact = await fetchRateImpact({
          defaultRateCents: rateCents,
          travelFeeCents,
          durationRateCents,
          rateBasis: "per_hour",
        });
        if (impact.lessons.length > 0) {
          setDialogError(null);
          setPending({ body, impact });
          return;
        }
      }
      finish(await put(body));
    } catch (err) {
      finish(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card padding="sm">
      <h2 className="font-semibold mb-3">Rates</h2>
      <form onSubmit={handleSave} className="flex flex-col gap-4">
        <div className="rounded-lg border border-border bg-background/60 px-3 py-2.5 text-sm">
          <p className="font-medium">Hourly rate (pro-rated)</p>
          <p className="text-xs text-muted mt-0.5">
            The default rate scales with lesson length (e.g. $60/hr → $30 for 30
            min, $45 for 45 min). Prefer this for most studios.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="text-sm">
            <span className="block text-xs font-semibold text-muted mb-1">
              Default rate / hour
            </span>
            <div className="flex items-center gap-2">
              <span className="text-muted text-sm">$</span>
              <input
                type="text"
                inputMode="decimal"
                value={defaultRate}
                onChange={(e) => setDefaultRate(e.target.value)}
                placeholder="60.00"
                className={`${inputClass} w-full`}
              />
            </div>
            <span className="block text-xs text-muted mt-1">
              Fallback when a slot or student has no rate. Leave blank for none,
              or enter 0 to teach for free. A change starts today unless you
              pick an earlier date.
            </span>
          </label>
          <label className="text-sm">
            <span className="block text-xs font-semibold text-muted mb-1">
              Currency
            </span>
            <input
              type="text"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              maxLength={3}
              className={`${inputClass} w-full uppercase`}
            />
          </label>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-muted mb-1">
            Custom rates by lesson length (optional)
          </legend>
          <p className="text-xs text-muted">
            When a length has its own amount, that lesson is charged flat instead
            of the studio hourly default. Edit which lengths appear under Studio →
            time blocks.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {durationOptions.map((minutes) => (
              <label key={minutes} className="text-sm">
                <span className="block text-xs font-semibold text-muted mb-1">
                  {minutes} min lesson
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-muted text-sm">$</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={durationRates[String(minutes)] ?? ""}
                    onChange={(e) =>
                      setDurationRates((prev) => ({
                        ...prev,
                        [String(minutes)]: e.target.value,
                      }))
                    }
                    placeholder="Use hourly"
                    className={`${inputClass} w-full`}
                  />
                </div>
              </label>
            ))}
          </div>
        </fieldset>

        <label className="text-sm">
          <span className="block text-xs font-semibold text-muted mb-1">
            Travel fee (home visits)
          </span>
          <div className="flex items-center gap-2 max-w-xs">
            <span className="text-muted text-sm">$</span>
            <input
              type="text"
              inputMode="decimal"
              value={travelFee}
              onChange={(e) => setTravelFee(e.target.value)}
              placeholder="0.00"
              className={`${inputClass} w-full`}
            />
          </div>
          <span className="block text-xs text-muted mt-1">
            Flat add-on only for lessons marked as a home visit (not applied
            retroactively). Slot changes affect upcoming lessons; override any
            single occurrence from the schedule. Per-student override on their
            page. Leave blank or 0 for none.
          </span>
        </label>

        <label className="text-sm">
          <span className="block text-xs font-semibold text-muted mb-1">
            Generate invoices (default dates)
          </span>
          <select
            value={cadence}
            onChange={(e) => {
              const next = e.target.value as InvoiceCadence;
              setCadence(next);
              if (next === "manual") setAutoDraft(false);
            }}
            className={`${inputClass} w-full`}
          >
            <option value="monthly">
              Previous calendar month (typical monthly billing)
            </option>
            <option value="manual">Month-to-date (1st through today)</option>
          </select>
          <span className="block text-xs text-muted mt-1">
            Pre-fills the Generate dialog&apos;s date range. Monthly auto-drafts are
            controlled by the checkbox below.
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={cadence === "monthly" && autoDraft}
            disabled={cadence === "manual"}
            onChange={(e) => setAutoDraft(e.target.checked)}
          />
          <span>
            <span className="font-medium">
              Auto-generate draft invoices each month
            </span>
            <span className="block text-xs text-muted">
              {cadence === "manual"
                ? "Auto-drafts always bill the previous calendar month. Choose Previous calendar month to enable."
                : "Creates drafts for the previous calendar month on days 1-3. You review and send them — nothing is sent automatically."}
            </span>
          </span>
        </label>

        <label className="text-sm">
          <span className="block text-xs font-semibold text-muted mb-1">
            Payment terms (days after sending)
          </span>
          <input
            type="number"
            min={0}
            max={120}
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
            className={`${inputClass} w-full max-w-xs`}
          />
          <span className="block text-xs text-muted mt-1">
            Invoices older than this get one reminder email.
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={remindersOn}
            onChange={(e) => setRemindersOn(e.target.checked)}
          />
          <span>
            <span className="font-medium">
              Send one reminder email for overdue invoices
            </span>
            <span className="block text-xs text-muted">
              Only applies to invoices sent after you turn this on. Older
              unpaid invoices are not chased.
            </span>
          </span>
        </label>

        <fieldset>
          <legend className="text-xs font-semibold text-muted mb-1">
            What appears on invoices?
          </legend>
          <div className="space-y-1.5 text-sm">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={billAttended}
                onChange={(e) => setBillAttended(e.target.checked)}
              />
              Attended lessons
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={billNoShow}
                onChange={(e) => setBillNoShow(e.target.checked)}
              />
              No-shows
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={billLateCancel}
                onChange={(e) => setBillLateCancel(e.target.checked)}
              />
              Late student cancellations
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={billTimelyCancel}
                onChange={(e) => setBillTimelyCancel(e.target.checked)}
              />
              Timely student cancellations
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={billTeacherCancel}
                onChange={(e) => setBillTeacherCancel(e.target.checked)}
              />
              Teacher cancellations
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={billMakeup}
                onChange={(e) => setBillMakeup(e.target.checked)}
              />
              Make-up lessons (redeeming a credit)
            </label>
          </div>
        </fieldset>

        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? "Saving..." : "Save Rates"}
          </Button>
          {message && <span className="text-xs text-muted">{message}</span>}
        </div>
      </form>
      {pending && (
        <RateStartDialog
          impact={pending.impact}
          currency={policy.currency || "USD"}
          busy={busy}
          error={dialogError}
          onSave={confirmStart}
          onCancel={() => setPending(null)}
        />
      )}
    </Card>
  );
}
