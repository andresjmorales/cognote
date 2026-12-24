import type {
  AttendanceStatus,
  InvoiceItemKind,
  InvoiceStatus,
} from "@/lib/supabase/types";
import type { StudioPolicy } from "@/lib/schedule";

/**
 * Billing derivation.
 *
 * Attendance → invoice items is a pure function of (attendance, policy, rates).
 * Policy is an input, never baked into attendance rows. Make-up lessons that
 * redeem a credit (makeup_for set) are non-billable by default so the
 * original cancellation and the make-up never both bill. Lessons covered by
 * a prepaid credit (lib/credits.ts) skip the lesson line but still bill any
 * travel fee.
 */

export interface RateSources {
  slotRateCents: number | null;
  studentDefaultRateCents: number | null;
  studioDefaultRateCents: number | null;
  /**
   * Flat studio rate for this lesson's duration; null = none. Leave it out to
   * use the policy's current one.
   */
  durationRateCents?: number | null;
}

export interface TravelFeeSources {
  studentTravelFeeCents: number | null;
  studioTravelFeeCents: number | null;
}

export interface BillableLessonInput {
  lessonId: string;
  studentId: string;
  studentName: string;
  guardianId: string | null;
  lessonDate: string;
  startsAt: string;
  durationMinutes: number;
  makeupFor: string | null;
  attendanceStatus: AttendanceStatus;
  noticeAt: string | null;
  rate: RateSources;
  /** How rates were priced on the lesson's date; the policy's if left out. */
  rateBasis?: StudioPolicy["rate_basis"];
  isHomeVisit?: boolean;
  travel?: TravelFeeSources;
}

export interface InvoiceItemDraft {
  kind: Exclude<InvoiceItemKind, "credit_package">;
  lessonId: string;
  /** YYYY-MM-DD, studio-local. */
  lessonDate: string;
  studentId: string;
  guardianId: string;
  description: string;
  quantity: number;
  unitCents: number;
  amountCents: number;
  /** True when the lesson is billable but no rate was configured. */
  missingRate: boolean;
}

/** Slot → student → studio. Returns null when nothing is set. */
export function resolveLessonRate(sources: RateSources): number | null {
  if (sources.slotRateCents != null && sources.slotRateCents >= 0) {
    return sources.slotRateCents;
  }
  if (
    sources.studentDefaultRateCents != null &&
    sources.studentDefaultRateCents >= 0
  ) {
    return sources.studentDefaultRateCents;
  }
  if (
    sources.studioDefaultRateCents != null &&
    sources.studioDefaultRateCents >= 0
  ) {
    return sources.studioDefaultRateCents;
  }
  return null;
}

/**
 * Student override → studio default. Returns null when nothing is set.
 * Zero is a valid “no fee” override.
 */
export function resolveTravelFeeCents(
  sources: TravelFeeSources
): number | null {
  if (
    sources.studentTravelFeeCents != null &&
    sources.studentTravelFeeCents >= 0
  ) {
    return sources.studentTravelFeeCents;
  }
  if (
    sources.studioTravelFeeCents != null &&
    sources.studioTravelFeeCents >= 0
  ) {
    return sources.studioTravelFeeCents;
  }
  return null;
}

export type ResolvedLessonCharge = {
  amountCents: number;
  missingRate: boolean;
  /** True when the charge came from a duration flat map (not hourly). */
  usedDurationFlat: boolean;
  /** Configured rate used for the /hr note when applicable. */
  unitRateCents: number | null;
};

/**
 * Slot → student → duration flat map → studio.
 * Slot/student/studio amounts use rate_basis; duration map amounts are always
 * flat for that length (studio packaging when no more-specific rate is set).
 */
