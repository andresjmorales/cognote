import type { AttendanceStatus } from "@/lib/supabase/types";
import type { NamingSystem } from "@/lib/symbols";

/**
 * Scheduling helpers.
 *
 * Slots store LOCAL day/time; the studio's IANA timezone lives on
 * studio_policies. Each occurrence is converted to a concrete UTC instant
 * individually, so a 4:00 PM Tuesday lesson stays 4:00 PM local across DST.
 */

export type InvoiceCadence = "monthly" | "manual";
export type PaymentProvider = "manual" | "stripe";
export type RateBasis = "per_lesson" | "per_hour";

export interface StudioPolicy {
  studio_name: string;
  studio_website: string;
  studio_contact: string;
  studio_info: string;
  /** Subject/instrument for calendar feed titles; empty = neutral "Lesson". */
  lesson_label: string;
  /** Note-value vocabulary used in symbols, quizzes, and flashcards. */
  note_naming_system: NamingSystem;
  timezone: string;
  lesson_duration_options: number[];
  cancellation_window_hours: number;
  timely_cancel_earns_makeup: boolean;
  late_cancel_earns_makeup: boolean;
  no_show_earns_makeup: boolean;
  teacher_cancel_earns_makeup: boolean;
  makeup_credit_expiry_days: number | null;
  // Billing (Phase 3)
  bill_attended: boolean;
  bill_no_show: boolean;
  bill_teacher_cancel: boolean;
  bill_timely_student_cancel: boolean;
  bill_late_student_cancel: boolean;
  bill_makeup: boolean;
  default_rate_cents: number | null;
  /**
   * Optional flat charge by lesson length (minutes → cents).
   * Used when no slot rate is set; amounts are not pro-rated by the hour.
   */
  duration_rate_cents: Record<number, number>;
  /** Studio default flat travel fee for home visits (cents). */
  travel_fee_cents: number | null;
  rate_basis: RateBasis;
  currency: string;
  invoice_cadence: InvoiceCadence;
  /** Days after sending before an invoice is overdue. */
  payment_terms_days: number;
  /** When true, the daily cron drafts the previous month's invoices for this studio. */
  auto_draft_invoices: boolean;
  /** When set, overdue invoice reminders only apply to invoices sent at or after this instant. Null = reminders off. */
  invoice_reminders_enabled_at: string | null;
  payment_instructions: string;
  /** Optional payment QR image (data:image/png|jpeg;base64 URL). */
  payment_qr_code: string | null;
  payment_provider: PaymentProvider;
  // Stripe BYO (Phase 4) — secrets never sent to the client in full
  stripe_secret_key: string | null;
  stripe_publishable_key: string | null;
  stripe_webhook_secret: string | null;
  // Teacher notifications
  notify_in_app: boolean;
  notify_email_portal_cancel: boolean;
  notify_email_invoice_paid: boolean;
  /** BCC the teacher's own address on family-facing email. */
  bcc_family_emails: boolean;
  /** Address to BCC when `bcc_family_emails` is on; null means the account email. */
  bcc_email: string | null;
  /** Optional BYO LLM for assist features (import mapping, future drafts). */
  ai_provider: "none" | "openai" | "anthropic";
  ai_api_key: string | null;
  // Practice streaks (opt-in)
  streaks_enabled: boolean;
  streak_count_quiz: boolean;
  streak_count_free_practice: boolean;
  streak_count_flashcards: boolean;
  /** Days logged by the family; only counts while the practice log is on. */
  streak_count_practice_log: boolean;
  // Family features (opt-in)
  /** Email families the day before a lesson. */
  lesson_reminders_enabled: boolean;
  /** Families can ask to move a lesson from the portal. */
  reschedule_requests_enabled: boolean;
  /** Families can log practice from the portal. */
  practice_log_enabled: boolean;
  /** Last time a family-relevant policy field changed (drives the portal banner). */
  policies_updated_at: string | null;
}

