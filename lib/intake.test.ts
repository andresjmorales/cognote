import { describe, expect, it } from "vitest";
import {
  INTAKE_LINK_DAYS,
  intakeExpiryFrom,
  intakeInviteState,
  intakePath,
  intakeShareText,
  intakeActiveStudentCount,
  intakeNotificationBody,
} from "@/lib/intake";
import { intakeSubmitSchema } from "@/lib/server/api-schemas";

const now = new Date("2026-12-10T12:00:00Z");

describe("intakeInviteState", () => {
  it("is open before expiry and not completed", () => {
    expect(
      intakeInviteState({ expires_at: "2026-12-11T00:00:00Z", completed_at: null }, now)
    ).toBe("open");
  });

  it("is expired at or after expiry", () => {
    expect(
      intakeInviteState({ expires_at: now.toISOString(), completed_at: null }, now)
    ).toBe("expired");
  });

  it("completed wins over expired", () => {
    expect(
      intakeInviteState(
        { expires_at: "2026-01-01T00:00:00Z", completed_at: "2025-12-20T00:00:00Z" },
        now
      )
    ).toBe("completed");
  });
});

describe("intake link helpers", () => {
  it("expires INTAKE_LINK_DAYS out", () => {
    const days =
      (new Date(intakeExpiryFrom(now)).getTime() - now.getTime()) / 86_400_000;
    expect(days).toBe(INTAKE_LINK_DAYS);
  });

  it("builds the public path", () => {
    expect(intakePath("abc_123")).toBe("/join/abc_123");
  });

  it("names the studio in the share text when set", () => {
    expect(intakeShareText("Gloria's Piano")).toContain("Gloria's Piano");
    expect(intakeShareText("  ")).not.toContain("undefined");
  });
});

describe("intakeSubmitSchema", () => {
  const base = {
    name: "Jordan Parker",
    email: "jordan@example.com",
    students: [{ name: "Riley", birthdate: "2016-04-02", notes: "Played 1 year" }],
  };

  it("accepts a minimal family", () => {
    expect(intakeSubmitSchema.safeParse(base).success).toBe(true);
  });

  it("requires a valid parent email", () => {
    expect(intakeSubmitSchema.safeParse({ ...base, email: "nope" }).success).toBe(false);
    expect(intakeSubmitSchema.safeParse({ ...base, email: "" }).success).toBe(false);
  });

  it("requires at least one named student", () => {
    expect(intakeSubmitSchema.safeParse({ ...base, students: [] }).success).toBe(false);
    expect(
      intakeSubmitSchema.safeParse({ ...base, students: [{ name: "  " }] }).success
    ).toBe(false);
  });

  it("allows a blank second-guardian email but rejects a malformed one", () => {
    expect(intakeSubmitSchema.safeParse({ ...base, secondaryEmail: "" }).success).toBe(true);
    expect(
      intakeSubmitSchema.safeParse({ ...base, secondaryEmail: "x@" }).success
    ).toBe(false);
  });
});

describe("intakeActiveStudentCount", () => {
  it("adds everyone when the studio has no cap", () => {
    expect(intakeActiveStudentCount(3, null, 40)).toBe(3);
  });
  it("adds everyone when they fit", () => {
    expect(intakeActiveStudentCount(2, 5, 3)).toBe(2);
  });
  it("fills the free slots and archives the rest", () => {
    expect(intakeActiveStudentCount(2, 5, 4)).toBe(1);
  });
  it("archives everyone at or over the cap", () => {
    expect(intakeActiveStudentCount(2, 5, 5)).toBe(0);
    expect(intakeActiveStudentCount(1, 5, 7)).toBe(0);
  });
});

describe("intakeNotificationBody", () => {
  it("lists students when none were archived", () => {
    expect(intakeNotificationBody(["Penny", "Pete"], [], 5)).toBe("Students: Penny, Pete");
  });
  it("explains a partial archive", () => {
    expect(intakeNotificationBody(["Penny"], ["Pete"], 5)).toBe(
      "Students: Penny. Pete was added as archived because you're at your 5-student limit. Archive another student or upgrade to make them active."
    );
  });
  it("explains when every student was archived", () => {
    expect(intakeNotificationBody([], ["Penny", "Pete"], 5)).toMatch(
      /^Penny, Pete were added as archived because you're at your 5-student limit/
    );
  });
});
