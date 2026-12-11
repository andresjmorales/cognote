import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { parseBody, guardianArchiveSchema } from "@/lib/server/api-schemas";

/**
 * Archive or restore a family. Its own route rather than a field on PUT
 * /api/guardians/[id], which rewrites the contact fields it is not given.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const user = await getSessionUser(supabase);

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = parseBody(guardianArchiveSchema, await req.json().catch(() => null));
  if (!parsed.ok) return parsed.response;

  const { data, error } = await supabase
    .from("guardians")
    .update({ archived_at: parsed.data.archived ? new Date().toISOString() : null })
    .eq("id", id)
    .eq("teacher_id", user.id)
    .select("id, archived_at")
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Family not found" }, { status: 404 });
  }
  return NextResponse.json(data);
}