export const DEFAULT_POLICY: StudioPolicy = {
  studio_name: "",
  studio_website: "",
  studio_contact: "",
  studio_info: "",
  lesson_label: "",
  note_naming_system: "us",
  timezone: "America/Chicago",
  lesson_duration_options: [30, 45, 60],
  cancellation_window_hours: 24,
  timely_cancel_earns_makeup: true,
  late_cancel_earns_makeup: false,
  no_show_earns_makeup: false,
  teacher_cancel_earns_makeup: true,
  makeup_credit_expiry_days: null,
  bill_attended: true,
  bill_no_show: true,
  bill_teacher_cancel: false,
  bill_timely_student_cancel: false,
  bill_late_student_cancel: true,
  bill_makeup: false,
  default_rate_cents: null,
  duration_rate_cents: {},
  travel_fee_cents: null,
  rate_basis: "per_hour",
  currency: "USD",
  invoice_cadence: "monthly",
  payment_terms_days: 14,
  auto_draft_invoices: false,
  invoice_reminders_enabled_at: null,
  payment_instructions: "",
  payment_qr_code: null,
  payment_provider: "manual",
  stripe_secret_key: null,
  stripe_publishable_key: null,
  stripe_webhook_secret: null,
  notify_in_app: true,
  notify_email_portal_cancel: true,
  notify_email_invoice_paid: true,
  bcc_family_emails: false,
  bcc_email: null,
  ai_provider: "none",
  ai_api_key: null,
  streaks_enabled: false,
  streak_count_quiz: true,
  streak_count_free_practice: false,
  streak_count_flashcards: false,
  streak_count_practice_log: true,
  lesson_reminders_enabled: false,
  reschedule_requests_enabled: false,
  practice_log_enabled: false,
  policies_updated_at: null,
};

/** Offset (ms) of `timeZone` from UTC at the instant `ts` (UTC ms). */
function tzOffsetMs(ts: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ts));
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24, // Intl can report "24" at midnight
    get("minute"),
    get("second")
  );
  return asUtc - ts;
}

/**
 * Convert a local wall-clock time in an IANA timezone to a UTC Date.
 * Two-pass: the first guess may sit on the wrong side of a DST transition.
 */
export function zonedTimeToUtc(
  dateStr: string, // "YYYY-MM-DD"
  timeStr: string, // "HH:mm" or "HH:mm:ss"
  timeZone: string
): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = timeStr.split(":").map(Number);
  const utcGuess = Date.UTC(y, m - 1, d, hh, mm);
  let offset = tzOffsetMs(utcGuess, timeZone);
  const secondPass = tzOffsetMs(utcGuess - offset, timeZone);
  if (secondPass !== offset) offset = secondPass;
  return new Date(utcGuess - offset);
}

