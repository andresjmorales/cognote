import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { getPolicy } from "@/lib/server/scheduling";
import { checkoutEventIsPaid, constructWebhookEvent } from "@/lib/payments";
import { createTeacherNotification } from "@/lib/server/notifications";
import { formatMoney, summarizePayments } from "@/lib/billing";
import { familyDisplayName } from "@/lib/guardians";
import { requestOrigin } from "@/lib/server/http";
import { oneToOne } from "@/lib/schedule";

/**
 * Stripe webhook per teacher (BYO keys).
 * URL: /api/webhooks/stripe/<teacherId>
 * Events: checkout.session.completed (card payments, paid at once) and
 * checkout.session.async_payment_succeeded (bank debits, which complete
 * "unpaid" and settle later) → insert payment + mark invoice paid.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ teacherId: string }> }
) {
  const { teacherId } = await params;
  const supabase = createServiceClient();
  const policy = await getPolicy(supabase, teacherId);

  if (!policy.stripe_secret_key || !policy.stripe_webhook_secret) {
    return NextResponse.json(
      { error: "Stripe webhook not configured for this teacher" },
      { status: 400 }
    );
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  const rawBody = await req.text();
  let event;
  try {
    event = constructWebhookEvent(
      rawBody,
      signature,
      policy.stripe_webhook_secret,
      policy.stripe_secret_key
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("Stripe webhook verify failed:", message);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    const session = event.data.object;
    if (!checkoutEventIsPaid(event.type, session.payment_status)) {
      // A delayed payment method: nothing has been collected yet.
      return NextResponse.json({ received: true, pending: true });
    }
    const invoiceId = session.metadata?.invoice_id;
    const metaTeacher = session.metadata?.teacher_id;

    if (!invoiceId || metaTeacher !== teacherId) {
      console.error("Stripe webhook: missing or mismatched metadata", {
        invoiceId,
        metaTeacher,
        teacherId,
      });
      return NextResponse.json({ received: true, skipped: true });
    }

    const { data: invoice } = await supabase
      .from("invoices")
      .select(
        `
        id, status, subtotal_cents, currency, teacher_id, period_start, period_end,
        guardians ( name, family_name ),
        payments ( amount_cents, external_id )
      `
      )
      .eq("id", invoiceId)
      .eq("teacher_id", teacherId)
      .single();

    if (!invoice) {
      return NextResponse.json({ received: true, skipped: true });
    }

    if (invoice.status !== "paid") {
      const amount =
        typeof session.amount_total === "number"
          ? session.amount_total
          : invoice.subtotal_cents;

      const externalId = session.payment_intent
        ? String(session.payment_intent)
        : session.id;

      const { error: paymentError } = await supabase.from("payments").insert({
        invoice_id: invoiceId,
        amount_cents: amount,
        method: "stripe",
        external_id: externalId,
        note: "Paid online",
      });
      // 23505 = duplicate webhook delivery already recorded this payment.
      if (paymentError && paymentError.code !== "23505") {
        console.error("Stripe webhook: payment insert failed", paymentError);
        return NextResponse.json({ error: "Payment record failed" }, { status: 500 });
      }

      // The link charged the balance at the time it was made; after earlier
      // partial payments that settles the invoice. Mark paid only once the
      // recorded payments actually cover it.
      const priorPayments = (
        (invoice.payments as
          | { amount_cents: number; external_id: string | null }[]
          | null) ?? []
      ).filter((p) => p.external_id !== externalId);
      const { settled } = summarizePayments(invoice.subtotal_cents, [
        ...priorPayments.map((p) => ({ amountCents: p.amount_cents })),
        { amountCents: amount },
      ]);

      await supabase
        .from("invoices")
        .update({
          ...(settled && {
            status: "paid",
            paid_at: new Date().toISOString(),
            payment_method: "stripe",
          }),
          stripe_checkout_session_id: session.id,
          stripe_payment_intent_id: session.payment_intent
            ? String(session.payment_intent)
            : null,
          // A completed session can't be paid again; drop the link if a
          // balance remains so the teacher makes a fresh one.
          stripe_checkout_url: settled ? (session.url ?? null) : null,
        })
        .eq("id", invoiceId)
        .eq("teacher_id", teacherId);

      const guardian = oneToOne(
        invoice.guardians as
          | { name: string; family_name: string | null }
          | { name: string; family_name: string | null }[]
          | null
      );
      const familyLabel = guardian
        ? familyDisplayName(guardian)
        : "Family";
      const amountLabel = formatMoney(amount, invoice.currency);
      const periodLabel = `${invoice.period_start} to ${invoice.period_end}`;

      await createTeacherNotification(supabase, {
        teacherId,
        type: "invoice_paid",
        title: `Payment received: ${amountLabel}`,
        body: [
          `Family: ${familyLabel}`,
          `Amount: ${amountLabel}`,
          `Period: ${periodLabel}`,
          "Method: Stripe (paid online)",
        ].join("\n"),
        href: `/billing/${invoiceId}`,
        origin: requestOrigin(req),
        policy,
      });
    }
  }

  return NextResponse.json({ received: true });
}
