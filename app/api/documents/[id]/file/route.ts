import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { serveStudioDocument } from "@/lib/server/studio-documents";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: doc } = await supabase
    .from("studio_documents")
    .select("storage_path, original_filename")
    .eq("id", id)
    .eq("teacher_id", user.id)
    .maybeSingle();
  if (!doc) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return serveStudioDocument(
    createServiceClient(),
    doc,
    req.nextUrl.searchParams.get("download") === "1"
  );
}
