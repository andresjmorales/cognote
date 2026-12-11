import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = {
  id: string;
  student_id: string;
  slot_id: string | null;
  lesson_date: string;
  starts_at: string;
  duration_minutes: number;
  students: { name: string }[];
  attendance: { id: string; status: string; notice_at: string | null }[];
};

let lessonRows: Row[] = [];

vi.mock("@/lib/server/schedule-lessons", () => ({
  fetchOverlappingLessons: vi.fn(
    async (_s: unknown, _t: string, startsBefore: string, endsAfter: string) =>
      lessonRows.filter((row) => {
        const start = Date.parse(row.starts_at);
        const end = start + row.duration_minutes * 60_000;
        return start < Date.parse(startsBefore) && end > Date.parse(endsAfter);
      })
  ),
}));

const { findScheduleConflicts, slotOverlapResponse } = await import(
  "@/lib/server/schedule-conflicts"
);

/** Events table stub: every query resolves to the given rows. */
function supabaseWithEvents(
  events: { id: string; title: string; starts_at: string; ends_at: string | null }[]
): SupabaseClient {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "lt", "gt", "gte", "is"]) {
    chain[method] = () => chain;
  }
  // Timed vs point events are split by the route; the stub returns each
  // event from the query matching its kind.
  let pointQuery = false;
  chain.is = () => {
    pointQuery = true;
    return chain;
  };
  chain.then = (resolve: (value: unknown) => void) => {
    const data = events.filter((e) => (e.ends_at === null) === pointQuery);
    pointQuery = false;
    resolve({ data, error: null });
  };
  return { from: () => chain } as unknown as SupabaseClient;
}

function row(
  id: string,
  startsAt: string,
  options: Partial<Row> & { status?: string } = {}
): Row {
  return {
    id,
    student_id: "student-other",
    slot_id: null,
    lesson_date: startsAt.slice(0, 10),
    starts_at: startsAt,
    duration_minutes: 30,
    students: [{ name: `Student ${id}` }],
    attendance: options.status
      ? [{ id: `att-${id}`, status: options.status, notice_at: null }]
      : [],
    ...options,
  };
}

beforeEach(() => {
  lessonRows = [];
});

describe("findScheduleConflicts", () => {
  it("reports overlapping lessons and events with names", async () => {
    lessonRows = [row("a", "2030-01-07T16:15:00.000Z")];
    const supabase = supabaseWithEvents([
      {
        id: "e1",
        title: "Recital",
        starts_at: "2030-01-07T16:00:00.000Z",
        ends_at: "2030-01-07T17:00:00.000Z",
      },
    ]);
    const conflicts = await findScheduleConflicts(supabase, "t", [
      { startsAt: "2030-01-07T16:00:00.000Z", durationMinutes: 30 },
    ]);
    expect(conflicts.lessons).toEqual([
      {
        id: "a",
        studentName: "Student a",
        startsAt: "2030-01-07T16:15:00.000Z",
        durationMinutes: 30,
      },
    ]);
    expect(conflicts.events.map((e) => e.title)).toEqual(["Recital"]);
  });

  it("ignores cancelled lessons, which free their time", async () => {
    lessonRows = [
      row("student-cancelled", "2030-01-07T16:00:00.000Z", {
        status: "student_cancel",
      }),
      row("teacher-cancelled", "2030-01-07T16:00:00.000Z", {
        status: "teacher_cancel",
      }),
      row("no-show", "2030-01-07T16:00:00.000Z", { status: "no_show" }),
    ];
    const conflicts = await findScheduleConflicts(supabaseWithEvents([]), "t", [
      { startsAt: "2030-01-07T16:00:00.000Z", durationMinutes: 30 },
    ]);
    expect(conflicts.lessons.map((l) => l.id)).toEqual(["no-show"]);
  });

  it("skips the lesson being moved and back-to-back lessons", async () => {
    lessonRows = [
      row("self", "2030-01-07T16:00:00.000Z"),
      row("before", "2030-01-07T15:30:00.000Z"),
      row("after", "2030-01-07T16:30:00.000Z"),
    ];
    const conflicts = await findScheduleConflicts(
      supabaseWithEvents([]),
      "t",
      [{ startsAt: "2030-01-07T16:00:00.000Z", durationMinutes: 30 }],
      { excludeLessonId: "self" }
    );
    expect(conflicts.lessons).toEqual([]);
  });
});

describe("slotOverlapResponse", () => {
  const slot = {
    id: "slot-1",
    teacher_id: "t",
    student_id: "s",
    day_of_week: 1, // Monday
    start_time: "10:00",
    duration_minutes: 30,
    start_date: "2030-01-01",
    end_date: "2030-01-31",
    active: true,
  };
  const args = { timeZone: "UTC", today: "2030-01-01" };

  it("returns 409 when a proposed occurrence overlaps", async () => {
    lessonRows = [row("other", "2030-01-14T10:15:00.000Z")];
    const res = await slotOverlapResponse(supabaseWithEvents([]), "t", {
      ...args,
      slot,
    });
    expect(res?.status).toBe(409);
    const body = await res!.json();
    expect(body.conflicts.lessons.map((l: { id: string }) => l.id)).toEqual([
      "other",
    ]);
  });

  it("ignores the slot's own lessons", async () => {
    lessonRows = [
      row("own", "2030-01-14T10:00:00.000Z", { slot_id: "slot-1" }),
    ];
    const res = await slotOverlapResponse(supabaseWithEvents([]), "t", {
      ...args,
      slot,
    });
    expect(res).toBeNull();
  });

  it("doesn't re-flag overlaps the slot already had before an edit", async () => {
    // A sibling deliberately overlaps 10:15 every Monday; extending the
    // lesson to 45 minutes keeps that same overlap and adds no new one.
    lessonRows = [
      row("sibling-1", "2030-01-07T10:15:00.000Z"),
      row("sibling-2", "2030-01-14T10:15:00.000Z"),
    ];
    const res = await slotOverlapResponse(supabaseWithEvents([]), "t", {
      ...args,
      slot: { ...slot, duration_minutes: 45 },
      previous: slot,
    });
    expect(res).toBeNull();
  });

  it("flags only the new overlaps an edit introduces", async () => {
    lessonRows = [
      row("sibling", "2030-01-07T10:15:00.000Z"),
      row("later", "2030-01-07T10:40:00.000Z"),
    ];
    const res = await slotOverlapResponse(supabaseWithEvents([]), "t", {
      ...args,
      slot: { ...slot, duration_minutes: 45 },
      previous: slot,
    });
    const body = await res!.json();
    expect(body.conflicts.lessons.map((l: { id: string }) => l.id)).toEqual([
      "later",
    ]);
  });
});
