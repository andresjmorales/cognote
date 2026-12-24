import type { SupabaseClient } from "@supabase/supabase-js";
import {
  deriveInvoiceItems,
  groupItemsByGuardian,
  isBillable,
  sumAmountCents,
  type BillableLessonInput,
  type InvoiceItemDraft,
} from "@/lib/billing";
import {
  allocateCredits,
  type CreditCandidate,
  type CreditPackageInput,
} from "@/lib/credits";
import { createRateBook, type RateBook } from "@/lib/rate-history";
import { loadCreditInputs, recordRedemptions } from "@/lib/server/credits";
import { loadRateChanges } from "@/lib/server/rate-changes";
import type { StudioPolicy } from "@/lib/schedule";
import { oneToOne } from "@/lib/schedule";
import type { AttendanceStatus, InvoiceStatus } from "@/lib/supabase/types";
import {
  CLEARED_CHECKOUT_LINK,
  expireStaleCheckoutLink,
} from "@/lib/server/checkout-link";
import { fetchAllRows } from "@/lib/server/fetch-all";
import {
  loadUnmarkedLessons,
  type UnmarkedLesson,
} from "@/lib/server/unmarked-lessons";

/** A lesson with everything billing needs to price it. */
export interface LessonRow {
  id: string;
  student_id: string;
  lesson_date: string;
  starts_at: string;
  duration_minutes: number;
  makeup_for: string | null;
  slot_id: string | null;
  is_home_visit: boolean | null;
  kept_slot_rate_cents: number | null;
  students:
    | {
        id: string;
        name: string;
        guardian_id: string | null;
        archived_at: string | null;
        default_rate_cents: number | null;
        travel_fee_cents: number | null;
      }
    | {
        id: string;
        name: string;
        guardian_id: string | null;
        archived_at: string | null;
        default_rate_cents: number | null;
        travel_fee_cents: number | null;
      }[]
    | null;
  lesson_slots:
    | { rate_cents: number | null }
    | { rate_cents: number | null }[]
    | null;
  attendance:
    | { status: AttendanceStatus; notice_at: string | null }[]
    | { status: AttendanceStatus; notice_at: string | null }
    | null;
}

export const LESSON_ROW_SELECT = `
  id, student_id, lesson_date, starts_at, duration_minutes, makeup_for, slot_id, is_home_visit,
  kept_slot_rate_cents,
  students ( id, name, guardian_id, archived_at, default_rate_cents, travel_fee_cents ),
  lesson_slots ( rate_cents ),
  attendance!lesson_id ( status, notice_at )
`;

export interface DerivePeriodOptions {
  /** Only include lessons for this family. */
  guardianId?: string;
  /**
   * Lesson IDs already on a non-void invoice. Skipped to prevent double-billing.
   * Pass an empty set to include everything (e.g. regenerate owning those lessons).
   */
  excludeLessonIds?: Set<string>;
  /** Lessons whose travel fee is already on a non-void invoice. */
  travelInvoicedLessonIds?: Set<string>;
  /**
   * Prepaid credits (lib/server/credits.ts loadCreditInputs). Lessons already
   * redeemed skip their lesson line; billable lessons a package covers get a
   * new credit, returned in `newRedemptions` for the caller to record.
   */
  credits?: {
    packages: CreditPackageInput[];
    redeemedLessonIds: Set<string>;
  };
}

/** A student with billable lessons in the period but no family to bill. */
export interface NoFamilyStudentLessons {
  studentId: string;
  studentName: string;
  lessonCount: number;
}

export interface DerivedPeriod {
  items: InvoiceItemDraft[];
  skippedAlreadyInvoiced: number;
  /**
   * Billable lessons left off every invoice because the student has no family
   * (practice-only students). Invoices belong to a family, so these can't be
   * billed until the student is linked to one.
   */
  noFamilyLessons: NoFamilyStudentLessons[];
  /** lessonId → packageId for lessons newly covered by a credit. */
  newRedemptions: Map<string, string>;
  /** Lessons newly covered by a credit, per guardian. */
  creditedByGuardian: Map<string, number>;
}

/**
 * Lesson IDs that already appear on a draft/sent/paid invoice for this teacher.
 * Void invoices do not reserve lessons. Optionally ignore one invoice (regenerate).
 * `kind` picks the line: "lesson" (default) for the lesson charge, "travel"
 * for its travel fee. They differ when a prepaid credit paid the lesson.
 */
