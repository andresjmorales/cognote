import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  STUDIO_DOCUMENTS_BUCKET,
  contentDisposition,
  fileTypeFor,
} from "@/lib/studio-documents";

/**
 * Stream a studio document from private storage. Callers authorize first
 * (teacher session or family portal token); this only reads the object.
 * The Content-Type comes from our own extension allow-list, never the
 * uploader's claim, and anything not known-safe to render is downloaded.
 */
export async function serveStudioDocument(
  service: SupabaseClient,
  doc: { storage_path: string; original_filename: string },
  wantsDownload: boolean
): Promise<NextResponse> {
  const { data: blob, error } = await service.storage
    .from(STUDIO_DOCUMENTS_BUCKET)
    .download(doc.storage_path);
  if (error || !blob) {
    console.error("studio document download:", error);
    return NextResponse.json({ error: "File unavailable" }, { status: 404 });
  }

  const type = fileTypeFor(doc.original_filename);
  const inline = !wantsDownload && type?.inline;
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
