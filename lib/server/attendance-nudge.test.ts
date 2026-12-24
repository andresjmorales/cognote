import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_POLICY } from "@/lib/schedule";
import { sendAttendanceNudge } from "@/lib/server/attendance-nudge";
import { createTeacherNotification } from "@/lib/server/notifications";
import { loadUnmarkedLessons } from "@/lib/server/unmarked-lessons";

vi.mock("@/lib/server/notifications", () => ({ createTeacherNotification: vi.fn() }));
vi.mock("@/lib/server/scheduling", () => ({ materializeLessons: vi.fn() }));
vi.mock("@/lib/server/unmarked-lessons", () => ({ loadUnmarkedLessons: vi.fn() }));

const lesson = (lessonDate: string) => ({
  lessonId: lessonDate,
  studentId: "s1",
  studentName: "Ada",
  lessonDate,
});

function send(alreadySent: { id: string }[] = []) {
  const builder: Record<string, unknown> = {
    limit: () => Promise.resolve({ data: alreadySent, error: null }),
  };
  for (const method of ["select", "eq", "gte"]) builder[method] = () => builder;
  return sendAttendanceNudge({ from: () => builder } as unknown as SupabaseClient, {
    teacherId: "t",
    policy: DEFAULT_POLICY,
    period: { start: "2026-08-01", end: "2026-08-31" },
    origin: "https://cognote.test",
    now: new Date("2026-08-31T15:00:00Z"),
  });
}

describe("sendAttendanceNudge", () => {
  beforeEach(() => vi.clearAllMocks());

  it("counts the lessons and links to the week of the oldest", async () => {
    vi.mocked(loadUnmarkedLessons).mockResolvedValue([
      lesson("2026-08-05"),
      lesson("2026-08-12"),
    ]);
    expect(await send()).toBe(true);
    expect(vi.mocked(createTeacherNotification).mock.calls[0][1]).toMatchObject({
      type: "attendance_unmarked",
      title: "2 lessons need attendance",
      href: "/schedule?week=2026-08-02",
    });
  });

  it("stays quiet when everything is marked, or it already told them today", async () => {
    vi.mocked(loadUnmarkedLessons).mockResolvedValue([]);
    expect(await send()).toBe(false);
    vi.mocked(loadUnmarkedLessons).mockResolvedValue([lesson("2026-08-05")]);
    expect(await send([{ id: "n1" }])).toBe(false);
    expect(createTeacherNotification).not.toHaveBeenCalled();
  });
});
