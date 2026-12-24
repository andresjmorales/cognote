import type { SupabaseClient } from "@supabase/supabase-js";
import type { RateChange } from "@/lib/rate-history";
import { fetchAllRows } from "@/lib/server/fetch-all";

/** Every rate change a studio has made (paged: a missing one misprices). */
export async function loadRateChanges(
  supabase: SupabaseClient,
  teacherId: string
): Promise<RateChange[]> {
  return fetchAllRows<RateChange>(() =>
    supabase
      .from("rate_changes")
      .select(
        "id, field, student_id, slot_id, old_value, new_value, effective_from, changed_at"
      )
      .eq("teacher_id", teacherId)
  );
}
