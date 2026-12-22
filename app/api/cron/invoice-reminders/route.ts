import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import type { StudioPolicy } from "@/lib/schedule";
import { daysOverdue } from "@/lib/billing";
import { fetchAllRows } from "@/lib/server/fetch-all";
import { sendInvoiceReminder } from "@/lib/server/invoice-reminder";
import { getPolicy } from "@/lib/server/scheduling";
import { authorizeCron, cronOrigin } from "@/lib/server/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Most invoices processed per run; the response says when it was cut. */
const CANDIDATE_LIMIT = 200;

interface CandidateRow {
  id: string;
  teacher_id: string;
  sent_at: string;
}

/**
 * Daily job: email the single reminder for invoices still unpaid past the
 * studio's payment terms. Each invoice is reminded at most once
 * (invoices.reminder_sent_at).
 */
export async function GET(req: NextRequest) {
  if (!authorizeCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createServiceClient();
  const now = new Date();
  const origin = cronOrigin(req);

  let unpaid: CandidateRow[];
  try {
    // Only studios that opted in. Reminders are opt-in, and unpaid invoices of
    // every other studio would otherwise fill the per-run limit.
    unpaid = await fetchAllRows<CandidateRow>(() =>
      supabase
        .from("invoices")
        .select("id, teacher_id, sent_at, teachers!inner ( studio_policies!inner () )")
        .eq("status", "sent")
        .is("reminder_sent_at", null)
        .not("sent_at", "is", null)
        .not("teachers.studio_policies.invoice_reminders_enabled_at", "is", null)
    );
  } catch (error) {
    console.error("invoice-reminders load:", error);
    return NextResponse.json({ error: "Failed to load invoices" }, { status: 500 });
  }

  // Read each studio's policy through getPolicy(): it decrypts the BYO secrets
  // and merges defaults, so the route never handles the raw row's ciphertext.
  // One read per teacher per run.
  const policyByTeacher = new Map<string, StudioPolicy>();
  for (const teacherId of new Set(unpaid.map((i) => i.teacher_id))) {
    policyByTeacher.set(teacherId, await getPolicy(supabase, teacherId));
  }

  const due = unpaid
    .filter((invoice) => {
      const policy = policyByTeacher.get(invoice.teacher_id)!;
      const enabledAt = policy.invoice_reminders_enabled_at;
      return (
        enabledAt !== null &&
        new Date(invoice.sent_at) >= new Date(enabledAt) &&
        daysOverdue(invoice.sent_at, policy.payment_terms_days, now) >= 1
      );
    })
    .sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  const candidates = due.slice(0, CANDIDATE_LIMIT);

  let sent = 0;
  let skipped = 0;
  const failures: { invoiceId: string; reason: string }[] = [];

  for (const { id: invoiceId, teacher_id: teacherId } of candidates) {
    try {
      const result = await sendInvoiceReminder(supabase, {
        invoiceId,
        teacherId,
        origin,
        now,
      });
      if (result.status === "sent") sent += 1;
      else {
        skipped += 1;
        if (result.status === "failed") {
          failures.push({ invoiceId, reason: result.reason ?? "failed" });
        }
      }
    } catch (err) {
      failures.push({
        invoiceId,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return NextResponse.json({
    candidates: candidates.length,
    // Observable, not silent: the rest are picked up by the next run.
    truncated: due.length > candidates.length,
    sent,
    skipped,
    failures,
  });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
