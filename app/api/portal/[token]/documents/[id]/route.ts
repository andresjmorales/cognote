import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  recordTokenLookupFailure,
  rejectIfTokenLookupsBlocked,
} from "@/lib/server/token-guard";
import { serveStudioDocument } from "@/lib/server/studio-documents";

/**
 * Portal-authorized studio document. The token's family must belong to the
 * document's teacher, and the teacher must have shared it with families.
 * Anything else is a 404, so private documents are not even confirmed.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string; id: string }> }
) {
  const blocked = rejectIfTokenLookupsBlocked(req);
  if (blocked) return blocked;

  const { token, id } = await params;
  const supabase = createServiceClient();

  const { data: guardian } = await supabase
    .from("guardians")
    .select("teacher_id")
    .eq("portal_token", token)
    .maybeSingle();
  if (!guardian) {
    recordTokenLookupFailure(req);
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { data: doc } = await supabase
    .from("studio_documents")
    .select("storage_path, original_filename")
    .eq("id", id)
    .eq("teacher_id", guardian.teacher_id)
    .eq("shared_with_families", true)
    .maybeSingle();
  if (!doc) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return serveStudioDocument(
    supabase,
    doc,
    req.nextUrl.searchParams.get("download") === "1"
  );
}
