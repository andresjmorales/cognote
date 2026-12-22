import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "@/lib/schedule";
import { groupReminders, reminderMessage } from "./lesson-reminders";

type Lesson = Parameters<typeof groupReminders>[0][number];

const family = {
  id: "f1",
  name: "Jordan",
  email: "jordan@example.com",
  secondary_name: null,
  secondary_email: null,
  email_recipients: "primary",
  portal_token: "tok",
  archived_at: null,
} as NonNullable<NonNullable<Lesson["students"]>["guardians"]>;

function lesson(overrides: Partial<Lesson> = {}): Lesson {
  return {
    id: "l1",
    starts_at: "2026-03-03T22:00:00Z",
    duration_minutes: 30,
    reminder_sent_for: null,
    attendance: null,
    students: { name: "Emma", guardians: family },
    ...overrides,
  };
}

describe("groupReminders", () => {
  it("puts siblings in one email, earliest first", () => {
    const groups = groupReminders([
      lesson({ id: "late", starts_at: "2026-03-03T23:00:00Z" }),
      lesson({ id: "early", students: { name: "Liam", guardians: family } }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].lessons.map((l) => l.id)).toEqual(["early", "late"]);
  });

  it("skips cancelled lessons, archived families and families without email", () => {
    expect(
      groupReminders([
        lesson({ attendance: { id: "a" } }),
        lesson({ students: { name: "A", guardians: { ...family, archived_at: "2026-01-01" } } }),
        lesson({ students: { name: "B", guardians: { ...family, email: null } } }),
        lesson({ students: { name: "C", guardians: null } }),
      ])
    ).toEqual([]);
  });

  it("reminds once per start time, and again if the lesson moved", () => {
    // Postgres writes the same instant with an offset.
    expect(
      groupReminders([lesson({ reminder_sent_for: "2026-03-03T22:00:00+00:00" })])
    ).toEqual([]);
    expect(
      groupReminders([lesson({ reminder_sent_for: "2026-03-02T22:00:00+00:00" })])
    ).toHaveLength(1);
  });
});

describe("reminderMessage", () => {
  const policy = {
    ...DEFAULT_POLICY,
    timezone: "America/Chicago",
    cancellation_window_hours: 24,
  };

  it("gives the studio's local time and cancellation notice", () => {
    const [group] = groupReminders([lesson()]);
    const { subject, text } = reminderMessage(
      group,
      policy,
      new Date("2026-03-02T14:30:00Z")
    );
    expect(subject).toBe("Lesson tomorrow: Emma at 4:00 PM");
    expect(text).toContain("Emma: 4:00 PM (30 min)");
    expect(text).toContain("at least 24 hours ahead");
  });

  it("doesn't ask for notice that can no longer be given", () => {
    const [group] = groupReminders([lesson()]);
    const { text } = reminderMessage(group, policy, new Date("2026-03-02T23:00:00Z"));
    expect(text).not.toContain("24 hours");
    expect(text).toContain("as soon as you can");
  });
});
