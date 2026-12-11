import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { parseBody, guardianArchiveSchema } from "@/lib/server/api-schemas";

/**
 * Archive or restore a family. Its own route rather than a field on PUT
 * /api/guardians/[id], which rewrites the contact fields it is not given.
 *
 * Body: { archived, includeStudents? }. With includeStudents, archiving also
 * archives the family's active students. Restoring never restores students:
 * some may have been archived on their own before, so the teacher restores
 * the ones who are back from the Students page.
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

  const { archived, includeStudents } = parsed.data;
  const now = new Date().toISOString();

  const { data, error } = await supabase
    .from("guardians")
    .update({ archived_at: archived ? now : null })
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

  let archivedStudents = 0;
  if (archived && includeStudents) {
    const { data: students, error: studentsError } = await supabase
      .from("students")
      .update({ archived_at: now })
      .eq("teacher_id", user.id)
      .eq("guardian_id", id)
      .is("archived_at", null)
      .select("id");
    if (studentsError) {
      return NextResponse.json(
        {
          error: `The family was archived, but its students couldn't be: ${studentsError.message}`,
        },
        { status: 500 }
      );
    }
    archivedStudents = students?.length ?? 0;
  }

  return NextResponse.json({ ...data, archivedStudents });
}
