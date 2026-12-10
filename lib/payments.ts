/**
 * Payments provider interface (mirrors lib/email.ts).
 *
 * Provider is per-teacher (`studio_policies.payment_provider`), not a
 * platform env var. Stripe SDK is only constructed when that teacher has
 * BYO keys. Manual is the zero-config default.
 */

import Stripe from "stripe";

export interface CheckoutSessionArgs {
  secretKey: string;
  invoiceId: string;
  teacherId: string;
  amountCents: number;
  currency: string;
  familyName: string;
  studioName: string;
  periodLabel: string;
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string | null;
}

export interface CheckoutSessionResult {
  sessionId: string;
  url: string;
}

export function createStripeClient(secretKey: string): Stripe {
  return new Stripe(secretKey, {
    apiVersion: "2026-06-24.dahlia",
    typescript: true,
  });
}

/** Pure params builder — tested so null/blank prefill omits customer_email. */
export function buildCheckoutSessionParams(
  args: Omit<CheckoutSessionArgs, "secretKey">
): Stripe.Checkout.SessionCreateParams {
  const studio = args.studioName.trim() || "Studio";
  return {
    mode: "payment",
    success_url: args.successUrl,
    cancel_url: args.cancelUrl,
    ...(args.customerEmail ? { customer_email: args.customerEmail } : {}),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: args.currency.toLowerCase(),
          unit_amount: args.amountCents,
          product_data: {
            name: `Invoice - ${args.periodLabel}`,
            description: `${studio} · ${args.familyName}`,
          },
        },
      },
    ],
    metadata: {
      invoice_id: args.invoiceId,
      teacher_id: args.teacherId,
    },
  };
}

export async function createCheckoutSession(
  args: CheckoutSessionArgs
): Promise<CheckoutSessionResult> {
  const stripe = createStripeClient(args.secretKey);
  const session = await stripe.checkout.sessions.create(
    buildCheckoutSessionParams(args)
  );

  if (!session.url) {
    throw new Error("Stripe Checkout Session created without a URL");
  }

  return { sessionId: session.id, url: session.url };
}

/**
 * Expire an open Checkout Session so its link can no longer be paid (e.g.
 * after a manual payment changed what is owed). Already completed or
 * expired sessions are left alone.
 */
export async function expireCheckoutSession(
  secretKey: string,
  sessionId: string
): Promise<void> {
  const stripe = createStripeClient(secretKey);
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.status === "open") {
    await stripe.checkout.sessions.expire(sessionId);
  }
}

export function constructWebhookEvent(
  payload: string | Buffer,
  signature: string,
  webhookSecret: string,
  secretKey: string
): Stripe.Event {
  const stripe = createStripeClient(secretKey);
  return stripe.webhooks.constructEvent(payload, signature, webhookSecret);
}

/**
 * Whether a Checkout webhook event means the money actually arrived.
 *
 * `checkout.session.completed` also fires for delayed methods (US bank
 * debits, SEPA, ...) while `payment_status` is still "unpaid"; those settle
 * days later with `checkout.session.async_payment_succeeded`, or fail.
 * Recording the payment on completion would mark an unpaid invoice paid.
 */
export function checkoutEventIsPaid(
  eventType: string,
  paymentStatus: string | null | undefined
): boolean {
  if (eventType === "checkout.session.async_payment_succeeded") return true;
  if (eventType !== "checkout.session.completed") return false;
  return paymentStatus === "paid" || paymentStatus === "no_payment_required";
}
