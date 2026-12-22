import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_POLICY,
  addDays,
  computeOccurrences,
  normalizeDurationRates,
  type StudioPolicy,
  type OccurrenceInsert,
  type SlotRow,
} from "@/lib/schedule";
import { isClosedOn, type StudioClosure } from "@/lib/closures";
import { rescheduleSkipKeys } from "@/lib/reschedule";
import { fetchAllRows } from "@/lib/server/fetch-all";

/**
 * Server-side scheduling operations, shared by the teacher schedule page,
 * the parent portal, and the .ics feed. Works with either an RLS-scoped
 * client (teacher pages) or the service-role client (portal/token access).
 */

export async function getPolicy(
  supabase: SupabaseClient,
  teacherId: string
): Promise<StudioPolicy> {
  const { data } = await supabase
    .from("studio_policies")
    .select("*")
    .eq("teacher_id", teacherId)
    .maybeSingle();
  if (!data) return DEFAULT_POLICY;
  const policy = { ...DEFAULT_POLICY, ...data };
  policy.duration_rate_cents = normalizeDurationRates(
    (data as { duration_rate_cents?: unknown }).duration_rate_cents
  );
  // BYO secrets are encrypted at rest; every server-side consumer reads
  // policies through here, so this is the single decryption point.
  const { decryptSecret } = await import("@/lib/token");
  policy.stripe_secret_key = decryptSecret(policy.stripe_secret_key);
  policy.stripe_webhook_secret = decryptSecret(policy.stripe_webhook_secret);
  policy.ai_api_key = decryptSecret(policy.ai_api_key);
  return policy;
}

/**
 * Idempotently materialize lesson occurrences from active slots for
 * [from, to] (inclusive "YYYY-MM-DD" local dates). Existing rows are left
 * untouched via ON CONFLICT (slot_id, lesson_date) DO NOTHING, so manual
 * edits and attendance on already-materialized lessons are never clobbered.
 */
export async function materializeLessons(
  supabase: SupabaseClient,
  teacherId: string,
  from: string,
  to: string,
  /** Pass the policy when the caller already loaded it, to skip a round trip. */
  knownPolicy?: StudioPolicy
): Promise<void> {
  const [policy, { data: slots }, moved, existing] = await Promise.all([
    knownPolicy ?? getPolicy(supabase, teacherId),
    supabase
      .from("lesson_slots")
      .select("*")
      .eq("teacher_id", teacherId)
      .eq("active", true),
    fetchRescheduledFrom(supabase, teacherId),
    fetchOccurrenceKeys(supabase, teacherId, from, to),
  ]);

  await insertOccurrences(
    supabase,
    missingOccurrences(
      occurrenceRows((slots ?? []) as SlotRow[], moved, from, to, policy.timezone),
      existing
    )
  );
}

/** PostgREST and Postgres codes for a table that does not exist (yet). */
const MISSING_TABLE_CODES = new Set(["PGRST205", "42P01"]);

/**
 * Closures touching [from, to], oldest first. Throws when they can't be read,
 * except while the table's migration has not reached this database.
 */
export async function fetchClosures(
  supabase: SupabaseClient,
  teacherId: string,
  from: string,
  to?: string
): Promise<StudioClosure[]> {
  let query = supabase
    .from("studio_closures")
    .select("id, title, start_date, end_date")
    .eq("teacher_id", teacherId)
    .gte("end_date", from);
  if (to) query = query.lte("start_date", to);
  const { data, error } = await query.order("start_date");
  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) return [];
    throw new Error(error.message);
  }
  return (data ?? []) as StudioClosure[];
}

export type RescheduledFromRow = {
  slot_id: string | null;
  rescheduled_from_date: string | null;
};