export function resolveLessonCharge(
  sources: RateSources,
  durationMinutes: number,
  rateBasis: StudioPolicy["rate_basis"]
): ResolvedLessonCharge {
  if (sources.slotRateCents != null && sources.slotRateCents >= 0) {
    return {
      amountCents: lessonAmountCents(
        sources.slotRateCents,
        durationMinutes,
        rateBasis
      ),
      missingRate: false,
      usedDurationFlat: false,
      unitRateCents: sources.slotRateCents,
    };
  }
  if (
    sources.studentDefaultRateCents != null &&
    sources.studentDefaultRateCents >= 0
  ) {
    return {
      amountCents: lessonAmountCents(
        sources.studentDefaultRateCents,
        durationMinutes,
        rateBasis
      ),
      missingRate: false,
      usedDurationFlat: false,
      unitRateCents: sources.studentDefaultRateCents,
    };
  }
  if (sources.durationRateCents != null && sources.durationRateCents >= 0) {
    return {
      amountCents: sources.durationRateCents,
      missingRate: false,
      usedDurationFlat: true,
      unitRateCents: sources.durationRateCents,
    };
  }
  if (
    sources.studioDefaultRateCents != null &&
    sources.studioDefaultRateCents >= 0
  ) {
    return {
      amountCents: lessonAmountCents(
        sources.studioDefaultRateCents,
        durationMinutes,
        rateBasis
      ),
      missingRate: false,
      usedDurationFlat: false,
      unitRateCents: sources.studioDefaultRateCents,
    };
  }
  return {
    amountCents: 0,
    missingRate: true,
    usedDurationFlat: false,
    unitRateCents: null,
  };
}

/**
 * Whether a marked lesson should appear on an invoice under the given policy.
 * Unmarked lessons are never billable (caller should only pass marked ones).
 */
export function isBillable(
  lesson: Pick<
    BillableLessonInput,
    "attendanceStatus" | "noticeAt" | "startsAt" | "makeupFor"
  >,
  policy: StudioPolicy
): boolean {
  if (lesson.makeupFor && !policy.bill_makeup) {
    return false;
  }

  switch (lesson.attendanceStatus) {
    case "attended":
      return policy.bill_attended;
    case "no_show":
      return policy.bill_no_show;
    case "teacher_cancel":
      return policy.bill_teacher_cancel;
    case "student_cancel": {
      const windowMs = policy.cancellation_window_hours * 60 * 60 * 1000;
      const notice = lesson.noticeAt
        ? new Date(lesson.noticeAt).getTime()
        : Date.now();
      const timely = new Date(lesson.startsAt).getTime() - notice >= windowMs;
      return timely
        ? policy.bill_timely_student_cancel
        : policy.bill_late_student_cancel;
    }
  }
}

function statusLabel(status: AttendanceStatus): string {
  switch (status) {
    case "attended":
      return "Lesson";
    case "no_show":
      return "No-show";
    case "teacher_cancel":
      return "Teacher cancellation";
    case "student_cancel":
      return "Student cancellation";
  }
}

/** "2026-06-15" → "Jun 15, 2026" (a calendar date, no timezone shift). */
export function formatCalendarDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Charge for one lesson given a resolved rate and the studio's rate basis.
 * per_lesson: rate is the full lesson price.
 * per_hour: rate × (durationMinutes / 60), rounded to nearest cent.
 */
export function lessonAmountCents(
  rateCents: number,
  durationMinutes: number,
  rateBasis: StudioPolicy["rate_basis"]
): number {
  if (rateBasis === "per_hour") {
    return Math.round((rateCents * durationMinutes) / 60);
  }
  return rateCents;
}

/**
 * Derive draft invoice line items for a set of marked lessons.
 * Lessons without a guardian are skipped (nothing to invoice).
 * Billable lessons with no rate still produce a $0 line with missingRate.
 * Home visits may add a separate travel-fee line when a fee is configured.
 * Lessons in `creditedLessonIds` are paid by a prepaid credit: no lesson
 * line, but the travel fee still bills unless it is in
 * `travelInvoicedLessonIds` (already on an invoice).
 */
export function deriveInvoiceItems(
  lessons: BillableLessonInput[],
  policy: StudioPolicy,
  options: {
    creditedLessonIds?: ReadonlySet<string>;
    travelInvoicedLessonIds?: ReadonlySet<string>;
  } = {}
): InvoiceItemDraft[] {
  const items: InvoiceItemDraft[] = [];
  const credited = options.creditedLessonIds ?? new Set<string>();
  const travelInvoiced = options.travelInvoicedLessonIds ?? new Set<string>();

  for (const lesson of lessons) {
    if (!lesson.guardianId) continue;
    if (!isBillable(lesson, policy)) continue;
    const when = formatCalendarDate(lesson.lessonDate);
    if (!credited.has(lesson.lessonId)) {
      items.push(lessonItem(lesson, lesson.guardianId, when, policy));
    }

    if (
      lesson.isHomeVisit &&
      lesson.travel &&
      !travelInvoiced.has(lesson.lessonId)
    ) {
      const travelFee = resolveTravelFeeCents(lesson.travel);
      if (travelFee != null && travelFee > 0) {
        items.push({
          kind: "travel",
          lessonId: lesson.lessonId,
          lessonDate: lesson.lessonDate,
          studentId: lesson.studentId,
          guardianId: lesson.guardianId,
          description: `Travel fee - ${lesson.studentName}, ${when}`,
          quantity: 1,
          unitCents: travelFee,
          amountCents: travelFee,
          missingRate: false,
        });
      }
    }
  }

  return items;
}

