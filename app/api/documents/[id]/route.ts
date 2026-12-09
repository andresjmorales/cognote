import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { STUDIO_DOCUMENTS_BUCKET } from "@/lib/studio-documents";

export async function PATCH(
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

  const body = (await req.json().catch(() => ({}))) as {
    title?: unknown;
    description?: unknown;
    shared_with_families?: unknown;
  };
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.title === "string") {
    const title = body.title.trim();
    if (!title) {
      return NextResponse.json({ error: "Title required" }, { status: 400 });
    }
    updates.title = title.slice(0, 200);
  }
  if (typeof body.description === "string") {
    updates.description = body.description.trim().slice(0, 1000);
  }
  if (typeof body.shared_with_families === "boolean") {
    updates.shared_with_families = body.shared_with_families;
  }

  const { data, error } = await supabase
    .from("studio_documents")
    .update(updates)
    .eq("id", id)
    .eq("teacher_id", user.id)
    .select("id")
    .maybeSingle();
  if (error) {
    console.error("studio document patch:", error);
    return NextResponse.json({ error: "Failed to update" }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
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

  const { data: doc, error } = await supabase
    .from("studio_documents")
    .delete()
    .eq("id", id)
    .eq("teacher_id", user.id)
    .select("storage_path")
    .maybeSingle();
  if (error) {
    console.error("studio document delete:", error);
    return NextResponse.json({ error: "Failed to delete" }, { status: 500 });
  }
  if (!doc) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const service = createServiceClient();
  await service.storage.from(STUDIO_DOCUMENTS_BUCKET).remove([doc.storage_path]);
  return NextResponse.json({ ok: true });
}
