import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  materializeLessons,
  missingOccurrences,
  possibleTodays,
} from "@/lib/server/scheduling";
import { DEFAULT_POLICY, type OccurrenceInsert, type SlotRow } from "@/lib/schedule";

const TEACHER_ID = "teacher-1";

function occurrence(slotId: string, lessonDate: string): OccurrenceInsert {
  return {
    teacher_id: TEACHER_ID,
    student_id: "student-1",
    slot_id: slotId,
    lesson_date: lessonDate,
    starts_at: `${lessonDate}T22:00:00.000Z`,
    duration_minutes: 30,
    is_home_visit: false,
  };
}

/** A Monday 16:00 slot for the whole of January 2026. */
const SLOT: SlotRow = {
  id: "slot-1",
  teacher_id: TEACHER_ID,
  student_id: "student-1",
  day_of_week: 1,
  start_time: "16:00",
  duration_minutes: 30,
  start_date: "2026-01-01",
  end_date: "2026-01-31",
  active: true,
};

/**
 * Stub answering materializeLessons' four reads, recording any upsert. The
 * occurrence-key read is told apart by its select list.
 */
function stubClient(
  existingKeys: { slot_id: string; lesson_date: string }[],
  closures: { data: unknown; error: { code?: string; message: string } | null } = {
    data: [],
    error: null,
  }
) {
  const upserts: OccurrenceInsert[][] = [];
  const result = (data: unknown) => ({ data, error: null });
  const client = {
    from(table: string) {
      let columns = "";
      const builder = {
        select(cols: string) {
          columns = cols;
          return builder;
        },
        eq: () => builder,
        not: () => builder,
        gte: () => builder,
        lte: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: async () => result(null),
        upsert(rows: OccurrenceInsert[]) {
          upserts.push(rows);
          return Promise.resolve(result(null));
        },
        then(resolve: (value: unknown) => unknown) {
          if (table === "studio_closures") return Promise.resolve(closures).then(resolve);
          if (table === "lesson_slots") return Promise.resolve(result([SLOT])).then(resolve);
          if (columns === "slot_id, lesson_date") {
            return Promise.resolve(result(existingKeys)).then(resolve);
          }
          // Moved lessons: none.
          return Promise.resolve(result([])).then(resolve);
        },
      };
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, upserts };
}

describe("possibleTodays", () => {
  it("spans the UTC date ±1 day, covering every timezone", () => {
    expect(possibleTodays(new Date("2026-03-01T00:30:00Z"))).toEqual({
      earliest: "2026-02-28",
      latest: "2026-03-02",
    });
  });
});

describe("missingOccurrences", () => {
  it("keeps only occurrences with no lesson row yet", () => {
    const rows = [
      occurrence("slot-1", "2026-01-05"),
      occurrence("slot-1", "2026-01-12"),
      occurrence("slot-2", "2026-01-05"),
    ];
    const missing = missingOccurrences(
      rows,
      new Set(["slot-1|2026-01-05", "slot-2|2026-01-05"])
    );
    expect(missing).toEqual([occurrence("slot-1", "2026-01-12")]);
  });
});

describe("materializeLessons", () => {
  it("writes nothing when every occurrence already exists", async () => {
    const { client, upserts } = stubClient([
      { slot_id: "slot-1", lesson_date: "2026-01-05" },
      { slot_id: "slot-1", lesson_date: "2026-01-12" },
    ]);
    await materializeLessons(client, TEACHER_ID, "2026-01-01", "2026-01-14", DEFAULT_POLICY);
    expect(upserts).toEqual([]);
  });

  it("inserts only the missing occurrences", async () => {
    const { client, upserts } = stubClient([
      { slot_id: "slot-1", lesson_date: "2026-01-05" },
    ]);
    await materializeLessons(client, TEACHER_ID, "2026-01-01", "2026-01-14", DEFAULT_POLICY);
    expect(upserts).toHaveLength(1);
    expect(upserts[0].map((row) => row.lesson_date)).toEqual(["2026-01-12"]);
  });
});

describe("studio closures", () => {
  const JANUARY = ["2026-01-05", "2026-01-12", "2026-01-19", "2026-01-26"];
  const created = async (closures: Parameters<typeof stubClient>[1]) => {
    const { client, upserts } = stubClient([], closures);
    await materializeLessons(client, TEACHER_ID, "2026-01-01", "2026-01-31", DEFAULT_POLICY);
    return upserts.flat().map((row) => row.lesson_date);
  };

  it("creates no lessons on closed days, first and last day included", async () => {
    const closure = { id: "c", title: "", start_date: "2026-01-12", end_date: "2026-01-19" };
    expect(await created({ data: [closure], error: null })).toEqual([
      "2026-01-05",
      "2026-01-26",
    ]);
  });

  it("creates nothing when closures can't be read, rather than a holiday lesson", async () => {
    expect(await created({ data: null, error: { message: "timeout" } })).toEqual([]);
  });

  it("carries on while the closures table does not exist yet", async () => {
    expect(
      await created({ data: null, error: { code: "PGRST205", message: "missing" } })
    ).toEqual(JANUARY);
  });
});