function lessonItem(
  lesson: BillableLessonInput,
  guardianId: string,
  when: string,
  policy: StudioPolicy
): InvoiceItemDraft {
  const rateBasis = lesson.rateBasis ?? policy.rate_basis;
  const durationFlat =
    lesson.rate.durationRateCents !== undefined
      ? lesson.rate.durationRateCents
      : (policy.duration_rate_cents[lesson.durationMinutes] ?? null);
  const charge = resolveLessonCharge(
    { ...lesson.rate, durationRateCents: durationFlat },
    lesson.durationMinutes,
    rateBasis
  );
  const label = statusLabel(lesson.attendanceStatus);
  const makeup = lesson.makeupFor ? " (make-up)" : "";
  const rateNote =
    !charge.missingRate &&
    !charge.usedDurationFlat &&
    rateBasis === "per_hour" &&
    charge.unitRateCents != null
      ? ` @ ${formatMoney(charge.unitRateCents, policy.currency)}/hr`
      : "";

  return {
    kind: "lesson",
    lessonId: lesson.lessonId,
    lessonDate: lesson.lessonDate,
    studentId: lesson.studentId,
    guardianId,
    description: `${label}${makeup} - ${lesson.studentName}, ${when} (${lesson.durationMinutes} min${rateNote})`,
    quantity: 1,
    unitCents: charge.amountCents,
    amountCents: charge.amountCents,
    missingRate: charge.missingRate,
  };
}

/** Group draft items by guardian for one invoice per family. */
export function groupItemsByGuardian(
  items: InvoiceItemDraft[]
): Map<string, InvoiceItemDraft[]> {
  const map = new Map<string, InvoiceItemDraft[]>();
  for (const item of items) {
    const list = map.get(item.guardianId) ?? [];
    list.push(item);
    map.set(item.guardianId, list);
  }
  return map;
}

export function sumAmountCents(items: { amountCents: number }[]): number {
  return items.reduce((sum, i) => sum + i.amountCents, 0);
}

/** What a family still owes on an invoice; an overpayment shows as 0. */
export function invoiceBalance(subtotalCents: number, paidCents: number): number {
  return Math.max(0, subtotalCents - paidCents);
}

export interface PaymentSummary {
  paidCents: number;
  /** What the family still owes; never negative (overpayment shows as 0). */
  balanceCents: number;
  /** Payments cover the invoice, so it should read as paid. */
  settled: boolean;
}

/**
 * Paid / owed for an invoice. Status is derived from this: an invoice is
 * paid once its payments cover the subtotal, and a paid invoice whose
 * payments no longer cover it (a mistaken payment was removed) reopens.
 */
export function summarizePayments(
  subtotalCents: number,
  payments: { amountCents: number }[]
): PaymentSummary {
  const paidCents = sumAmountCents(payments);
  return {
    paidCents,
    balanceCents: invoiceBalance(subtotalCents, paidCents),
    settled: paidCents >= subtotalCents,
  };
}

/**
 * A draft can carry payments (issue #141), so its total can still change,
 * but never below what has already been paid. Returns the error to show, or
 * null when the new total is fine. The database enforces the same rule.
 */
export function draftTotalBelowPaidError(
  newSubtotalCents: number,
  paidCents: number,
  currency = "USD"
): string | null {
  if (newSubtotalCents >= paidCents) return null;
  return `${formatMoney(paidCents, currency)} is already paid on this invoice, so its total can't go below that. Remove a payment first.`;
}

/**
 * Why an invoice can't be deleted, or null when it can. Sent/paid history is
 * kept; a draft holding payments would take those payment records with it,
 * so they must be removed (or the invoice voided) first.
 */