export async function getInvoicedLessonIds(
  supabase: SupabaseClient,
  teacherId: string,
  opts?: {
    exceptInvoiceId?: string;
    kind?: "lesson" | "travel";
    /** Defaults to every live status. */
    statuses?: InvoiceStatus[];
  }
): Promise<Set<string>> {
  // Paged: a studio's whole billing history, and a lesson missing from the
  // answer would be offered for billing again.
  const rows = await fetchAllRows<{
    id: string;
    lesson_id: string | null;
    invoices: { id: string } | { id: string }[] | null;
  }>(() =>
    supabase
      .from("invoice_items")
      .select("id, lesson_id, invoices!inner ( id, teacher_id, status )")
      .not("lesson_id", "is", null)
      .eq("kind", opts?.kind ?? "lesson")
      .eq("invoices.teacher_id", teacherId)
      .in("invoices.status", opts?.statuses ?? ["draft", "sent", "paid"])
  );

  const ids = new Set<string>();
  for (const row of rows) {
    const invoice = oneToOne(row.invoices);
    if (!invoice) continue;
    if (opts?.exceptInvoiceId && invoice.id === opts.exceptInvoiceId) continue;
    if (row.lesson_id) ids.add(row.lesson_id);
  }
  return ids;
}

/**
 * Load marked lessons in [periodStart, periodEnd] and derive draft invoice
 * items under the teacher's billing policy, applying prepaid credits. Each
 * lesson is priced at the rates in effect on its date.
 */
export async function derivePeriodItems(
  supabase: SupabaseClient,
  teacherId: string,
  periodStart: string,
  periodEnd: string,
  policy: StudioPolicy,
  options: DerivePeriodOptions = {}
): Promise<DerivedPeriod> {
  const [lessons, rateChanges] = await Promise.all([
    fetchAllRows<LessonRow>(() =>
      supabase
        .from("lessons")
        .select(LESSON_ROW_SELECT)
        .eq("teacher_id", teacherId)
        .gte("lesson_date", periodStart)
        .lte("lesson_date", periodEnd)
    ),
    loadRateChanges(supabase, teacherId),
  ]);
  return deriveItems(lessons, createRateBook(rateChanges), policy, options);
}