/** Lessons the teacher moved away from their slot occurrence. */
export async function fetchRescheduledFrom(
  supabase: SupabaseClient,
  teacherId: string
): Promise<RescheduledFromRow[]> {
  // Paged: a moved lesson missing here would reappear at its old time.
  return fetchAllRows<RescheduledFromRow & { id: string }>(() =>
    supabase
      .from("lessons")
      .select("id, slot_id, rescheduled_from_date")
      .eq("teacher_id", teacherId)
      .not("rescheduled_from_date", "is", null)
  );
}

/**
 * The lesson rows active slots produce for [from, to] (inclusive local
 * dates), minus occurrences the teacher moved elsewhere and days the studio
 * is closed. Inactive slots produce none, so callers can pass every slot they
 * loaded.
 */
export function occurrenceRows(
  slots: SlotRow[],
  moved: RescheduledFromRow[],
  from: string,
  to: string,
  timeZone: string,
  closures: StudioClosure[] = []
): OccurrenceInsert[] {
  const skip = rescheduleSkipKeys(moved);
  return slots
    .flatMap((slot) => computeOccurrences(slot, from, to, timeZone))
    .filter(
      (row) =>
        !skip.has(`${row.slot_id}|${row.lesson_date}`) &&
        !isClosedOn(row.lesson_date, closures)
    );
}

/**
 * The (slot, date) occurrences that already have a lesson row in [from, to].
 * Read alongside a page's other queries, it lets the page skip the upsert
 * (a round trip and a write) on the usual visit, where nothing is missing.
 * On a failed or truncated read some keys just look missing, and the upsert
 * of those is a harmless no-op, so this can only cost time, never lessons.
 */
export async function fetchOccurrenceKeys(
  supabase: SupabaseClient,
  teacherId: string,
  from: string,
  to: string
): Promise<Set<string>> {
  const { data, error } = await supabase
    .from("lessons")
    .select("slot_id, lesson_date")
    .eq("teacher_id", teacherId)
    .not("slot_id", "is", null)
    .gte("lesson_date", from)
    .lte("lesson_date", to);
  if (error) return new Set();
  return new Set(
    ((data ?? []) as { slot_id: string; lesson_date: string }[]).map(
      (row) => `${row.slot_id}|${row.lesson_date}`
    )
  );
}

export function missingOccurrences(
  rows: OccurrenceInsert[],
  existing: Set<string>
): OccurrenceInsert[] {
  return rows.filter((row) => !existing.has(`${row.slot_id}|${row.lesson_date}`));
}

/**
 * The span of local dates "today" can be anywhere, from the UTC date alone.
 * Lets a page start date-ranged queries before it has loaded the teacher's
 * timezone, then narrow to the exact local dates in memory.
 */
export function possibleTodays(now: Date = new Date()): { earliest: string; latest: string } {
  const utcToday = now.toISOString().slice(0, 10);
  return { earliest: addDays(utcToday, -1), latest: addDays(utcToday, 1) };
}

/**
 * Insert occurrences that do not exist yet; existing lessons are untouched
 * (ON CONFLICT DO NOTHING also covers a concurrent request inserting them).
 *
 * Every lesson a weekly slot creates goes through here, so this is where
 * closed days are enforced. If closures can't be read nothing is inserted: the
 * next visit fills the gap, while a lesson on a holiday could be billed.
 */
export async function insertOccurrences(
  supabase: SupabaseClient,
  rows: OccurrenceInsert[]
): Promise<void> {
  if (rows.length === 0) return;
  const dates = rows.map((row) => row.lesson_date).sort();
  let closures: StudioClosure[];
  try {
    closures = await fetchClosures(
      supabase,
      rows[0].teacher_id,
      dates[0],
      dates[dates.length - 1]
    );
  } catch (e) {
    console.error("materializeLessons closures:", e);
    return;
  }
  const open = rows.filter((row) => !isClosedOn(row.lesson_date, closures));
  if (open.length === 0) return;

  const { error } = await supabase.from("lessons").upsert(open, {
    onConflict: "slot_id,lesson_date",
    ignoreDuplicates: true,
  });
  if (error) {
    console.error("materializeLessons upsert failed:", error.message);
  }
}
