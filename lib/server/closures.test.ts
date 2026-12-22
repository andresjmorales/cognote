import { describe, expect, it } from "vitest";
import { isUntouchedLesson } from "./closures";

const generated = {
  id: "l1",
  rescheduled_from_date: null,
  attendance: null,
  lesson_notes: null,
  invoice_items: [],
  credit_redemptions: null,
};

describe("isUntouchedLesson", () => {
  it("lets a closure remove a lesson nobody has acted on", () => {
    expect(isUntouchedLesson(generated)).toBe(true);
    // An opened but never written note is not the teacher's writing.
    expect(
      isUntouchedLesson({ ...generated, lesson_notes: { body: " ", private_body: "" } })
    ).toBe(true);
  });

  it.each([
    ["marked", { attendance: { status: "attended" } }],
    ["moved here", { rescheduled_from_date: "2026-12-01" }],
    ["written about", { lesson_notes: [{ body: "", private_body: "Bring book 2" }] }],
    ["invoiced", { invoice_items: [{ id: "i" }] }],
    ["paid with a credit", { credit_redemptions: { id: "c" } }],
  ])("keeps a lesson that was %s", (_what, change) => {
    expect(isUntouchedLesson({ ...generated, ...change })).toBe(false);
  });
});