/** derivePeriodItems without the reads: each lesson at its own date's rates. */
export function deriveItems(
  lessons: LessonRow[],
  rateBook: RateBook,
  policy: StudioPolicy,
  options: DerivePeriodOptions = {}
): DerivedPeriod {
  // Pages come back in id order; invoices list lessons by date.
  lessons = [...lessons].sort((a, b) => a.starts_at.localeCompare(b.starts_at));

  const exclude = options.excludeLessonIds ?? new Set<string>();
  let skippedAlreadyInvoiced = 0;
  const inputs: BillableLessonInput[] = [];

  for (const raw of lessons) {
    const attendance = oneToOne(raw.attendance);
    if (!attendance) continue;
    const student = oneToOne(raw.students);
    if (!student) continue;
    if (options.guardianId && student.guardian_id !== options.guardianId) {
      continue;
    }
    if (exclude.has(raw.id)) {
      skippedAlreadyInvoiced += 1;
      continue;
    }
    const slot = oneToOne(raw.lesson_slots);
    // Snapshot on the lesson only — never inherit the live slot flag, so
    // toggling a weekly slot's home-visit setting does not rewrite past
    // occurrences when regenerating invoices.
    const isHomeVisit = Boolean(raw.is_home_visit);
    const rates = rateBook.ratesOn(
      {
        studio: policy,
        studentId: student.id,
        studentRateCents: student.default_rate_cents,
        studentTravelFeeCents: student.travel_fee_cents,
        slotId: slot ? raw.slot_id : null,
        slotRateCents: slot ? slot.rate_cents : raw.kept_slot_rate_cents,
      },
      raw.lesson_date
    );

    inputs.push({
      lessonId: raw.id,
      studentId: student.id,
      studentName: student.name,
      guardianId: student.guardian_id,
      lessonDate: raw.lesson_date,
      startsAt: raw.starts_at,
      durationMinutes: raw.duration_minutes,
      makeupFor: raw.makeup_for,
      attendanceStatus: attendance.status,
      noticeAt: attendance.notice_at,
      isHomeVisit,
      rate: {
        slotRateCents: rates.slotRateCents,
        studentDefaultRateCents: rates.studentRateCents,
        studioDefaultRateCents: rates.studio.default_rate_cents,
        durationRateCents:
          rates.studio.duration_rate_cents[raw.duration_minutes] ?? null,
      },
      rateBasis: rates.studio.rate_basis,
      travel: {
        studentTravelFeeCents: rates.studentTravelFeeCents,
        studioTravelFeeCents: rates.studio.travel_fee_cents,
      },
    });
  }

  const noFamilyByStudent = new Map<string, NoFamilyStudentLessons>();
  for (const lesson of inputs) {
    if (lesson.guardianId || !isBillable(lesson, policy)) continue;
    const entry = noFamilyByStudent.get(lesson.studentId) ?? {
      studentId: lesson.studentId,
      studentName: lesson.studentName,
      lessonCount: 0,
    };
    entry.lessonCount += 1;
    noFamilyByStudent.set(lesson.studentId, entry);
  }
  const noFamilyLessons = [...noFamilyByStudent.values()].sort((a, b) =>
    a.studentName.localeCompare(b.studentName)
  );

  const redeemed = options.credits?.redeemedLessonIds ?? new Set<string>();
  const billable = inputs.filter(
    (lesson) => lesson.guardianId && isBillable(lesson, policy)
  );
  const candidates: CreditCandidate[] = billable
    .filter((lesson) => !redeemed.has(lesson.lessonId))
    .map((lesson) => ({
      lessonId: lesson.lessonId,
      studentId: lesson.studentId,
      lessonDate: lesson.lessonDate,
      startsAt: lesson.startsAt,
      durationMinutes: lesson.durationMinutes,
    }));
  const newRedemptions = options.credits
    ? allocateCredits(candidates, options.credits.packages)
    : new Map<string, string>();

  const creditedLessonIds = new Set([...redeemed, ...newRedemptions.keys()]);
  const creditedByGuardian = new Map<string, number>();
  for (const lesson of billable) {
    if (!newRedemptions.has(lesson.lessonId)) continue;
    const guardianId = lesson.guardianId!;
    creditedByGuardian.set(
      guardianId,
      (creditedByGuardian.get(guardianId) ?? 0) + 1
    );
  }

  return {
    items: deriveInvoiceItems(inputs, policy, {
      creditedLessonIds,
      travelInvoicedLessonIds: options.travelInvoicedLessonIds,
    }),
    skippedAlreadyInvoiced,
    noFamilyLessons,
    newRedemptions,
    creditedByGuardian,
  };
}

/**
 * The three lookups every caller needs before deriving: lessons already
 * invoiced (lesson and travel lines separately), and prepaid credit inputs.
 */
export async function deriveForPeriod(
  supabase: SupabaseClient,
  teacherId: string,
  periodStart: string,
  periodEnd: string,
  policy: StudioPolicy
): Promise<DerivedPeriod> {
  const [excludeLessonIds, travelInvoicedLessonIds, credits] = await Promise.all([
    getInvoicedLessonIds(supabase, teacherId),
    getInvoicedLessonIds(supabase, teacherId, { kind: "travel" }),
    loadCreditInputs(supabase, teacherId),
  ]);

  return derivePeriodItems(supabase, teacherId, periodStart, periodEnd, policy, {
    excludeLessonIds,
    travelInvoicedLessonIds,
    credits,
  });
}

export interface DraftInvoiceSummary {
  guardianId: string;
  familyName: string;
  subtotalCents: number;
  missingRateCount: number;
  creditedLessonCount: number;
}

export interface CreateDraftInvoicesResult {
  created: string[];
  /** Existing drafts for the same family and period that gained lessons. */
  updated: string[];
  /** Families whose lessons could not be put on any invoice. */
  notInvoiced: string[];
  skippedAlreadyInvoiced: number;
  creditsUsed: number;
  error?: string;
}

interface PeriodInvoice {
  id: string;
  guardian_id: string;
  status: InvoiceStatus;
  created_at: string;
  stripe_checkout_session_id: string | null;
}

/**
 * The live lesson invoice each family already has for exactly this period.
 * The database allows one, so lessons marked after it was made need another
 * home (see placeLateLessons).
 */