export function invoiceDeleteError(invoice: {
  status: string;
  payments?: unknown[] | null;
}): string | null {
  if (invoice.status !== "draft" && invoice.status !== "void") {
    return "Only draft or void invoices can be deleted";
  }
  if (invoice.status === "draft" && (invoice.payments?.length ?? 0) > 0) {
    return "This draft has payments recorded. Remove them before deleting it.";
  }
  return null;
}

/**
 * Validate a manually recorded payment. `requested` null/undefined means
 * "pay the rest". Partial amounts are allowed; more than the balance is not,
 * so a typo can't silently overpay.
 */
export function resolveManualPaymentAmount(
  requested: number | null | undefined,
  balanceCents: number
): { ok: true; amountCents: number } | { ok: false; error: string } {
  if (balanceCents <= 0) {
    return { ok: false, error: "Nothing is owed on this invoice" };
  }
  if (requested == null) return { ok: true, amountCents: balanceCents };
  if (!Number.isInteger(requested) || requested <= 0) {
    return { ok: false, error: "Enter an amount greater than zero" };
  }
  if (requested > balanceCents) {
    return {
      ok: false,
      error: "Amount is more than the balance due",
    };
  }
  return { ok: true, amountCents: requested };
}

/** e.g. formatMoney(4500, "USD") → "$45.00" */
export function formatMoney(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(cents / 100);
}

/** Parse a dollars string like "45" or "45.00" into cents. */
export function dollarsToCents(value: string | number): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round(value * 100);
  }
  const trimmed = value.trim().replace(/^\$/, "");
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export function centsToDollarsInput(cents: number | null | undefined): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2);
}

const DAY_MS = 86_400_000;

/** When an invoice sent at `sentAt` becomes due under `termsDays`. */
export function invoiceDueAt(sentAt: string | Date, termsDays: number): Date {
  const sent = typeof sentAt === "string" ? new Date(sentAt) : sentAt;
  return new Date(sent.getTime() + termsDays * DAY_MS);
}

/** Whole days past due; <= 0 means not yet due. */
export function daysOverdue(
  sentAt: string | Date,
  termsDays: number,
  now: Date
): number {
  return Math.floor((now.getTime() - invoiceDueAt(sentAt, termsDays).getTime()) / DAY_MS);
}

export interface AgingInvoice {
  id: string;
  familyName: string;
  status: InvoiceStatus;
  /** Nullable in the database: an invoice can exist before it is sent. */
  sentAt: string | null;
  subtotalCents: number;
  paidCents: number;
}

export type AgingBucketKey =
  | "current"
  | "overdue1to14"
  | "overdue15to30"
  | "overdue31plus";

export interface AgingBuckets {
  buckets: Record<AgingBucketKey, { cents: number; invoices: AgingInvoice[] }>;
  /** Everything still owed, current and overdue. */
  totalCents: number;
  /** Overdue buckets only, so not-yet-due money can't read as overdue. */
  overdueCents: number;
}

/**
 * Outstanding balance grouped by how far past due it is. The status filter
 * lives here: only `sent` invoices are aged, because a void invoice keeps its
 * sentAt and subtotal while never collecting, and a draft or paid invoice is
 * not owed. A sent invoice with no sentAt, an unreadable sentAt, or nothing
 * left to pay is skipped. A partly paid invoice contributes its balance,
 * never its subtotal.
 */
export function agingBuckets(
  invoices: AgingInvoice[],
  termsDays: number,
  now: Date
): AgingBuckets {
  const buckets: AgingBuckets["buckets"] = {
    current: { cents: 0, invoices: [] },
    overdue1to14: { cents: 0, invoices: [] },
    overdue15to30: { cents: 0, invoices: [] },
    overdue31plus: { cents: 0, invoices: [] },
  };

  for (const invoice of invoices) {
    if (invoice.status !== "sent") continue;
    if (!invoice.sentAt) continue;
    const late = daysOverdue(invoice.sentAt, termsDays, now);
    if (!Number.isFinite(late)) continue;
    const balance = invoiceBalance(invoice.subtotalCents, invoice.paidCents);
    if (balance <= 0) continue;
    const key: AgingBucketKey =
      late <= 0 ? "current" : late <= 14 ? "overdue1to14" : late <= 30 ? "overdue15to30" : "overdue31plus";
    buckets[key].cents += balance;
    buckets[key].invoices.push(invoice);
  }

  const cents = (key: AgingBucketKey) => buckets[key].cents;

  return {
    buckets,
    totalCents: Object.values(buckets).reduce((sum, b) => sum + b.cents, 0),
    overdueCents: cents("overdue1to14") + cents("overdue15to30") + cents("overdue31plus"),
  };
}

