import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DATA_EXPORT_VERSION,
  buildStudioExport,
  parseExportPayload,
  importStudioExport,
  type StudioDataExport,
} from "@/lib/data-transfer";
import { pagedTable } from "@/lib/server/paged-table-stub";

function emptyTables(): StudioDataExport["tables"] {
  return {
    studio_policies: null,
    guardians: [],
    students: [],
    plans: [],
    lesson_slots: [],
    lessons: [],
    attendance: [],
    lesson_notes: [],
    student_plans: [],
    practice_sessions: [],
    note_attempts: [],
    flashcard_progress: [],
    skill_dimensions: [],
    skill_assessments: [],
    invoices: [],
    invoice_items: [],
    payments: [],
  };
}

function payloadWithVersion(version: number): StudioDataExport {
  return {
    version,
    exportedAt: new Date().toISOString(),
    teacherId: "00000000-0000-0000-0000-000000000001",
    tables: emptyTables(),
  };
}

/** Minimal stub: records upserts per table, returns no errors. */
function stubSupabase(upserts: Record<string, unknown[]>): SupabaseClient {
  return {
    from(table: string) {
      return {
        upsert(rows: unknown[]) {
          upserts[table] = [...(upserts[table] ?? []), ...rows];
          return Promise.resolve({ error: null });
        },
        select() {
          return {
            eq() {
              return {
                maybeSingle: () =>
                  Promise.resolve({ data: { display_name: "Existing Name" } }),
              };
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;
}

describe("parseExportPayload", () => {
  it("accepts current-version (v2) files", () => {
    expect(parseExportPayload(payloadWithVersion(DATA_EXPORT_VERSION))).not.toBeNull();
  });

  it("accepts legacy v1 files", () => {
    expect(parseExportPayload(payloadWithVersion(1))).not.toBeNull();
  });

  it("rejects unknown future versions", () => {
    expect(parseExportPayload(payloadWithVersion(3))).toBeNull();
  });

  it("rejects payloads without tables", () => {
    const bad = { version: DATA_EXPORT_VERSION, exportedAt: "", teacherId: "" };
    expect(parseExportPayload(bad)).toBeNull();
  });
});

describe("importStudioExport", () => {
  const teacherId = "00000000-0000-0000-0000-000000000002";

  it("imports a v1 file (no v2 tables) without errors", async () => {
    const upserts: Record<string, unknown[]> = {};
    const payload = payloadWithVersion(1);
    payload.tables.students = [{ id: "s1", name: "Ada" }];

    const result = await importStudioExport(stubSupabase(upserts), teacherId, payload);

    expect(result.ok).toBe(true);
    expect(upserts.students).toEqual([{ id: "s1", name: "Ada", teacher_id: teacherId }]);
    // v2-only tables have no rows to upsert in a v1 file
    expect(upserts.music_library_items).toBeUndefined();
    expect(upserts.events).toBeUndefined();
  });

  it("imports v2 music/event tables and rewrites teacher_id", async () => {
    const upserts: Record<string, unknown[]> = {};
    const payload = payloadWithVersion(DATA_EXPORT_VERSION);
    payload.tables.music_library_items = [
      { id: "m1", title: "Sonatina", teacher_id: "someone-else" },
    ];
    payload.tables.sheet_music_assignments = [{ id: "a1", music_item_id: "m1" }];
    payload.tables.events = [{ id: "e1", title: "Recital", teacher_id: "someone-else" }];
    payload.tables.event_students = [{ id: "es1", event_id: "e1" }];
    payload.tables.event_rsvps = [{ id: "r1", event_id: "e1" }];

    const result = await importStudioExport(stubSupabase(upserts), teacherId, payload);

    expect(result.ok).toBe(true);
    expect(upserts.music_library_items?.[0]).toMatchObject({
      id: "m1",
      teacher_id: teacherId,
    });
    expect(upserts.events?.[0]).toMatchObject({ id: "e1", teacher_id: teacherId });
    expect(upserts.sheet_music_assignments).toHaveLength(1);
    expect(upserts.event_students).toHaveLength(1);
    expect(upserts.event_rsvps).toHaveLength(1);
  });

  it("restores the rate history before the lessons it prices", async () => {
    const order: string[] = [];
    const upserts: Record<string, unknown[]> = {};
    const payload = payloadWithVersion(DATA_EXPORT_VERSION);
    payload.tables.studio_policies = { default_rate_cents: 6000 };
    payload.tables.lessons = [{ id: "l1" }];
    payload.tables.rate_changes = [{ id: "rc1", teacher_id: "someone-else" }];
    const stub = stubSupabase(upserts) as unknown as { from: (t: string) => unknown };
    const from = stub.from.bind(stub);
    stub.from = (table: string) => {
      order.push(table);
      return from(table);
    };

    const result = await importStudioExport(
      stub as unknown as Parameters<typeof importStudioExport>[0],
      teacherId,
      payload
    );

    expect(result.ok).toBe(true);
    expect(upserts.rate_changes).toEqual([{ id: "rc1", teacher_id: teacherId }]);
    // The database only logs a rate change once lessons exist.
    expect(order).toEqual(["studio_policies", "rate_changes", "lessons"]);
  });

  it("keeps the account's saved keys when restoring its own export", async () => {
    const upserts: Record<string, unknown[]> = {};
    const payload = payloadWithVersion(DATA_EXPORT_VERSION);
    payload.tables.studio_policies = {
      studio_name: "Studio",
      stripe_secret_key: null,
      ai_api_key: null,
    };
    await importStudioExport(stubSupabase(upserts), teacherId, payload);
    expect(upserts.studio_policies).toEqual([
      { studio_name: "Studio", teacher_id: teacherId },
    ]);
  });

  it("rejects unsupported versions", async () => {
    const result = await importStudioExport(
      stubSupabase({}),
      teacherId,
      payloadWithVersion(99)
    );
    expect(result.ok).toBe(false);
  });
});

describe("buildStudioExport", () => {
  const teacherId = "00000000-0000-0000-0000-000000000001";
  const rows = (n: number, extra: Record<string, unknown> = {}) =>
    Array.from({ length: n }, (_, i) => ({ id: String(i).padStart(6, "0"), ...extra }));

  function studio(
    tables: Record<string, { id: string }[]>,
    errors: Record<string, { message: string }> = {}
  ): SupabaseClient {
    return {
      from: (table: string) => pagedTable(tables[table] ?? [], errors[table]),
    } as unknown as SupabaseClient;
  }

  it("includes every row of tables past the 1,000-row response cap", async () => {
    const payload = await buildStudioExport(
      studio({
        lessons: rows(1235),
        attendance: rows(1202, { lessons: {} }),
        note_attempts: rows(2510, { practice_sessions: {} }),
        studio_documents: rows(2),
      }),
      teacherId
    );
    expect(payload.tables.lessons).toHaveLength(1235);
    expect(payload.tables.attendance).toHaveLength(1202);
    expect(payload.tables.note_attempts).toHaveLength(2510);
    expect(payload.tables.studio_documents).toHaveLength(2);
    // The join used to find the owner is not a column, so an import of it
    // would be rejected.
    expect(payload.tables.attendance[0]).toEqual({ id: "000000" });
  });

  it("fails, naming the table, rather than hand over a partial backup", async () => {
    await expect(
      buildStudioExport(
        studio({ lessons: rows(3) }, { invoice_items: { message: "timeout" } }),
        teacherId
      )
    ).rejects.toThrow("Could not export invoice items: timeout");
  });

  it("restores documents only to the account that holds their files", async () => {
    const payload = payloadWithVersion(DATA_EXPORT_VERSION);
    payload.tables.studio_documents = [
      { id: "d1", storage_path: `${teacherId}/d1/policy.pdf` },
    ];
    const same: Record<string, unknown[]> = {};
    await importStudioExport(stubSupabase(same), teacherId, payload);
    expect(same.studio_documents).toHaveLength(1);

    const other: Record<string, unknown[]> = {};
    await importStudioExport(
      stubSupabase(other),
      "00000000-0000-0000-0000-000000000002",
      payload
    );
    expect(other.studio_documents).toBeUndefined();
  });
});