async function loadPeriodInvoices(
  supabase: SupabaseClient,
  teacherId: string,
  periodStart: string,
  periodEnd: string,
  guardianIds: string[]
): Promise<Map<string, PeriodInvoice>> {
  if (guardianIds.length === 0) return new Map();
  const { data, error } = await supabase
    .from("invoices")
    .select("id, guardian_id, status, created_at, stripe_checkout_session_id")
    .eq("teacher_id", teacherId)
    .eq("source", "lessons")
    .eq("period_start", periodStart)
    .eq("period_end", periodEnd)
    .in("guardian_id", guardianIds)
    .in("status", ["draft", "sent", "paid"]);
  if (error) throw new Error(error.message);
  return new Map(
    ((data ?? []) as PeriodInvoice[]).map((row) => [row.guardian_id, row])
  );
}

function invoiceItemRows(
  invoiceId: string,
  items: InvoiceItemDraft[],
  firstSortOrder = 0
) {
  return items.map((item, idx) => ({
    invoice_id: invoiceId,
    lesson_id: item.lessonId,
    kind: item.kind,
    description: item.description,
    quantity: item.quantity,
    unit_cents: item.unitCents,
    amount_cents: item.amountCents,
    sort_order: firstSortOrder + idx,
  }));
}

type InsertInvoiceResult =
  | { ok: true; id: string }
  | { ok: false; duplicate: true }
  | { ok: false; duplicate: false; error: string };

/** One draft with its lines, or nothing at all. */
async function insertDraftInvoice(
  supabase: SupabaseClient,
  args: {
    teacherId: string;
    guardianId: string;
    periodStart: string;
    periodEnd: string;
    currency: string;
    items: InvoiceItemDraft[];
  }
): Promise<InsertInvoiceResult> {
  const { data: invoice, error } = await supabase
    .from("invoices")
    .insert({
      teacher_id: args.teacherId,
      guardian_id: args.guardianId,
      period_start: args.periodStart,
      period_end: args.periodEnd,
      status: "draft",
      source: "lessons",
      subtotal_cents: sumAmountCents(args.items),
      currency: args.currency,
    })
    .select("id")
    .single();
  if (error?.code === "23505") return { ok: false, duplicate: true };
  if (error || !invoice) {
    return {
      ok: false,
      duplicate: false,
      error: error?.message ?? "Failed to create invoice",
    };
  }

  const { error: itemsError } = await supabase
    .from("invoice_items")
    .insert(invoiceItemRows(invoice.id, args.items));
  if (itemsError) {
    await supabase.from("invoices").delete().eq("id", invoice.id);
    return { ok: false, duplicate: false, error: itemsError.message };
  }
  return { ok: true, id: invoice.id };
}

/** An empty draft this young is another run's, still waiting for its lines. */
const IN_FLIGHT_DRAFT_MS = 60_000;

/** Add lines to a draft, leaving the ones it has (and any edits) alone. */
async function appendToDraft(
  supabase: SupabaseClient,
  teacherId: string,
  invoice: PeriodInvoice,
  items: InvoiceItemDraft[]
): Promise<{ added: boolean; error?: string }> {
  // Re-read what is invoiced now: a run at the same moment may have just
  // written these same lessons.
  const [lessonIds, travelIds, { data: existing, error }] = await Promise.all([
    getInvoicedLessonIds(supabase, teacherId),
    getInvoicedLessonIds(supabase, teacherId, { kind: "travel" }),
    supabase
      .from("invoice_items")
      .select("amount_cents, sort_order")
      .eq("invoice_id", invoice.id),
  ]);
  if (error) return { added: false, error: error.message };
  const lines = (existing ?? []) as { amount_cents: number; sort_order: number }[];
  if (
    lines.length === 0 &&
    Date.now() - Date.parse(invoice.created_at) < IN_FLIGHT_DRAFT_MS
  ) {
    return { added: false };
  }
  const fresh = items.filter(
    (item) => !(item.kind === "travel" ? travelIds : lessonIds).has(item.lessonId)
  );
  if (fresh.length === 0) return { added: false };

  // Total first, and only while it is still a draft: if the invoice was sent
  // a moment ago this changes nothing and no line is added to it.
  const oldTotal = lines.reduce((sum, line) => sum + line.amount_cents, 0);
  const { data: updated, error: updateError } = await supabase
    .from("invoices")
    .update({
      subtotal_cents: oldTotal + sumAmountCents(fresh),
      // A pay link made before this charges the old total; retire it.
      ...CLEARED_CHECKOUT_LINK,
    })
    .eq("id", invoice.id)
    .eq("teacher_id", teacherId)
    .eq("status", "draft")
    .select("id");
  if (updateError) return { added: false, error: updateError.message };
  if (!updated?.length) {
    return { added: false, error: "That invoice was just sent. Preview again." };
  }

  const nextSortOrder =
    lines.reduce((max, line) => Math.max(max, line.sort_order), -1) + 1;
  const { error: itemsError } = await supabase
    .from("invoice_items")
    .insert(invoiceItemRows(invoice.id, fresh, nextSortOrder));
  if (itemsError) {
    await supabase
      .from("invoices")
      .update({ subtotal_cents: oldTotal })
      .eq("id", invoice.id)
      .eq("status", "draft");
    return { added: false, error: itemsError.message };
  }

  if (invoice.stripe_checkout_session_id) {
    await expireStaleCheckoutLink(
      supabase,
      teacherId,
      invoice.stripe_checkout_session_id,
      "late lessons added to a draft"
    );
  }
  return { added: true };
}

