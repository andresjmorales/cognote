import { describe, expect, it } from "vitest";
import { scoreFileHeaders } from "@/lib/server/score-file";

describe("scoreFileHeaders", () => {
  it("serves PDFs inline unless a download is asked for", () => {
    const view = scoreFileHeaders({ format: "pdf", filename: "a.pdf", byteSize: 3, wantsDownload: false });
    expect(view.get("Content-Type")).toBe("application/pdf");
    expect(view.get("Content-Disposition")).toMatch(/^inline;/);
    expect(view.get("Content-Security-Policy")).toBeNull();
    const dl = scoreFileHeaders({ format: "pdf", filename: "a.pdf", byteSize: 3, wantsDownload: true });
    expect(dl.get("Content-Disposition")).toMatch(/^attachment;/);
  });

  it("never renders MusicXML: attachment, sandboxed, fixed type", () => {
    const h = scoreFileHeaders({ format: "musicxml", filename: "x.xml", byteSize: 3, wantsDownload: false });
    expect(h.get("Content-Type")).toBe("application/vnd.recordare.musicxml+xml");
    expect(h.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(h.get("Content-Security-Policy")).toContain("sandbox");
  });

  it("falls back to octet-stream for an unknown format", () => {
    const h = scoreFileHeaders({ format: "html", filename: "x.html", byteSize: 3, wantsDownload: false });
    expect(h.get("Content-Type")).toBe("application/octet-stream");
    expect(h.get("Content-Disposition")).toMatch(/^attachment;/);
  });

  it("does not throw on non-Latin-1 filenames", () => {
    const h = scoreFileHeaders({
      format: "pdf",
      filename: "Chopin — ノクターン.pdf",
      byteSize: 3,
      wantsDownload: false,
    });
    expect(h.get("Content-Disposition")).toContain("filename*=UTF-8''");
  });
});