/**
 * Monthly drafts run in a three-day window so a missed run self-heals and a
 * mid-month invocation is a no-op. Reads the day by splitting rather than by
 * slicing so "2026-12-1" is accepted instead of parsing to NaN.
 */
export function shouldDraftInvoicesOn(todayLocal: string): boolean {
  const day = Number(todayLocal.split("-")[2]);
  return Number.isInteger(day) && day >= 1 && day <= 3;
}

/**
 * On the last day of a month, the period the invoice-drafts cron bills the
 * next day; null on every other day. That is the last chance to mark
 * attendance before the drafts are made.
 */
export function attendanceNudgePeriod(
  todayLocal: string // YYYY-MM-DD
): { start: string; end: string } | null {
  const [y, m, d] = todayLocal.split("-").map(Number);
  if (d !== new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return { start: `${todayLocal.slice(0, 7)}-01`, end: todayLocal };
}

/**
 * Default date range pre-filled in Generate invoices.
 * monthly → previous full calendar month (typical “bill last month” workflow).
 * manual → 1st of current month through today (handy for mid-month / testing).
 * Teacher can always edit the dates before previewing.
 */
export function defaultInvoicePeriod(
  todayLocal: string, // YYYY-MM-DD
  cadence: "monthly" | "manual"
): { start: string; end: string } {
  const [y, m, d] = todayLocal.split("-").map(Number);
  if (cadence === "manual") {
    const start = `${y}-${String(m).padStart(2, "0")}-01`;
    return { start, end: todayLocal };
  }
  const prevMonth = m === 1 ? 12 : m - 1;
  const prevYear = m === 1 ? y - 1 : y;
  const start = `${prevYear}-${String(prevMonth).padStart(2, "0")}-01`;
  const lastDay = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  const end = `${prevYear}-${String(prevMonth).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  void d;
  return { start, end };
}

/** Mask a secret for display: sk_live_…abcd */
export function maskSecret(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value.length <= 8) return "••••••••";
  return `${value.slice(0, 7)}…${value.slice(-4)}`;
}

/**
 * Reject Stripe test/sandbox keys so teachers don't accidentally collect
 * real payments against a test account. Empty/null is allowed (not configured).
 * Returns an error message, or null when ok.
 */
export function validateLiveStripeKeys(opts: {
  secretKey?: string | null;
  publishableKey?: string | null;
}): string | null {
  const secret = opts.secretKey?.trim() || null;
  const publishable = opts.publishableKey?.trim() || null;

  if (secret) {
    if (secret.startsWith("sk_test_")) {
      return "Test/sandbox Stripe secret keys are not accepted. Paste a live Standard secret key (sk_live_…).";
    }
    if (secret.startsWith("rk_")) {
      return "Restricted keys (rk_…) are not used for studio tuition. Paste your Standard secret key (sk_live_…) from Developers → API keys.";
    }
    if (!secret.startsWith("sk_live_")) {
      return "Secret key must be a live Standard key starting with sk_live_.";
    }
  }
  if (publishable) {
    if (publishable.startsWith("pk_test_")) {
      return "Test/sandbox Stripe publishable keys are not accepted. Paste a live publishable key (pk_live_…).";
    }
    if (!publishable.startsWith("pk_live_")) {
      return "Publishable key must be a live Standard key starting with pk_live_.";
    }
  }
  return null;
}

export interface StripeKeyStatus {
  secretConfigured: boolean;
  secretMasked: string | null;
  publishableConfigured: boolean;
  publishableMasked: string | null;
  webhookConfigured: boolean;
  webhookMasked: string | null;
}

/** Build masked Stripe key status from a full policy (safe for client props). */
export function stripeStatusFromPolicy(policy: {
  stripe_secret_key: string | null;
  stripe_publishable_key: string | null;
  stripe_webhook_secret: string | null;
}): StripeKeyStatus {
  return {
    secretConfigured: !!policy.stripe_secret_key,
    secretMasked: maskSecret(policy.stripe_secret_key),
    publishableConfigured: !!policy.stripe_publishable_key,
    publishableMasked: maskSecret(policy.stripe_publishable_key),
    webhookConfigured: !!policy.stripe_webhook_secret,
    webhookMasked: maskSecret(policy.stripe_webhook_secret),
  };
}
