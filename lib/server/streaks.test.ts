import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_POLICY } from "@/lib/schedule";
import { loadStudentStreakSummary } from "./streaks";

function clientReturning(plans: unknown[]) {
  const from = vi.fn(() => ({
    select: () => ({
      eq: () => Promise.resolve({ data: plans, error: null }),
    }),
  }));
  return { client: { from } as unknown as SupabaseClient, from };
}

const plans = [
  {
    id: "p1",
    practice_sessions: [
      { mode: "lesson", completed_at: new Date().toISOString() },
    ],
    flashcard_progress: [],
  },
];

describe("loadStudentStreakSummary", () => {
  it("skips the query for a loaded policy with streaks off", async () => {
    const { client, from } = clientReturning(plans);
    const result = await loadStudentStreakSummary(client, "s1", {
      ...DEFAULT_POLICY,
      streaks_enabled: false,
    });
    expect(result).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it("returns null for a pending policy with streaks off", async () => {
    const { client } = clientReturning(plans);
    const result = await loadStudentStreakSummary(
      client,
      "s1",
      Promise.resolve({ ...DEFAULT_POLICY, streaks_enabled: false })
    );
    expect(result).toBeNull();
  });

  it("gives the same summary for a pending policy as a loaded one", async () => {
    const policy = { ...DEFAULT_POLICY, streaks_enabled: true };
    const loaded = await loadStudentStreakSummary(
      clientReturning(plans).client,
      "s1",
      policy
    );
    const pending = await loadStudentStreakSummary(
      clientReturning(plans).client,
      "s1",
      Promise.resolve(policy)
    );
    expect(loaded).not.toBeNull();
    expect(loaded?.completedQuizCount).toBe(1);
    expect(pending).toEqual(loaded);
  });
});
