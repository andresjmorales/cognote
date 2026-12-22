import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  recordTokenLookupFailure,
  rejectIfTokenLookupsBlocked,
} from "@/lib/server/token-guard";

/** Family portal: remove an entry logged by mistake. */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ token: string; id: string }> }
) {
  const blocked = rejectIfTokenLookupsBlocked(req);
  if (blocked) return blocked;

  const { token, id } = await params;
  const supabase = createServiceClient();
  const { data: guardian } = await supabase
    .from("guardians")
    .select("teacher_id, students ( id )")
    .eq("portal_token", token)
    .single();
  if (!guardian) {
    recordTokenLookupFailure(req);
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("practice_logs")
    .delete()
    .eq("id", id)
    .eq("teacher_id", guardian.teacher_id)
    .in("student_id", ((guardian.students ?? []) as { id: string }[]).map((s) => s.id))
    .select("id");
  if (error || !data?.length) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
