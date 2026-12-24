import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pagedTable } from "@/lib/server/paged-table-stub";
import { loadUnmarkedLessons } from "@/lib/server/unmarked-lessons";

const NOW = new Date("2026-08-20T18:00:00Z");

function lesson(id: string, startsAt: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    lesson_date: startsAt.slice(0, 10),
    starts_at: startsAt,
    duration_minutes: 30,
    students: { id: "s1", name: "Ada", archived_at: null },
    attendance: null,
    ...extra,
  };
}

async function load(rows: { id: string }[]) {
  const client = { from: () => pagedTable(rows) } as unknown as SupabaseClient;
  const found = await loadUnmarkedLessons(client, "t", "2026-08-01", "2026-08-31", NOW);
  return found.map((l) => l.lessonId);
}

describe("loadUnmarkedLessons", () => {
  it("returns ended lessons without attendance, oldest first", async () => {
    expect(
      await load([
        lesson("a", "2026-08-19T16:00:00Z"),
        lesson("b", "2026-08-05T16:00:00Z"),
        lesson("marked", "2026-08-06T16:00:00Z", { attendance: { id: "x" } }),
        lesson("marked-list", "2026-08-06T16:00:00Z", { attendance: [{ id: "x" }] }),
      ])
    ).toEqual(["b", "a"]);
  });

  it("ignores lessons that are still running or yet to start", async () => {
    expect(
      await load([
        lesson("running", "2026-08-20T17:45:00Z"),
        lesson("just-ended", "2026-08-20T17:30:00Z"),
        lesson("future", "2026-08-21T16:00:00Z"),
      ])
    ).toEqual(["just-ended"]);
  });

  it("ignores lessons after the student was archived", async () => {
    const students = { id: "s2", name: "Bea", archived_at: "2026-08-10T00:00:00Z" };
    expect(
      await load([
        lesson("before", "2026-08-05T16:00:00Z", { students }),
        lesson("after", "2026-08-12T16:00:00Z", { students }),
      ])
    ).toEqual(["before"]);
  });
});