/** "YYYY-MM-DD" for a Date interpreted in the given timezone. */
export function toLocalDateString(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Day of week (0 = Sunday) of a "YYYY-MM-DD" local date. */
export function dayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Add days to a "YYYY-MM-DD" string. */
export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Whether a value is a "YYYY-MM-DD" string naming a real calendar date. */
export function isDateString(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** First date on/after `fromDate` that falls on `weekday` (0 = Sunday). */
export function nextWeekdayOnOrAfter(fromDate: string, weekday: number): string {
  return addDays(fromDate, (weekday - dayOfWeek(fromDate) + 7) % 7);
}

/** Start (Sunday) of the week containing the given local date. */
export function startOfWeek(dateStr: string): string {
  return addDays(dateStr, -dayOfWeek(dateStr));
}

export interface SlotRow {
  id: string;
  teacher_id: string;
  student_id: string;
  day_of_week: number;
  start_time: string;
  duration_minutes: number;
  start_date: string;
  end_date: string | null;
  active: boolean;
  rate_cents?: number | null;
  is_home_visit?: boolean;
}

export interface OccurrenceInsert {
  teacher_id: string;
  student_id: string;
  slot_id: string;
  lesson_date: string;
  starts_at: string;
  duration_minutes: number;
  is_home_visit: boolean;
}

/**
 * Compute the occurrences a slot produces in [from, to] (inclusive local
 * dates). Pure function — the caller upserts with ON CONFLICT (slot_id,
 * lesson_date) DO NOTHING so materialization stays idempotent.
 */
export function computeOccurrences(
  slot: SlotRow,
  from: string,
  to: string,
  timeZone: string
): OccurrenceInsert[] {
  if (!slot.active) return [];
  const rangeStart = slot.start_date > from ? slot.start_date : from;
  const rangeEnd = slot.end_date && slot.end_date < to ? slot.end_date : to;
  if (rangeStart > rangeEnd) return [];

  // First occurrence on/after rangeStart that falls on the slot's weekday
  const first = nextWeekdayOnOrAfter(rangeStart, slot.day_of_week);

  const occurrences: OccurrenceInsert[] = [];
  for (let date = first; date <= rangeEnd; date = addDays(date, 7)) {
    occurrences.push({
      teacher_id: slot.teacher_id,
      student_id: slot.student_id,
      slot_id: slot.id,
      lesson_date: date,
      starts_at: zonedTimeToUtc(date, slot.start_time, timeZone).toISOString(),
      duration_minutes: slot.duration_minutes,
      is_home_visit: Boolean(slot.is_home_visit),
    });
  }
  return occurrences;
}

/** Normalize jsonb duration→cents maps from the DB into Record<number, number>. */
export function normalizeDurationRates(raw: unknown): Record<number, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<number, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const minutes = Number(key);
    const cents = Number(value);
    if (
      !Number.isInteger(minutes) ||
      minutes < 5 ||
      minutes > 240 ||
      !Number.isFinite(cents) ||
      cents < 0
    ) {
      continue;
    }
    out[minutes] = Math.round(cents);
  }
  return out;
}

/** Serialize duration rates for jsonb storage (string keys). */
export function serializeDurationRates(
  rates: Record<number, number>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [minutes, cents] of Object.entries(rates)) {
    const m = Number(minutes);
    if (!Number.isInteger(m) || m < 5 || cents < 0) continue;
    out[String(m)] = Math.round(cents);
  }
  return out;
}

/**
 * Whether a cancellation/no-show earns a make-up credit under the policy.
 * Policy is always an input, never a hardcoded rule.
 */
export function earnsMakeupCredit(
  status: AttendanceStatus,
  noticeAt: string | null,
  lessonStartsAt: string,
  policy: StudioPolicy
): boolean {
  switch (status) {
    case "attended":
      return false;
    case "teacher_cancel":
      return policy.teacher_cancel_earns_makeup;
    case "no_show":
      return policy.no_show_earns_makeup;
    case "student_cancel": {
      const windowMs = policy.cancellation_window_hours * 60 * 60 * 1000;
      const notice = noticeAt ? new Date(noticeAt).getTime() : Date.now();
      const timely = new Date(lessonStartsAt).getTime() - notice >= windowMs;
      return timely
        ? policy.timely_cancel_earns_makeup
        : policy.late_cancel_earns_makeup;
    }
  }
}

/** Whether a make-up credit earned at `earnedAt` is still valid under the policy. */
export function creditIsValid(earnedAt: string, policy: StudioPolicy): boolean {
  if (policy.makeup_credit_expiry_days === null) return true;
  const expiresAt =
    new Date(earnedAt).getTime() +
    policy.makeup_credit_expiry_days * 24 * 60 * 60 * 1000;
  return Date.now() < expiresAt;
}

export const ATTENDANCE_LABELS: Record<AttendanceStatus, string> = {
  attended: "Attended",
  teacher_cancel: "Teacher cancelled",
  student_cancel: "Student cancelled",
  no_show: "No-show",
};

