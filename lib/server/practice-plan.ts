import type { SupabaseClient } from "@supabase/supabase-js";
import { isNamingSystem, localizeSymbols, type MusicalSymbol } from "@/lib/symbols";

/**
 * Hand a lesson plan to a practice surface in the studio's own vocabulary.
 *
 * `plans.symbols` is a snapshot taken when the plan was written, always spelled
 * American; renaming by symbol id makes an old plan follow the studio's current
 * setting (see `lib/symbols.ts`). `teacher_id` is dropped from the payload — a
 * token holder has no use for it.
 */
/** Embed in a `plans ( ... )` select to spare withStudioNoteNames its query. */
export const PLAN_NOTE_NAMING_EMBED = "teachers ( studio_policies ( note_naming_system ) )";

type Embedded<T> = T | T[] | null | undefined;

function firstOf<T>(value: Embedded<T>): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export async function withStudioNoteNames(
  supabase: SupabaseClient,
  plan: unknown
): Promise<unknown> {
  if (!plan || typeof plan !== "object") return plan;

  const { teacher_id, symbols, teachers, ...rest } = plan as {
    teacher_id?: string | null;
    symbols?: unknown;
    teachers?: Embedded<{
      studio_policies?: Embedded<{ note_naming_system?: unknown }>;
    }>;
  };
  if (!teacher_id || !Array.isArray(symbols)) return { ...rest, symbols };

  // Read the setting from PLAN_NOTE_NAMING_EMBED when the caller selected it
  // (a studio with no policy row embeds null); otherwise one column, not
  // getPolicy(): this runs on the public practice endpoint and has no use for
  // the studio's BYO secrets.
  let stored: unknown;
  if ("teachers" in (plan as object)) {
    stored = firstOf(firstOf(teachers)?.studio_policies)?.note_naming_system;
  } else {
    const { data } = await supabase
      .from("studio_policies")
      .select("note_naming_system")
      .eq("teacher_id", teacher_id)
      .maybeSingle();
    stored = data?.note_naming_system;
  }
  const system = isNamingSystem(stored) ? stored : "us";

  return { ...rest, symbols: localizeSymbols(symbols as MusicalSymbol[], system) };
}
