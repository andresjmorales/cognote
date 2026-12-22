/**
 * PostgREST returns at most `max_rows` (1,000 by default) per request and does
 * not say when it cut a result short. Any read that must be complete (exports,
 * "was this lesson already invoiced?") has to page.
 */
export const FETCH_ALL_PAGE_SIZE = 500;

interface PageResult {
  data: unknown;
  error: { message: string } | null;
}

/** The part of a Supabase select builder paging needs. */
interface PageableQuery extends PromiseLike<PageResult> {
  gt(column: string, value: string): PageableQuery;
  order(column: string, options: { ascending: boolean }): PageableQuery;
  limit(count: number): PageableQuery;
}

/**
 * Every row a select matches, whatever its size. `makeQuery` builds a fresh
 * query with its filters and without `order` or `limit`; the select must
 * include `id`.
 *
 * Pages follow the id rather than an offset, so a row written or deleted
 * between two pages cannot make another one repeat or go missing. Throws on
 * any failed page: a partial answer is never returned as if it were whole.
 */
export async function fetchAllRows<T extends { id: string }>(
  makeQuery: () => unknown,
  pageSize: number = FETCH_ALL_PAGE_SIZE
): Promise<T[]> {
  const rows: T[] = [];
  let lastId: string | null = null;

  while (true) {
    let query = makeQuery() as PageableQuery;
    if (lastId !== null) query = query.gt("id", lastId);
    const { data, error } = await query.order("id", { ascending: true }).limit(pageSize);
    if (error) throw new Error(error.message);

    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < pageSize) return rows;
    lastId = page[page.length - 1].id;
  }
}