/** Statuses safe for one-click bulk mark (no notice_at needed). */
export const BULK_ATTENDANCE_STATUSES: AttendanceStatus[] = [
  "attended",
  "no_show",
  "teacher_cancel",
];

export type StudentCancelNoticeChoice = "now" | "timely" | "late" | "custom";

/**
 * Resolve notice_at for a student cancellation. Timely/late synthesize a
 * timestamp relative to the lesson start and cancellation window so billing
 * and make-up rules stay a pure function of notice_at × policy.
 */
export function resolveStudentCancelNoticeAt(
  choice: StudentCancelNoticeChoice,
  lessonStartsAt: string,
  windowHours: number,
  customIso?: string | null
): string {
  const startMs = new Date(lessonStartsAt).getTime();
  const windowMs = Math.max(0, windowHours) * 60 * 60 * 1000;

  switch (choice) {
    case "now":
      return new Date().toISOString();
    case "timely":
      // One minute outside the window (or 1h before start if window is 0)
      return new Date(
        startMs - (windowMs > 0 ? windowMs + 60_000 : 60 * 60 * 1000)
      ).toISOString();
    case "late": {
      // Mid-window, or 30 minutes before start if window is tiny
      const offset =
        windowMs > 2 * 60_000 ? Math.floor(windowMs / 2) : 30 * 60_000;
      return new Date(startMs - offset).toISOString();
    }
    case "custom": {
      if (!customIso || Number.isNaN(new Date(customIso).getTime())) {
        return new Date().toISOString();
      }
      return new Date(customIso).toISOString();
    }
  }
}

/**
 * Normalize a PostgREST embed that is logically one-to-one (unique FK) but
 * may arrive as an object or a single-element array depending on how the
 * relationship was detected.
 */
export function oneToOne<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

/**
 * Date/time display helpers assembled manually from formatToParts.
 * toLocaleTimeString output is NOT byte-stable across ICU versions (e.g.
 * "4:00 PM" with a narrow no-break space vs a regular space), which causes
 * React hydration mismatches when Node and the browser disagree. Building
 * the string ourselves keeps server and client output identical.
 */
function partsOf(
  date: Date,
  timeZone: string,
  options: Intl.DateTimeFormatOptions
): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    ...options,
  }).formatToParts(date);
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

/** Whether a lesson's time has passed. One in progress has not ended. */
export function lessonHasEnded(
  lesson: { starts_at: string; duration_minutes?: number | null },
  now: Date = new Date()
): boolean {
  const minutes = lesson.duration_minutes ?? 0;
  return new Date(lesson.starts_at).getTime() + minutes * 60_000 <= now.getTime();
}

/** e.g. "4:00 PM" */
export function formatLessonTime(startsAt: string, timeZone: string): string {
  const p = partsOf(new Date(startsAt), timeZone, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return `${p.hour}:${p.minute} ${p.dayPeriod}`;
}

/** e.g. "16:30" -> "4:30 PM"; used where cards already show 12-hour times. */
export function formatWallClockTime(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  const period = hours >= 12 ? "PM" : "AM";
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${String(minutes).padStart(2, "0")} ${period}`;
}

/** e.g. "Tue, Jul 7" (short) or "Tuesday, July 7" (long) */
export function formatLessonDate(
  startsAt: string,
  timeZone: string,
  style: "short" | "long" = "short"
): string {
  const p = partsOf(new Date(startsAt), timeZone, {
    weekday: style,
    month: style,
    day: "numeric",
  });
  return `${p.weekday}, ${p.month} ${p.day}`;
}

/** e.g. "Jul 7" */
export function formatShortDate(startsAt: string, timeZone: string): string {
  const p = partsOf(new Date(startsAt), timeZone, {
    month: "short",
    day: "numeric",
  });
  return `${p.month} ${p.day}`;
}
