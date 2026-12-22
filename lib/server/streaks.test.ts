import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, DEFAULT_POLICY, toLocalDateString } from "@/lib/schedule";
import { loadStudentStreakSummary } from "./streaks";

function clientReturning(plans: unknown[], logged: string[] = []) {
  const from = vi.fn((table: string) => ({
    select: () => ({
      eq: () =>
        table === "practice_logs"
          ? {
              order: async () => ({
                data: logged.map((practiced_on) => ({ practiced_on })),
                error: null,
              }),
            }
          : Promise.resolve({ data: plans, error: null }),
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

  it("counts logged days only while the studio's practice log is on", async () => {
    const today = toLocalDateString(new Date(), DEFAULT_POLICY.timezone);
    const logged = [today, addDays(today, -1), addDays(today, -2)];
    const streak = async (practice_log_enabled: boolean) =>
      (
        await loadStudentStreakSummary(clientReturning([], logged).client, "s1", {
          ...DEFAULT_POLICY,
          streaks_enabled: true,
          practice_log_enabled,
        })
      )?.currentStreak;
    expect(await streak(true)).toBe(3);
    expect(await streak(false)).toBe(0);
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
