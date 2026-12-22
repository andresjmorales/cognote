import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { addDays, toLocalDateString } from "@/lib/schedule";
import { getPolicy, materializeLessons } from "@/lib/server/scheduling";

/** How far ahead lessons are kept filled in; pages roll it forward. */
const HORIZON_DAYS = 56;

/** Reopen the studio; weekly lessons on those days come back. */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const user = await getSessionUser(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: closure, error } = await supabase
    .from("studio_closures")
    .delete()
    .eq("id", id)
    .eq("teacher_id", user.id)
    .select("start_date, end_date")
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!closure) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const policy = await getPolicy(supabase, user.id);
  const today = toLocalDateString(new Date(), policy.timezone);
  const horizon = addDays(today, HORIZON_DAYS);
  const from = closure.start_date > today ? closure.start_date : today;
  const to = closure.end_date < horizon ? closure.end_date : horizon;
  if (from <= to) {
    await materializeLessons(supabase, user.id, from, to, policy);
  }
  return NextResponse.json({ ok: true });
}
