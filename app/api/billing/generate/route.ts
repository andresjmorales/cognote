import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { getPolicy } from "@/lib/server/scheduling";
import { createDraftInvoices, previewPeriodDrafts } from "@/lib/server/billing";
import { readJsonObject } from "@/lib/server/http";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Preview or create draft invoices for a period.
 * Body: { periodStart, periodEnd, commit?: boolean }
 *
 * Lessons already on a draft/sent/paid invoice are skipped (no double-billing).
 * Voided invoices free their lessons for a new generate. Lessons marked after
 * a family's invoice for the period was made join that draft, or go on a
 * second invoice when it was already sent. Billable lessons a
 * prepaid package covers use a credit instead of a line; on commit those
 * credits are recorded even for families with no invoice.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const user = await getSessionUser(supabase);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await readJsonObject(req);
  const periodStart = String(body.periodStart ?? "");
  const periodEnd = String(body.periodEnd ?? "");
  if (!DATE_RE.test(periodStart) || !DATE_RE.test(periodEnd)) {
    return NextResponse.json({ error: "Choose a start and end date" }, { status: 400 });
  }
  if (periodEnd < periodStart) {
    return NextResponse.json(
      { error: "End date must be on or after the start date" },
      { status: 400 }
    );
  }

  const policy = await getPolicy(supabase, user.id);

  try {
    if (!body.commit) {
      const preview = await previewPeriodDrafts(
        supabase, user.id, periodStart, periodEnd, policy
      );
      return NextResponse.json({
        periodStart,
        periodEnd,
        drafts: preview.drafts,
        totalFamilies: preview.drafts.length,
        totalCents: preview.totalCents,
        skippedAlreadyInvoiced: preview.skippedAlreadyInvoiced,
        noFamilyLessons: preview.noFamilyLessons,
        unmarkedLessons: preview.unmarkedLessons,
        creditsToUse: preview.creditsToUse,
      });
    }

    const result = await createDraftInvoices(
      supabase, user.id, periodStart, periodEnd, policy
    );
    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }
    const count = result.created.length + result.updated.length;
    if (count === 0 && result.notInvoiced.length > 0) {
      return NextResponse.json(
        {
          error:
            "These lessons are on days that already have a sent invoice. Add them by hand to another draft, or void that invoice and generate again.",
        },
        { status: 409 }
      );
    }
    if (count === 0 && result.creditsUsed > 0) {
      return NextResponse.json({
        created: [],
        updated: [],
        notInvoiced: [],
        count: 0,
        skippedAlreadyInvoiced: result.skippedAlreadyInvoiced,
        creditsUsed: result.creditsUsed,
      });
    }
    if (count === 0) {
      return NextResponse.json(
        {
          error:
            result.skippedAlreadyInvoiced > 0
              ? "All billable lessons in this period are already on another invoice"
              : "No billable lessons in this period",
        },
        { status: 400 }
      );
    }
    return NextResponse.json({
      created: result.created,
      updated: result.updated,
      notInvoiced: result.notInvoiced,
      count,
      skippedAlreadyInvoiced: result.skippedAlreadyInvoiced,
      creditsUsed: result.creditsUsed,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
