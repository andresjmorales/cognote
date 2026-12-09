import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import {
  STUDIO_DOCUMENTS_BUCKET,
  contentDisposition,
  fileTypeFor,
} from "@/lib/studio-documents";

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

  const service = createServiceClient();
  const { data: blob, error } = await service.storage
    .from(STUDIO_DOCUMENTS_BUCKET)
    .download(doc.storage_path);
  if (error || !blob) {
    console.error("studio document download:", error);
    return NextResponse.json({ error: "File unavailable" }, { status: 404 });
  }

  // Type comes from our own extension allow-list, never the stored upload's
  // claimed type; anything not known-safe to render is forced to download.
  const type = fileTypeFor(doc.original_filename);
  const inline = req.nextUrl.searchParams.get("download") !== "1" && type?.inline;
  const buffer = Buffer.from(await blob.arrayBuffer());
  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": type?.mime ?? "application/octet-stream",
      "Content-Length": String(buffer.byteLength),
      "Cache-Control": "private, no-store",
      "Content-Disposition": contentDisposition(
        inline ? "inline" : "attachment",
        doc.original_filename
      ),
    },
  });
}
