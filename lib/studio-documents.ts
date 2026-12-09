import { sanitizeFilename } from "@/lib/sheet-music";

/**
 * Teacher studio documents: studio policies, contracts, syllabi, handouts.
 * Private to the teacher; stored in their own folder of a private bucket.
 */

export const STUDIO_DOCUMENTS_BUCKET = "studio-documents";
/** Soft cap under the 25MiB storage bucket limit. */
export const STUDIO_DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;
/** Per-teacher count cap, so one account cannot fill the bucket. */
export const STUDIO_DOCUMENT_MAX_COUNT = 200;

type DocumentKind = "pdf" | "word" | "text" | "image" | "spreadsheet" | "slides";

interface FileType {
  kind: DocumentKind;
  /** The Content-Type we store and serve: never the browser-supplied one. */
  mime: string;
  /** Safe to open in a browser tab rather than forcing a download. */
  inline: boolean;
}

const FILE_TYPES: Record<string, FileType> = {
  pdf: { kind: "pdf", mime: "application/pdf", inline: true },
  doc: { kind: "word", mime: "application/msword", inline: false },
  docx: {
    kind: "word",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    inline: false,
  },
  odt: { kind: "word", mime: "application/vnd.oasis.opendocument.text", inline: false },
  rtf: { kind: "word", mime: "application/rtf", inline: false },
  pages: { kind: "word", mime: "application/vnd.apple.pages", inline: false },
  txt: { kind: "text", mime: "text/plain; charset=utf-8", inline: true },
  md: { kind: "text", mime: "text/plain; charset=utf-8", inline: true },
  xlsx: {
    kind: "spreadsheet",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    inline: false,
  },
  xls: { kind: "spreadsheet", mime: "application/vnd.ms-excel", inline: false },
  csv: { kind: "spreadsheet", mime: "text/csv; charset=utf-8", inline: false },
  pptx: {
    kind: "slides",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    inline: false,
  },
  png: { kind: "image", mime: "image/png", inline: true },
  jpg: { kind: "image", mime: "image/jpeg", inline: true },
  jpeg: { kind: "image", mime: "image/jpeg", inline: true },
  webp: { kind: "image", mime: "image/webp", inline: true },
};

/** `accept` attribute for the upload picker. */
export const STUDIO_DOCUMENT_ACCEPT = Object.keys(FILE_TYPES)
  .map((ext) => `.${ext}`)
  .join(",");

export const STUDIO_DOCUMENT_TYPES_LABEL =
  "PDF, Word, text, spreadsheet, slides, or image";

function extensionOf(filename: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(filename.trim());
  return match ? match[1].toLowerCase() : "";
}

export function fileTypeFor(filename: string): FileType | null {
  return FILE_TYPES[extensionOf(filename)] ?? null;
}

export function validateDocumentUpload(file: {
  name: string;
  size: number;
}): { ok: true; type: FileType } | { ok: false; error: string } {
  if (file.size <= 0) return { ok: false, error: "File is empty" };
  if (file.size > STUDIO_DOCUMENT_MAX_BYTES) {
    return {
      ok: false,
      error: `File exceeds ${STUDIO_DOCUMENT_MAX_BYTES / (1024 * 1024)}MB limit`,
    };
  }
  const type = fileTypeFor(file.name);
  if (!type) {
    return {
      ok: false,
      error: `Unsupported file type. Upload a ${STUDIO_DOCUMENT_TYPES_LABEL} file.`,
    };
  }
  return { ok: true, type };
}

function startsWith(buffer: Buffer, bytes: number[]): boolean {
  return buffer.length >= bytes.length && bytes.every((b, i) => buffer[i] === b);
}

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0];

/**
 * Light magic-byte check for the formats we serve inline (so a renamed HTML
 * file is never shown as a "PDF") and the common container formats.
 */
export function validateDocumentContent(
  filename: string,
  buffer: Buffer
): { ok: true } | { ok: false; error: string } {
  const ext = extensionOf(filename);
  const fail = { ok: false as const, error: `File does not look like a .${ext} file` };
  switch (ext) {
    case "pdf":
      return buffer.subarray(0, 4).toString("ascii") === "%PDF" ? { ok: true } : fail;
    case "png":
      return startsWith(buffer, [0x89, 0x50, 0x4e, 0x47]) ? { ok: true } : fail;
    case "jpg":
    case "jpeg":
      return startsWith(buffer, [0xff, 0xd8, 0xff]) ? { ok: true } : fail;
    case "webp":
      return buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WEBP"
        ? { ok: true }
        : fail;
    case "docx":
    case "xlsx":
    case "pptx":
    case "odt":
    case "pages":
      return startsWith(buffer, ZIP) ? { ok: true } : fail;
    case "doc":
    case "xls":
      return startsWith(buffer, OLE) ? { ok: true } : fail;
    default:
      return { ok: true };
  }
}

export function documentStoragePath(
  teacherId: string,
  documentId: string,
  originalFilename: string
): string {
  return `${teacherId}/${documentId}/${sanitizeFilename(originalFilename)}`;
}

/** Title from a filename: drop the extension, turn separators into spaces. */
export function titleFromFilename(filename: string): string {
  const base = (filename.split(/[/\\]/).pop() ?? "").replace(/\.[^.]+$/, "");
  return base.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim() || "Untitled document";
}

const KIND_LABELS: Record<DocumentKind, string> = {
  pdf: "PDF",
  word: "Document",
  text: "Text",
  image: "Image",
  spreadsheet: "Spreadsheet",
  slides: "Slides",
};

export function documentKindLabel(filename: string): string {
  const type = fileTypeFor(filename);
  return type ? KIND_LABELS[type.kind] : "File";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/** RFC 6266 Content-Disposition with a UTF-8 filename* fallback. */
export function contentDisposition(
  disposition: "inline" | "attachment",
  filename: string
): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
