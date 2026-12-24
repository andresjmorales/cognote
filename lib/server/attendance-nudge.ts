import type { SupabaseClient } from "@supabase/supabase-js";
import type { StudioPolicy } from "@/lib/schedule";
import { startOfWeek } from "@/lib/schedule";
import { createTeacherNotification } from "@/lib/server/notifications";
import { materializeLessons } from "@/lib/server/scheduling";
import { loadUnmarkedLessons } from "@/lib/server/unmarked-lessons";

/**
 * Tell a studio which lessons still need attendance before its monthly drafts
 * are made. Returns whether anything was sent.
 */
export async function sendAttendanceNudge(
  supabase: SupabaseClient,
  args: {
    teacherId: string;
    policy: StudioPolicy;
    period: { start: string; end: string };
    origin: string;
    now: Date;
  }
): Promise<boolean> {
  const { teacherId, policy, period, now } = args;

  // The cron may run twice in a day; the bell row says it already told them.
  const { data: recent } = await supabase
    .from("notifications")
    .select("id")
    .eq("teacher_id", teacherId)
    .eq("type", "attendance_unmarked")
    .gte("created_at", new Date(now.getTime() - 20 * 60 * 60_000).toISOString())
    .limit(1);
  if (recent?.length) return false;

  // A teacher who hasn't opened the app lately has weekly lessons that were
  // never written down, and is the one who most needs telling.
  await materializeLessons(supabase, teacherId, period.start, period.end, policy);
  const unmarked = await loadUnmarkedLessons(
    supabase,
    teacherId,
    period.start,
    period.end,
    now
  );
  if (unmarked.length === 0) return false;

  const one = unmarked.length === 1;
  await createTeacherNotification(supabase, {
    teacherId,
    type: "attendance_unmarked",
    title: `${unmarked.length} lesson${one ? " needs" : "s need"} attendance`,
    body: `This month's invoice drafts are made tomorrow. Lessons without attendance are left out.`,
    href: `/schedule?week=${startOfWeek(unmarked[0].lessonDate)}`,
    origin: args.origin,
    policy,
  });
  return true;
}