/** First and last lesson date on these lines. */
function lessonDateSpan(items: InvoiceItemDraft[]): { start: string; end: string } {
  const dates = items.map((item) => item.lessonDate).sort();
  return { start: dates[0], end: dates[dates.length - 1] };
}

type LatePlacement =
  | { created: string }
  | { updated: string }
  | { error: string }
  /** Another run put them on the draft a moment ago. */
  | "covered"
  | null;

/**
 * Lessons marked after the family's invoice for the period was made. A draft
 * simply gains them. A sent or paid invoice is frozen, so they go on a second
 * one, dated by the lessons themselves. Null when neither is possible.
 */
async function placeLateLessons(
  supabase: SupabaseClient,
  args: {
    teacherId: string;
    guardianId: string;
    periodStart: string;
    periodEnd: string;
    currency: string;
    items: InvoiceItemDraft[];
  }
): Promise<LatePlacement> {
  const { teacherId, guardianId, items } = args;
  let period = { start: args.periodStart, end: args.periodEnd };
  const span = lessonDateSpan(items);

  for (;;) {
    const existing = (
      await loadPeriodInvoices(supabase, teacherId, period.start, period.end, [
        guardianId,
      ])
    ).get(guardianId);
    if (existing?.status === "draft") {
      const result = await appendToDraft(supabase, teacherId, existing, items);
      if (result.error) return { error: result.error };
      return result.added ? { updated: existing.id } : "covered";
    }
    // Already tried the narrow period, or it is the same one.
    if (!existing || (period.start === span.start && period.end === span.end)) {
      return null;
    }
    period = span;
    const inserted = await insertDraftInvoice(supabase, {
      ...args,
      periodStart: span.start,
      periodEnd: span.end,
    });
    if (inserted.ok) return { created: inserted.id };
    if (!inserted.duplicate) return { error: inserted.error };
  }
}

/**
 * Create one DRAFT invoice per family with billable lessons in the period, and
 * record any prepaid credit redemptions the period consumed.
 *
 * Credits are recorded FIRST: the database refuses a redemption for a lesson
 * that is already invoiced, so writing the lines first would fail the run. A
 * period can legitimately consume credits and produce no invoices at all.
 *
 * Never sends. Draft is the only editable invoice state, so a wrong auto-sent
 * invoice would be permanently wrong.
 */
