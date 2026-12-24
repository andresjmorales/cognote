import { formatMoney } from "@/lib/billing";
import { normalizeDurationRates, type StudioPolicy } from "@/lib/schedule";

/**
 * Dated rates.
 *
 * The database logs every rate change with the date it starts from (table
 * rate_changes, written by triggers). A lesson bills at the rates in effect on
 * its own date, so changing a rate never quietly reprices lessons already
 * taught. The live columns always hold the newest value.
 */

export type RateField =
  | "studio_rate"
  | "length_rates"
  | "studio_travel_fee"
  | "rate_basis"
  | "student_rate"
  | "student_travel_fee"
  | "slot_rate";

export interface RateChange {
  id: string;
  field: RateField;
  student_id: string | null;
  slot_id: string | null;
  old_value: unknown;
  new_value: unknown;
  /** YYYY-MM-DD: the first lesson date the new value applies to. */
  effective_from: string;
  changed_at: string;
}

/** Oldest first. Plain comparison: these are timestamps, not words. */
function byChangedAt(a: RateChange, b: RateChange): number {
  return a.changed_at < b.changed_at ? -1 : a.changed_at > b.changed_at ? 1 : 0;
}

/**
 * The value of one rate on a date, from its own changes (oldest first).
 * The newest change that had started by then wins; before the first change,
 * the value it replaced; with no changes, the live value.
 */
export function valueOn(changes: RateChange[], live: unknown, date: string): unknown {
  if (changes.length === 0) return live;
  for (let i = changes.length - 1; i >= 0; i--) {
    if (changes[i].effective_from <= date) return changes[i].new_value;
  }
  return changes[0].old_value;
}

/** What a studio's and a student's rates are now. */
export type StudioRates = Pick<
  StudioPolicy,
  "default_rate_cents" | "duration_rate_cents" | "travel_fee_cents" | "rate_basis"
>;

export interface LiveLessonRates {
  studio: StudioRates;
  studentId: string;
  studentRateCents: number | null;
  studentTravelFeeCents: number | null;
  /** Null when the lesson has no weekly slot. */
  slotId: string | null;
  slotRateCents: number | null;
}

export interface LessonRates {
  studio: StudioRates;
  studentRateCents: number | null;
  studentTravelFeeCents: number | null;
  slotRateCents: number | null;
}

