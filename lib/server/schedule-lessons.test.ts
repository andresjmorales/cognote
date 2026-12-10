import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  fetchOverlappingLessons,
  fetchSlotOccurrences,
} from "@/lib/server/schedule-lessons";

const PAGE_SIZE = 1_000;
const TEACHER_ID = "00000000-0000-0000-0000-000000000001";
const WEEK_START = "2026-01-05T10:00:00.000Z";
const WEEK_END = "2026-01-12T10:00:00.000Z";
const CANDIDATE_SELECT = "id, starts_at, duration_minutes";
const DETAIL_SELECT = `id, student_id, slot_id, lesson_date, starts_at, duration_minutes, makeup_for, is_home_visit, rescheduled_from_date,
         students ( name ),
         attendance!lesson_id ( id, status, notice_at ),
         lesson_notes ( body, private_body, shared_with_parent, emailed_at )`;

type CandidateRow = {
  id: string;
  starts_at: string;
  duration_minutes: number;
};

type LessonRow = CandidateRow & {
  student_id: string;
  slot_id: string | null;
  lesson_date: string;
  makeup_for: string | null;
  is_home_visit: boolean;
  rescheduled_from_date: string | null;
  students: { name: string }[];
  attendance: { id: string; status: string; notice_at: string | null }[];
  lesson_notes: {
    body: string;
    private_body: string;
    shared_with_parent: boolean;
    emailed_at: string | null;
  }[];
};

type QueryResult = { data: unknown[] | null; error: Error | null };

type QueryLog = {
  table: string;
  select: string;
  eq: [string, unknown][];
  lt: [string, unknown][];
  or: string[];
  in: [string, string[]][];
  order: [string, { ascending?: boolean } | undefined][];
  range?: [number, number];
};

type StubOptions = {
  candidatePages?: CandidateRow[][];
  detailRows?: LessonRow[];
  candidateError?: Error;
  detailError?: Error;
};

function lesson(id: string, startsAt: string, durationMinutes = 60): LessonRow {
  return {
    id,
    student_id: "student-1",
    slot_id: null,
    lesson_date: startsAt.slice(0, 10),
    starts_at: startsAt,
    duration_minutes: durationMinutes,
    makeup_for: null,
    is_home_visit: false,
    rescheduled_from_date: null,
    students: [{ name: "Student" }],
    attendance: [],
    lesson_notes: [],
  };
}

