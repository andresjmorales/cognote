import { NextResponse } from "next/server";
import type { MusicFormat } from "@/lib/sheet-music";
import { contentDisposition } from "@/lib/studio-documents";

/**
 * The Content-Type a stored score is served with. It comes from the score's
 * validated format, never from the MIME type the uploader's browser sent:
 * that value is user-controlled, and a "MusicXML" upload declared as
 * text/html would otherwise render as a page on the app's origin.
 */
const SERVED_TYPE: Record<MusicFormat, string> = {
  pdf: "application/pdf",
  musicxml: "application/vnd.recordare.musicxml+xml",
  mxl: "application/vnd.recordare.musicxml",
};

export function scoreFileHeaders(args: {
  format: string | null | undefined;
  filename: string;
  byteSize: number;
  wantsDownload: boolean;
}): Headers {
  const format = (args.format ?? "") as MusicFormat;
  const type = SERVED_TYPE[format] ?? "application/octet-stream";
  // Only PDFs open in a tab (the PDF viewer frames them). MusicXML is read
  // by the in-app viewer with fetch(), so it never needs to render; serve it
  // as a download and sandboxed so an XML document cannot run script.
  const inline = format === "pdf" && !args.wantsDownload;
  const headers = new Headers({
    "Content-Type": type,
    "Content-Length": String(args.byteSize),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    // RFC 6266 with a UTF-8 fallback: a raw non-Latin-1 filename (an em dash,
    // accented or CJK titles) makes the Headers constructor throw.
    "Content-Disposition": contentDisposition(
      inline ? "inline" : "attachment",
      args.filename || "score"
    ),
  });
  if (format !== "pdf") {
    headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
  }
  return headers;
}

export function scoreFileResponse(
  buffer: Buffer<ArrayBuffer>,
  item: { format: string | null; original_filename: string },
  wantsDownload: boolean
): NextResponse {
  return new NextResponse(buffer, {
    status: 200,
    headers: scoreFileHeaders({
      format: item.format,
      filename: item.original_filename,
      byteSize: buffer.byteLength,
      wantsDownload,
    }),
  });
}
