import { describe, expect, it } from "vitest";
import {
  STUDIO_DOCUMENT_MAX_BYTES,
  contentDisposition,
  documentKindLabel,
  documentStoragePath,
  fileTypeFor,
  titleFromFilename,
  validateDocumentContent,
  validateDocumentUpload,
} from "@/lib/studio-documents";

describe("validateDocumentUpload", () => {
  it("accepts common document types", () => {
    for (const name of ["policy.pdf", "Contract.DOCX", "syllabus.txt", "scan.jpg"]) {
      expect(validateDocumentUpload({ name, size: 10 }).ok).toBe(true);
    }
  });

  it("rejects empty, oversized, and unknown files", () => {
    expect(validateDocumentUpload({ name: "a.pdf", size: 0 }).ok).toBe(false);
    expect(
      validateDocumentUpload({ name: "a.pdf", size: STUDIO_DOCUMENT_MAX_BYTES + 1 }).ok
    ).toBe(false);
    expect(validateDocumentUpload({ name: "page.html", size: 10 }).ok).toBe(false);
    expect(validateDocumentUpload({ name: "script.svg", size: 10 }).ok).toBe(false);
    expect(validateDocumentUpload({ name: "noext", size: 10 }).ok).toBe(false);
  });
});

describe("validateDocumentContent", () => {
  it("checks magic bytes for inline-rendered and container formats", () => {
    expect(validateDocumentContent("a.pdf", Buffer.from("%PDF-1.7\n")).ok).toBe(true);
    expect(validateDocumentContent("a.pdf", Buffer.from("<html>")).ok).toBe(false);
    expect(
      validateDocumentContent("a.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d])).ok
    ).toBe(true);
    expect(validateDocumentContent("a.jpg", Buffer.from("<svg/>")).ok).toBe(false);
    expect(
      validateDocumentContent("a.docx", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0])).ok
    ).toBe(true);
    expect(validateDocumentContent("a.docx", Buffer.from("plain")).ok).toBe(false);
    expect(validateDocumentContent("notes.txt", Buffer.from("hello")).ok).toBe(true);
  });
});

describe("file types", () => {
  it("only renders safe types inline, with our own content type", () => {
    expect(fileTypeFor("a.pdf")).toMatchObject({ inline: true, mime: "application/pdf" });
    expect(fileTypeFor("a.md")?.mime).toMatch(/^text\/plain/);
    expect(fileTypeFor("a.docx")?.inline).toBe(false);
    expect(fileTypeFor("a.csv")?.inline).toBe(false);
  });

  it("labels kinds", () => {
    expect(documentKindLabel("x.pdf")).toBe("PDF");
    expect(documentKindLabel("x.odt")).toBe("Document");
    expect(documentKindLabel("x.zzz")).toBe("File");
  });
});

describe("naming", () => {
  it("derives a title from the filename", () => {
    expect(titleFromFilename("Studio_Policy_2026.pdf")).toBe("Studio Policy 2026");
    expect(titleFromFilename(".pdf")).toBe("Untitled document");
  });

  it("keeps storage paths inside the teacher folder", () => {
    expect(documentStoragePath("t1", "d1", "../../evil.pdf")).toBe("t1/d1/evil.pdf");
  });

  it("builds a header-safe Content-Disposition", () => {
    const header = contentDisposition("attachment", 'Política "2026".pdf');
    expect(header).toContain('filename="Pol_tica 2026.pdf"');
    expect(header).toContain("filename*=UTF-8''Pol%C3%ADtica%20%222026%22.pdf");
  });
});