export async function createDraftInvoices(
  supabase: SupabaseClient,
  teacherId: string,
  periodStart: string,
  periodEnd: string,
  policy: StudioPolicy,
  opts: { skipAlreadyDrafted?: boolean } = {}
): Promise<CreateDraftInvoicesResult> {
  const { items, skippedAlreadyInvoiced, newRedemptions } =
    await deriveForPeriod(supabase, teacherId, periodStart, periodEnd, policy);

  const groups = groupItemsByGuardian(items);
  let guardianIds = [...groups.keys()];

  if (opts.skipAlreadyDrafted && guardianIds.length) {
    // Belt and braces beside the lesson-level gate, for the cron only: the
    // teacher's own commit route must stay able to replace an invoice they
    // voided. ANY status counts here (void included), because the question is
    // whether this family+period was already attempted, and two overlapping
    // runs can both find an empty covered-lesson set.
    const { data: existing, error: existingError } = await supabase
      .from("invoices")
      .select("guardian_id")
      .eq("teacher_id", teacherId)
      .eq("period_start", periodStart)
      .eq("period_end", periodEnd)
      .in("guardian_id", guardianIds);
    if (existingError) throw new Error(existingError.message);
    const covered = new Set(
      (existing ?? []).map((row) => row.guardian_id as string)
    );
    guardianIds = guardianIds.filter((id) => !covered.has(id));
  }

  const redemptionError = await recordRedemptions(supabase, teacherId, newRedemptions);
  if (redemptionError) {
    return {
      created: [],
      updated: [],
      notInvoiced: [],
      skippedAlreadyInvoiced,
      creditsUsed: 0,
      error: redemptionError,
    };
  }

  const created: string[] = [];
  const updated: string[] = [];
  const notInvoiced: string[] = [];
  const result = (error?: string): CreateDraftInvoicesResult => ({
    created,
    updated,
    notInvoiced,
    skippedAlreadyInvoiced,
    creditsUsed: newRedemptions.size,
    ...(error !== undefined && { error }),
  });

  for (const guardianId of guardianIds) {
    const args = {
      teacherId,
      guardianId,
      periodStart,
      periodEnd,
      currency: policy.currency,
      items: groups.get(guardianId)!,
    };
    const inserted = await insertDraftInvoice(supabase, args);
    if (inserted.ok) {
      created.push(inserted.id);
      continue;
    }
    if (!inserted.duplicate) return result(inserted.error);

    // The live-invoice unique index says this family+period already has an
    // invoice. For the cron that is a concurrent run between the gate above
    // and this insert: the outcome it wanted, so carry on. For the teacher it
    // also means lessons marked after that invoice was made.
    if (opts.skipAlreadyDrafted) continue;
    const placed = await placeLateLessons(supabase, args);
    if (!placed) notInvoiced.push(guardianId);
    else if (placed === "covered") continue;
    else if ("error" in placed) return result(placed.error);
    else if ("created" in placed) created.push(placed.created);
    else updated.push(placed.updated);
  }

  return result();
}

export interface PreviewPeriodResult {
  drafts: (DraftInvoiceSummary & {
    /**
     * Set when the family already has an invoice for this period: these
     * lessons join it (a draft) or go on a second invoice (sent or paid).
     */
    existingInvoice: "draft" | "sent" | null;
    periodStart: string;
    periodEnd: string;
    currency: string;
    items: InvoiceItemDraft[];
  })[];
  totalCents: number;
  skippedAlreadyInvoiced: number;
  noFamilyLessons: NoFamilyStudentLessons[];
  /** Past lessons in the period left out because attendance isn't marked. */
  unmarkedLessons: UnmarkedLesson[];
  creditsToUse: number;
}

export async function previewPeriodDrafts(
  supabase: SupabaseClient,
  teacherId: string,
  periodStart: string,
  periodEnd: string,
  policy: StudioPolicy
): Promise<PreviewPeriodResult> {
  const [result, unmarkedLessons] = await Promise.all([
    deriveForPeriod(supabase, teacherId, periodStart, periodEnd, policy),
    loadUnmarkedLessons(supabase, teacherId, periodStart, periodEnd),
  ]);
  const groups = groupItemsByGuardian(result.items);
  const guardianIds = [...groups.keys()];

  const [{ data: guardians }, periodInvoices] = await Promise.all([
    guardianIds.length
      ? supabase
          .from("guardians")
          .select("id, name, family_name")
          .eq("teacher_id", teacherId)
          .in("id", guardianIds)
      : { data: [] },
    loadPeriodInvoices(supabase, teacherId, periodStart, periodEnd, guardianIds),
  ]);

  const nameById = new Map(
    (guardians ?? []).map((g) => [g.id as string, (g.family_name?.trim() || g.name) as string])
  );

  const drafts = guardianIds.map((guardianId) => {
    const items = groups.get(guardianId)!;
    const existing = periodInvoices.get(guardianId);
    return {
      guardianId,
      existingInvoice: existing
        ? existing.status === "draft"
          ? ("draft" as const)
          : ("sent" as const)
        : null,
      familyName: nameById.get(guardianId) ?? "Family",
      periodStart,
      periodEnd,
      currency: policy.currency,
      subtotalCents: sumAmountCents(items),
      missingRateCount: items.filter((i) => i.missingRate).length,
      creditedLessonCount: result.creditedByGuardian.get(guardianId) ?? 0,
      items,
    };
  });

  return {
    drafts,
    totalCents: drafts.reduce((sum, d) => sum + d.subtotalCents, 0),
    skippedAlreadyInvoiced: result.skippedAlreadyInvoiced,
    noFamilyLessons: result.noFamilyLessons,
    unmarkedLessons,
    creditsToUse: result.newRedemptions.size,
  };
}