function cents(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

/** Look up every rate a lesson needs, as of its date. */
export function createRateBook(changes: RateChange[]) {
  const byKey = new Map<string, RateChange[]>();
  for (const change of [...changes].sort(byChangedAt)) {
    const key = `${change.field}:${change.slot_id ?? change.student_id ?? ""}`;
    const list = byKey.get(key);
    if (list) list.push(change);
    else byKey.set(key, [change]);
  }
  const on = (field: RateField, owner: string, live: unknown, date: string) =>
    valueOn(byKey.get(`${field}:${owner}`) ?? [], live, date);

  return {
    ratesOn(live: LiveLessonRates, date: string): LessonRates {
      return {
        studio: {
          default_rate_cents: cents(
            on("studio_rate", "", live.studio.default_rate_cents, date)
          ),
          duration_rate_cents: normalizeDurationRates(
            on("length_rates", "", live.studio.duration_rate_cents, date)
          ),
          travel_fee_cents: cents(
            on("studio_travel_fee", "", live.studio.travel_fee_cents, date)
          ),
          rate_basis:
            on("rate_basis", "", live.studio.rate_basis, date) === "per_lesson"
              ? "per_lesson"
              : "per_hour",
        },
        studentRateCents: cents(
          on("student_rate", live.studentId, live.studentRateCents, date)
        ),
        studentTravelFeeCents: cents(
          on("student_travel_fee", live.studentId, live.studentTravelFeeCents, date)
        ),
        // A lesson whose slot was deleted carries the slot's rate itself.
        slotRateCents: live.slotId
          ? cents(on("slot_rate", live.slotId, live.slotRateCents, date))
          : live.slotRateCents,
      };
    },
  };
}

export type RateBook = ReturnType<typeof createRateBook>;

/** A proposed new value, before it is saved. */
export interface ProposedRates {
  /** Null = studio-wide. */
  studentId: string | null;
  values: Partial<Record<RateField, unknown>>;
}

/**
 * The log as it would read had the proposal been saved to start on `from`.
 * Used to show what a start date does before anything is written.
 */
export function withProposedRates(
  changes: RateChange[],
  proposed: ProposedRates,
  from: string
): RateChange[] {
  const added = (Object.keys(proposed.values) as RateField[]).map((field) => ({
    id: `proposed-${field}`,
    field,
    student_id: proposed.studentId,
    slot_id: null,
    old_value: null,
    new_value: proposed.values[field] ?? null,
    effective_from: from,
    changed_at: "9999-12-31T00:00:00+00:00",
  }));
  return [...changes, ...added];
}

/** One past lesson a new rate could reach. */
export interface RateImpactLesson {
  lessonId: string;
  studentName: string;
  /** YYYY-MM-DD */
  lessonDate: string;
  /**
   * ready: billed at the new rate by the next invoice run.
   * draft: on a draft invoice, which must be regenerated to pick it up.
   * waiting: not billable yet (no attendance, or no family to bill).
   */
  state: "ready" | "draft" | "waiting";
  /** Null when no rate applies, so the invoice would say one is missing. */
  beforeCents: number | null;
  afterCents: number | null;
}

/** Lessons a start date reaches, and what it does to their total. */
export function summarizeRateImpact(lessons: RateImpactLesson[], from: string) {
  const reached = lessons.filter((lesson) => lesson.lessonDate >= from);
  const ready = reached.filter((lesson) => lesson.state === "ready");
  return {
    readyCount: ready.length,
    draftCount: reached.filter((lesson) => lesson.state === "draft").length,
    waitingCount: reached.filter((lesson) => lesson.state === "waiting").length,
    beforeCents: ready.reduce((sum, l) => sum + (l.beforeCents ?? 0), 0),
    afterCents: ready.reduce((sum, l) => sum + (l.afterCents ?? 0), 0),
  };
}

export interface RateHistoryEntry {
  id: string;
  label: string;
  from: string;
  to: string;
  /** YYYY-MM-DD */
  effectiveFrom: string;
  changedAt: string;
  studioWide: boolean;
}

const FIELD_LABELS: Record<RateField, string> = {
  studio_rate: "Studio default rate",
  length_rates: "Studio rates by lesson length",
  studio_travel_fee: "Studio travel fee",
  rate_basis: "Studio pricing",
  student_rate: "Lesson rate",
  student_travel_fee: "Travel fee",
  slot_rate: "Weekly slot rate",
};

function formatRateValue(
  field: RateField,
  value: unknown,
  currency: string,
  perHour: boolean
): string {
  if (field === "rate_basis") return value === "per_lesson" ? "Per lesson" : "Per hour";
  if (field === "length_rates") {
    const rates = Object.entries(normalizeDurationRates(value));
    return rates.length === 0
      ? "None"
      : rates.map(([min, c]) => `${min} min ${formatMoney(c, currency)}`).join(", ");
  }
  if (typeof value !== "number") {
    return field === "studio_rate" || field === "studio_travel_fee"
      ? "None"
      : "Studio default";
  }
  const money = formatMoney(value, currency);
  return perHour && field.endsWith("_rate") ? `${money}/hr` : money;
}

/**
 * The changes that could have moved this student's price, newest first.
 * Studio lesson rates are left out while the student had a rate of their own,
 * and studio travel fees while they had their own travel fee.
 */
export function studentRateHistory(
  changes: RateChange[],
  student: {
    id: string;
    createdAt: string;
    rateCents: number | null;
    travelFeeCents: number | null;
  },
  studio: { currency: string; rateBasis: StudioPolicy["rate_basis"] }
): RateHistoryEntry[] {
  // Walk back from today's values, so each studio change is judged by what
  // the student had when it was made.
  let hasOwnRate = student.rateCents != null;
  let hasOwnTravelFee = student.travelFeeCents != null;
  const entries: RateHistoryEntry[] = [];

  for (const change of [...changes].sort(byChangedAt).reverse()) {
    const studioWide = change.student_id === null;
    if (studioWide) {
      if (change.changed_at < student.createdAt) continue;
      if (change.field === "studio_travel_fee" && hasOwnTravelFee) continue;
      if (
        (change.field === "studio_rate" || change.field === "length_rates") &&
        hasOwnRate
      ) {
        continue;
      }
    } else if (change.student_id !== student.id) {
      continue;
    } else if (change.field === "student_rate") {
      hasOwnRate = change.old_value != null;
    } else if (change.field === "student_travel_fee") {
      hasOwnTravelFee = change.old_value != null;
    }
    const format = (value: unknown) =>
      formatRateValue(
        change.field,
        value,
        studio.currency,
        studio.rateBasis === "per_hour"
      );
    entries.push({
      id: change.id,
      label: FIELD_LABELS[change.field],
      from: format(change.old_value),
      to: format(change.new_value),
      effectiveFrom: change.effective_from,
      changedAt: change.changed_at,
      studioWide,
    });
  }
  return entries;
}
