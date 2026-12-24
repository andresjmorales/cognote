import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RateChange } from "@/lib/rate-history";
import { DEFAULT_POLICY, type StudioPolicy } from "@/lib/schedule";
import { derivePeriodItems } from "@/lib/server/billing";
import { pagedTable } from "@/lib/server/paged-table-stub";
import { loadRateImpact } from "@/lib/server/rate-impact";

const POLICY: StudioPolicy = { ...DEFAULT_POLICY, default_rate_cents: 6000 };

function row(id: string, date: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    student_id: "s1",
    lesson_date: date,
    starts_at: `${date}T16:00:00Z`,
    duration_minutes: 60,
    makeup_for: null,
    slot_id: null,
    is_home_visit: false,
    kept_slot_rate_cents: null,
    students: {
      id: "s1",
      name: "Ada",
      guardian_id: "g1",
      archived_at: null,
      default_rate_cents: null,
      travel_fee_cents: null,
    },
    lesson_slots: null,
    attendance: { status: "attended", notice_at: null },
    ...extra,
  };
}

const START_CHARGING: RateChange = {
  id: "c1",
  field: "studio_rate",
  student_id: null,
  slot_id: null,
  old_value: 0,
  new_value: 6000,
  effective_from: "2026-03-15",
  changed_at: "2026-03-15T12:00:00+00:00",
};

/** Invoice lines are filtered by the statuses each read asks for. */
function client(tables: Record<string, { id: string }[]>, invoices: { lessonId: string; status: string }[] = []) {
  return {
    from(table: string) {
      if (table !== "invoice_items") return pagedTable(tables[table] ?? []);
      let statuses: string[] = [];
      let kind = "";
      const builder = pagedTable([]) as Record<string, unknown>;
      builder.eq = (column: string, value: string) => {
        if (column === "kind") kind = value;
        return builder;
      };
      builder.in = (_column: string, values: string[]) => {
        statuses = values;
        return builder;
      };
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({
          data:
            kind === "lesson"
              ? invoices
                  .filter((i) => statuses.includes(i.status))
                  .map((i) => ({
                    id: i.lessonId,
                    lesson_id: i.lessonId,
                    invoices: { id: "inv" },
                  }))
              : [],
          error: null,
        }).then(resolve);
      return builder;
    },
  } as unknown as SupabaseClient;
}

describe("derivePeriodItems with dated rates", () => {
  it("bills each lesson at the rate on its own date", async () => {
    const { items } = await derivePeriodItems(
      client({
        lessons: [row("a", "2026-03-08"), row("b", "2026-03-15")],
        rate_changes: [START_CHARGING],
      }),
      "t",
      "2026-03-01",
      "2026-03-31",
      POLICY
    );
    expect(items.map((i) => [i.lessonId, i.amountCents, i.missingRate])).toEqual([
      ["a", 0, false],
      ["b", 6000, false],
    ]);
  });

  it("does not borrow today's length rate for a date that had none", async () => {
    const lengthRate: RateChange = {
      ...START_CHARGING,
      field: "length_rates",
      old_value: {},
      new_value: { "60": 9900 },
    };
    const { items } = await derivePeriodItems(
      client({
        lessons: [row("a", "2026-03-08")],
        rate_changes: [lengthRate],
      }),
      "t",
      "2026-03-01",
      "2026-03-31",
      { ...POLICY, duration_rate_cents: { 60: 9900 } }
    );
    expect(items[0].amountCents).toBe(6000);
  });

  it("keeps a deleted slot's rate on its lessons", async () => {
    const { items } = await derivePeriodItems(
      client({ lessons: [row("a", "2026-03-08", { kept_slot_rate_cents: 4500 })] }),
      "t",
      "2026-03-01",
      "2026-03-31",
      POLICY
    );
    expect(items[0].amountCents).toBe(4500);
  });
});

describe("loadRateImpact", () => {
  const impact = (
    db: SupabaseClient,
    values: Record<string, unknown> = { studio_rate: 8000 },
    studentId: string | null = null
  ) =>
    loadRateImpact(db, {
      teacherId: "t",
      policy: POLICY,
      proposed: { studentId, values },
      today: "2026-04-01",
    });

  it("lists past lessons with the price before and after", async () => {
    const lessons = await impact(
      client({
        lessons: [
          row("b", "2026-03-20"),
          row("a", "2026-03-08"),
          row("unmarked", "2026-03-21", { attendance: null }),
        ],
        rate_changes: [START_CHARGING],
      })
    );
    expect(lessons.map((l) => [l.lessonId, l.state, l.beforeCents, l.afterCents])).toEqual([
      ["a", "ready", 0, 8000],
      ["b", "ready", 6000, 8000],
      ["unmarked", "waiting", 6000, 8000],
    ]);
  });

  it("leaves out settled lessons and flags drafted ones", async () => {
    const lessons = await impact(
      client(
        { lessons: [row("sent", "2026-03-20"), row("draft", "2026-03-21"), row("open", "2026-03-22")] },
        [
          { lessonId: "sent", status: "sent" },
          { lessonId: "draft", status: "draft" },
        ]
      )
    );
    expect(lessons.map((l) => [l.lessonId, l.state])).toEqual([
      ["draft", "draft"],
      ["open", "ready"],
    ]);
  });

  it("leaves out students the change doesn't reach", async () => {
    const free = { ...row("x", "2026-03-20").students, default_rate_cents: 0 };
    expect(
      await impact(client({ lessons: [row("x", "2026-03-20", { students: free })] }))
    ).toEqual([]);
  });

  it("shows a missing rate as null rather than free", async () => {
    const db = client({ lessons: [row("a", "2026-03-20")] });
    const [lesson] = await loadRateImpact(db, {
      teacherId: "t",
      policy: { ...POLICY, default_rate_cents: null },
      proposed: { studentId: null, values: { studio_rate: 0 } },
      today: "2026-04-01",
    });
    expect(lesson).toMatchObject({ beforeCents: null, afterCents: 0 });
  });
});
