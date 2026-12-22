import { describe, expect, it } from "vitest";
import { fetchAllRows } from "@/lib/server/fetch-all";
import { pagedTable } from "@/lib/server/paged-table-stub";

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: String(i).padStart(5, "0"), n: i }));

describe("fetchAllRows", () => {
  it.each([0, 1, 499, 500, 501, 1000, 1234])("returns all %i rows once", async (n) => {
    const result = await fetchAllRows(() => pagedTable(rows(n)));
    expect(result).toEqual(rows(n));
  });

  it("throws instead of returning the pages it already has", async () => {
    let calls = 0;
    await expect(
      fetchAllRows(() => {
        calls += 1;
        return calls === 1
          ? pagedTable(rows(1200))
          : pagedTable([], { message: "connection lost" });
      })
    ).rejects.toThrow("connection lost");
  });
});
