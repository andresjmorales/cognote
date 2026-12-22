import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { getPolicy } from "@/lib/server/scheduling";
import { moveRequestDeclineSchema, parseBody } from "@/lib/server/api-schemas";
import { readJsonObject, requestOrigin } from "@/lib/server/http";
import { emailMoveRequestAnswer } from "@/lib/server/move-request-email";

/**
 * Decline a family's request to move a lesson and email them. Accepting one is
 * just moving the lesson: PUT /api/schedule/lessons/[id] closes the request.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const user = await getSessionUser(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = parseBody(moveRequestDeclineSchema, await readJsonObject(req));
  if (!parsed.ok) return parsed.response;

  const { data, error } = await supabase
    .from("reschedule_requests")
    .update({
      status: "declined",
      reply: parsed.data.reply ?? "",
      resolved_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("teacher_id", user.id)
    .eq("status", "open")
    .select("id")
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const result = await emailMoveRequestAnswer({
    supabase,
    requestId: id,
    teacherId: user.id,
    teacherEmail: user.email,
    policy: await getPolicy(supabase, user.id),
    origin: requestOrigin(req),
  });
  return NextResponse.json({ ok: true, ...result });
}
