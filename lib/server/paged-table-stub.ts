/**
 * Test stub: a select builder over in-memory rows that caps every response at
 * 1,000 rows, as PostgREST does. Filters other than paging are ignored.
 */
export const STUB_MAX_ROWS = 1000;

export function pagedTable(
  rows: { id: string }[],
  error: { message: string } | null = null
) {
  let after: string | null = null;
  let limit = STUB_MAX_ROWS;
  const builder: Record<string, unknown> = {
    gt: (_column: string, value: string) => {
      after = value;
      return builder;
    },
    limit: (count: number) => {
      limit = Math.min(count, STUB_MAX_ROWS);
      return builder;
    },
    maybeSingle: () => Promise.resolve({ data: error ? null : (rows[0] ?? null), error }),
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
      const sorted = [...rows].sort((a, b) => a.id.localeCompare(b.id));
      const from = after === null ? sorted : sorted.filter((r) => r.id > after!);
      return Promise.resolve(
        error ? { data: null, error } : { data: from.slice(0, limit), error: null }
      ).then(resolve, reject);
    },
  };
  for (const method of ["select", "eq", "in", "is", "not", "gte", "lte", "order"]) {
    builder[method] = () => builder;
  }
  return builder;
}