/** Fluent Supabase stub: candidate pages resolve by range; details resolve by id chunk. */
function stubSupabase(options: StubOptions = {}) {
  const queries: QueryLog[] = [];

  function resolveQuery(query: QueryLog): QueryResult {
    if (query.select === CANDIDATE_SELECT) {
      if (options.candidateError) {
        return { data: null, error: options.candidateError };
      }
      const offset = query.range?.[0] ?? 0;
      const page = options.candidatePages?.[offset / PAGE_SIZE] ?? [];
      return { data: page, error: null };
    }

    if (options.detailError) {
      return { data: null, error: options.detailError };
    }
    const ids = new Set(query.in.find(([column]) => column === "id")?.[1] ?? []);
    return {
      data: (options.detailRows ?? []).filter((row) => ids.has(row.id)),
      error: null,
    };
  }

  const client = {
    from(table: string) {
      const query: QueryLog = {
        table,
        select: "",
        eq: [],
        lt: [],
        or: [],
        in: [],
        order: [],
      };
      queries.push(query);
      const builder = {
        select(columns: string) {
          query.select = columns;
          return builder;
        },
        eq(column: string, value: unknown) {
          query.eq.push([column, value]);
          return builder;
        },
        lt(column: string, value: unknown) {
          query.lt.push([column, value]);
          return builder;
        },
        or(filter: string) {
          query.or.push(filter);
          return builder;
        },
        in(column: string, values: string[]) {
          query.in.push([column, values]);
          return builder;
        },
        order(column: string, opts?: { ascending?: boolean }) {
          query.order.push([column, opts]);
          return builder;
        },
        range(from: number, to: number) {
          query.range = [from, to];
          return builder;
        },
        then(
          onfulfilled: (result: QueryResult) => unknown,
          onrejected?: (reason: unknown) => unknown
        ) {
          return Promise.resolve(resolveQuery(query)).then(onfulfilled, onrejected);
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;

  return { client, queries };
}

function historicalCandidates(count: number, startsAt = "2026-01-05T09:00:00.000Z") {
  return Array.from({ length: count }, (_, index) => ({
    id: `historical-${String(index).padStart(4, "0")}`,
    starts_at: startsAt,
    duration_minutes: 60,
  }));
}

function overlappingCandidates(count: number) {
  const firstStart = Date.parse(WEEK_START);
  return Array.from({ length: count }, (_, index) => ({
    id: `overlap-${String(index).padStart(4, "0")}`,
    starts_at: new Date(firstStart + index * 60_000).toISOString(),
    duration_minutes: 30,
  }));
}

describe("fetchOverlappingLessons", () => {
  it("skips the detail query when there are no candidates", async () => {
    const { client, queries } = stubSupabase({ candidatePages: [[]] });

    await expect(
      fetchOverlappingLessons(client, TEACHER_ID, WEEK_END, WEEK_START)
    ).resolves.toEqual([]);

    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatchObject({
      table: "lessons",
      select: CANDIDATE_SELECT,
      eq: [["teacher_id", TEACHER_ID]],
      lt: [["starts_at", WEEK_END]],
      // Only recent starts or day-plus lessons can reach into the window.
      or: [
        "starts_at.gte.2026-01-04T10:00:00.000Z,duration_minutes.gt.1440",
      ],
      order: [
        ["starts_at", { ascending: true }],
        ["id", { ascending: true }],
      ],
      range: [0, 999],
    });
  });

  it("uses exact half-open overlap and skips invalid candidate values", async () => {
    const candidates: CandidateRow[] = [
      { id: "ends-at-start", starts_at: "2026-01-05T09:00:00.000Z", duration_minutes: 60 },
      { id: "starts-at-end", starts_at: WEEK_END, duration_minutes: 60 },
      { id: "overlap", starts_at: "2026-01-05T09:30:00.000Z", duration_minutes: 60 },
      { id: "starts-at-start", starts_at: WEEK_START, duration_minutes: 30 },
      { id: "bad-time", starts_at: "not-a-date", duration_minutes: 60 },
      { id: "bad-duration", starts_at: "2026-01-05T10:00:00.000Z", duration_minutes: Number.NaN },
      { id: "zero-duration", starts_at: "2026-01-05T10:00:00.000Z", duration_minutes: 0 },
      { id: "negative-duration", starts_at: "2026-01-05T10:00:00.000Z", duration_minutes: -30 },
    ];
    const { client, queries } = stubSupabase({
      candidatePages: [candidates],
      detailRows: candidates.map((candidate) => lesson(candidate.id, candidate.starts_at)),
    });

    const rows = await fetchOverlappingLessons(client, TEACHER_ID, WEEK_END, WEEK_START);

    expect(rows.map((row) => row.id)).toEqual(["overlap", "starts-at-start"]);
    expect(queries[1].select).toBe(DETAIL_SELECT);
    expect(queries[1].eq).toEqual([["teacher_id", TEACHER_ID]]);
    expect(queries[1].in).toEqual([["id", ["overlap", "starts-at-start"]]]);
  });

  it("fetches the second candidate page when only candidate 1,001 overlaps", async () => {
    const visible = {
      id: "visible",
      starts_at: "2026-01-06T10:00:00.000Z",
      duration_minutes: 60,
    };
    const { client, queries } = stubSupabase({
      candidatePages: [historicalCandidates(PAGE_SIZE), [visible]],
      detailRows: [lesson(visible.id, visible.starts_at)],
    });

    const rows = await fetchOverlappingLessons(client, TEACHER_ID, WEEK_END, WEEK_START);

    expect(rows.map((row) => row.id)).toEqual(["visible"]);
    expect(queries.filter((query) => query.select === CANDIDATE_SELECT).map((query) => query.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(queries.filter((query) => query.select === DETAIL_SELECT)).toHaveLength(1);
    expect(queries.at(-1)?.in).toEqual([["id", ["visible"]]]);
  });

  it("chunks more than 1,000 overlapping ids and returns every row sorted", async () => {
    const candidates = overlappingCandidates(PAGE_SIZE + 1);
    const { client, queries } = stubSupabase({
      candidatePages: [candidates.slice(0, PAGE_SIZE), candidates.slice(PAGE_SIZE)],
      detailRows: [...candidates]
        .reverse()
        .map((candidate) => lesson(candidate.id, candidate.starts_at, candidate.duration_minutes)),
    });

    const rows = await fetchOverlappingLessons(client, TEACHER_ID, WEEK_END, WEEK_START);
    const detailQueries = queries.filter((query) => query.select === DETAIL_SELECT);

    expect(rows).toHaveLength(PAGE_SIZE + 1);
    expect(rows.map((row) => row.id)).toEqual(candidates.map((candidate) => candidate.id));
    expect(detailQueries.map((query) => query.in[0][1].length)).toEqual([PAGE_SIZE, 1]);
    expect(detailQueries.every((query) => query.eq[0][1] === TEACHER_ID)).toBe(true);
    expect(detailQueries.every((query) => query.order.length === 2)).toBe(true);
  });

  it("throws when the candidate query fails", async () => {
    const { client, queries } = stubSupabase({
      candidateError: new Error("candidate query failed"),
    });

    await expect(
      fetchOverlappingLessons(client, TEACHER_ID, WEEK_END, WEEK_START)
    ).rejects.toThrow("candidate query failed");
    expect(queries).toHaveLength(1);
  });

  it("throws when a detail query fails", async () => {
    const candidate = {
      id: "visible",
      starts_at: "2026-01-06T10:00:00.000Z",
      duration_minutes: 60,
    };
    const { client } = stubSupabase({
      candidatePages: [[candidate]],
      detailError: new Error("detail query failed"),
    });

    await expect(
      fetchOverlappingLessons(client, TEACHER_ID, WEEK_END, WEEK_START)
    ).rejects.toThrow("detail query failed");
  });

  it("throws instead of looping on a repeated full candidate page", async () => {
    const repeatedPage = historicalCandidates(PAGE_SIZE);
    const { client, queries } = stubSupabase({
      candidatePages: [repeatedPage, repeatedPage],
    });

    await expect(
      fetchOverlappingLessons(client, TEACHER_ID, WEEK_END, WEEK_START)
    ).rejects.toThrow(/no progress/);
    expect(queries.filter((query) => query.select === CANDIDATE_SELECT)).toHaveLength(2);
  });
});

describe("fetchSlotOccurrences", () => {
  /** Minimal stub that applies eq/in filters to a fixed set of rows. */
  function stubRows(rows: LessonRow[]) {
    const queries: { eq: [string, unknown][]; in: [string, string[]][]; select: string }[] = [];
    const client = {
      from() {
        const query = { eq: [] as [string, unknown][], in: [] as [string, string[]][], select: "" };
        queries.push(query);
        const builder = {
          select(columns: string) {
            query.select = columns;
            return builder;
          },
          eq(column: string, value: unknown) {
            query.eq.push([column, value]);
            return builder;
          },
          in(column: string, values: string[]) {
            query.in.push([column, values]);
            return builder;
          },
          then(resolve: (result: QueryResult) => unknown) {
            const data = rows.filter((row) =>
              query.in.every(([column, values]) =>
                values.includes(String(row[column as keyof LessonRow]))
              )
            );
            return Promise.resolve({ data, error: null }).then(resolve);
          },
        };
        return builder;
      },
    };
    return { client: client as unknown as SupabaseClient, queries };
  }

  it("skips the query when nothing is asked for", async () => {
    const { client, queries } = stubRows([]);
    expect(await fetchSlotOccurrences(client, TEACHER_ID, [])).toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it("returns only the exact slot/date pairs asked for, with full details", async () => {
    const mondayA = { ...lesson("a-mon", "2026-01-05T15:00:00.000Z"), slot_id: "slot-a" };
    const tuesdayA = { ...lesson("a-tue", "2026-01-06T15:00:00.000Z"), slot_id: "slot-a" };
    const tuesdayB = { ...lesson("b-tue", "2026-01-06T16:00:00.000Z"), slot_id: "slot-b" };
    const { client, queries } = stubRows([mondayA, tuesdayA, tuesdayB]);

    // slot-a on Tuesday is in both IN lists but was not asked for.
    const rows = await fetchSlotOccurrences(client, TEACHER_ID, [
      { slot_id: "slot-a", lesson_date: "2026-01-05" },
      { slot_id: "slot-b", lesson_date: "2026-01-06" },
    ]);

    expect(rows.map((row) => row.id).sort()).toEqual(["a-mon", "b-tue"]);
    expect(queries).toHaveLength(1);
    expect(queries[0].select).toBe(DETAIL_SELECT);
    expect(queries[0].eq).toContainEqual(["teacher_id", TEACHER_ID]);
  });
});
