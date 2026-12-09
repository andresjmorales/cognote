import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Row = Record<string, unknown>;
const db: { guardians: Row[]; studio_documents: Row[] } = {
  guardians: [],
  studio_documents: [],
};
const download = vi.fn();

/** Tiny query builder: chained .eq() filters, then .maybeSingle(). */
function from(table: keyof typeof db) {
  const filters: [string, unknown][] = [];
  const builder = {
    select: () => builder,
    eq: (col: string, value: unknown) => {
      filters.push([col, value]);
      return builder;
    },
    maybeSingle: async () => ({
      data: db[table].find((row) => filters.every(([c, v]) => row[c] === v)) ?? null,
    }),
  };
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from,
    storage: { from: () => ({ download }) },
  }),
}));

const { GET } = await import("@/app/api/portal/[token]/documents/[id]/route");

function call(token: string, id: string, query = "") {
  return GET(new NextRequest(`http://test/api/portal/${token}/documents/${id}${query}`), {
    params: Promise.resolve({ token, id }),
  });
}

describe("portal studio document route", () => {
  beforeEach(() => {
    db.guardians = [
      { portal_token: "fam-a", teacher_id: "t1" },
      { portal_token: "fam-other", teacher_id: "t2" },
    ];
    db.studio_documents = [
      { id: "shared", teacher_id: "t1", shared_with_families: true, storage_path: "t1/shared/policy.pdf", original_filename: "policy.pdf" },
      { id: "private", teacher_id: "t1", shared_with_families: false, storage_path: "t1/private/notes.pdf", original_filename: "notes.pdf" },
      { id: "contract", teacher_id: "t1", shared_with_families: true, storage_path: "t1/contract/c.docx", original_filename: "c.docx" },
    ];
    download.mockReset();
    download.mockResolvedValue({ data: new Blob(["%PDF-1.7"]), error: null });
  });

  it("serves a shared document to a family of that teacher", async () => {
    const res = await call("fam-a", "shared");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^inline;/);
  });

  it("forces non-renderable types to download", async () => {
    const res = await call("fam-a", "contract");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
  });

  it("hides private documents", async () => {
    expect((await call("fam-a", "private")).status).toBe(404);
    expect(download).not.toHaveBeenCalled();
  });

  it("hides another teacher's shared documents", async () => {
    expect((await call("fam-other", "shared")).status).toBe(404);
  });

  it("rejects unknown tokens", async () => {
    expect((await call("nope", "shared")).status).toBe(404);
  });
});
