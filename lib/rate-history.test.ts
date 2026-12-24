import { describe, expect, it } from "vitest";
import {
  createRateBook,
  studentRateHistory,
  summarizeRateImpact,
  valueOn,
  withProposedRates,
  type LiveLessonRates,
  type RateChange,
  type RateField,
  type RateImpactLesson,
} from "@/lib/rate-history";

let seq = 0;
function change(
  field: RateField,
  oldValue: unknown,
  newValue: unknown,
  effectiveFrom: string,
  owner: { student?: string; slot?: string } = {}
): RateChange {
  seq += 1;
  return {
    id: `c${seq}`,
    field,
    student_id: owner.student ?? null,
    slot_id: owner.slot ?? null,
    old_value: oldValue,
    new_value: newValue,
    effective_from: effectiveFrom,
    changed_at: `2026-06-01T00:00:${String(seq).padStart(2, "0")}+00:00`,
  };
}

const LIVE: LiveLessonRates = {
  studio: {
    default_rate_cents: 6000,
    duration_rate_cents: {},
    travel_fee_cents: null,
    rate_basis: "per_hour",
  },
  studentId: "gloria-1",
  studentRateCents: null,
  studentTravelFeeCents: null,
  slotId: null,
  slotRateCents: null,
};

describe("valueOn", () => {
  it("uses the live value when nothing ever changed", () => {
    expect(valueOn([], 6000, "2020-01-01")).toBe(6000);
  });

  it("keeps the old value before the start date and the new one from it", () => {
    const log = [change("studio_rate", 0, 6000, "2026-03-15")];
    expect(valueOn(log, 6000, "2026-03-14")).toBe(0);
    expect(valueOn(log, 6000, "2026-03-15")).toBe(6000);
  });

  it("steps through several changes", () => {
    const log = [
      change("studio_rate", 0, 5000, "2026-03-01"),
      change("studio_rate", 5000, 6000, "2026-05-01"),
    ];
    expect(["2026-02-28", "2026-04-01", "2026-05-01"].map((d) => valueOn(log, 6000, d)))
      .toEqual([0, 5000, 6000]);
  });

  it("lets a later backdated change replace everything from its start", () => {
    const log = [
      change("studio_rate", 0, 5000, "2026-03-15"),
      change("studio_rate", 5000, 6000, "2026-03-01"),
    ];
    expect(valueOn(log, 6000, "2026-02-28")).toBe(0);
    expect(valueOn(log, 6000, "2026-03-10")).toBe(6000);
    expect(valueOn(log, 6000, "2026-03-20")).toBe(6000);
  });

  it("takes the last of two changes made for the same day", () => {
    const log = [
      change("studio_rate", 5000, 60000, "2026-03-15"),
      change("studio_rate", 60000, 6000, "2026-03-15"),
    ];
    expect(valueOn(log, 6000, "2026-03-15")).toBe(6000);
    expect(valueOn(log, 6000, "2026-03-14")).toBe(5000);
  });
});

describe("createRateBook", () => {
  it("prices the free studio that starts charging: old lessons stay free", () => {
    const book = createRateBook([change("studio_rate", 0, 6000, "2026-03-15")]);
    expect(book.ratesOn(LIVE, "2026-03-14").studio.default_rate_cents).toBe(0);
    expect(book.ratesOn(LIVE, "2026-03-15").studio.default_rate_cents).toBe(6000);
  });

  it("keeps each student's and slot's changes apart", () => {
    const book = createRateBook([
      change("student_rate", null, 0, "2026-03-15", { student: "someone-else" }),
      change("slot_rate", 4000, 5000, "2026-03-15", { student: "gloria-1", slot: "s1" }),
    ]);
    const live = { ...LIVE, slotId: "s1", slotRateCents: 5000 };
    expect(book.ratesOn(live, "2026-03-01")).toMatchObject({
      studentRateCents: null,
      slotRateCents: 4000,
    });
    // Another slot of the same student has no changes of its own.
    expect(
      book.ratesOn({ ...LIVE, slotId: "s2", slotRateCents: 7000 }, "2026-03-01")
        .slotRateCents
    ).toBe(7000);
  });

  it("uses the rate a lesson kept from its deleted slot", () => {
    const book = createRateBook([]);
    expect(
      book.ratesOn({ ...LIVE, slotRateCents: 4500 }, "2026-03-01").slotRateCents
    ).toBe(4500);
  });

  it("dates length rates and the pricing basis", () => {
    const book = createRateBook([
      change("length_rates", { "30": 3000 }, {}, "2026-03-15"),
      change("rate_basis", "per_lesson", "per_hour", "2026-03-15"),
    ]);
    const before = book.ratesOn(LIVE, "2026-03-14").studio;
    expect(before.duration_rate_cents).toEqual({ 30: 3000 });
    expect(before.rate_basis).toBe("per_lesson");
    const after = book.ratesOn(LIVE, "2026-03-15").studio;
    expect(after.duration_rate_cents).toEqual({});
    expect(after.rate_basis).toBe("per_hour");
  });

  it("orders changes by time, however they arrive and whatever the precision", () => {
    const first = { ...change("studio_rate", 0, 1, "2026-03-15"), changed_at: "2026-06-01T00:00:05+00:00" };
    const second = { ...change("studio_rate", 1, 2, "2026-03-15"), changed_at: "2026-06-01T00:00:05.12+00:00" };
    const third = { ...change("studio_rate", 2, 3, "2026-03-15"), changed_at: "2026-06-01T00:00:05.123456+00:00" };
    const book = createRateBook([third, first, second]);
    expect(book.ratesOn(LIVE, "2026-03-15").studio.default_rate_cents).toBe(3);
    expect(book.ratesOn(LIVE, "2026-03-14").studio.default_rate_cents).toBe(0);
  });
});

describe("withProposedRates", () => {
  it("shows a change before it is saved, including back to the default", () => {
    const log = [change("student_rate", null, 5000, "2026-03-01", { student: "gloria-1" })];
    const book = createRateBook(
      withProposedRates(
        log,
        { studentId: "gloria-1", values: { student_rate: null } },
        "2026-03-10"
      )
    );
    const live = { ...LIVE, studentRateCents: 5000 };
    expect(book.ratesOn(live, "2026-03-09").studentRateCents).toBe(5000);
    expect(book.ratesOn(live, "2026-03-10").studentRateCents).toBeNull();
  });
});

describe("summarizeRateImpact", () => {
  it("totals only what the next invoice run would bill, from the date on", () => {
    const lesson = (
      lessonDate: string,
      state: RateImpactLesson["state"],
      beforeCents: number | null = 0
    ): RateImpactLesson => ({
      lessonId: lessonDate + state,
      studentName: "Ada",
      lessonDate,
      state,
      beforeCents,
      afterCents: 6000,
    });
    const lessons = [
      lesson("2026-03-01", "ready"),
      lesson("2026-03-08", "ready"),
      lesson("2026-03-10", "ready", null),
      lesson("2026-03-11", "draft"),
      lesson("2026-03-12", "waiting"),
    ];
    expect(summarizeRateImpact(lessons, "2026-03-08")).toEqual({
      readyCount: 2,
      draftCount: 1,
      waitingCount: 1,
      beforeCents: 0,
      afterCents: 12000,
    });
  });
});

describe("studentRateHistory", () => {
  const student = {
    id: "gloria-1",
    createdAt: "2026-01-01T00:00:00+00:00",
    rateCents: 0 as number | null,
    travelFeeCents: null,
  };
  const studio = { currency: "USD", rateBasis: "per_hour" as const };

  it("lists the student's own changes and the studio ones that reached them", () => {
    const log = [
      change("studio_rate", 4000, 5000, "2026-02-01"),
      change("student_rate", null, 0, "2026-03-01", { student: "gloria-1" }),
      // They pay their own rate by now, so this one never touched them.
      change("studio_rate", 5000, 6000, "2026-04-01"),
      change("student_rate", null, 9900, "2026-04-01", { student: "someone-else" }),
    ];
    const history = studentRateHistory(log, student, studio);
    expect(history.map((h) => [h.label, h.from, h.to, h.effectiveFrom])).toEqual([
      ["Lesson rate", "Studio default", "$0.00/hr", "2026-03-01"],
      ["Studio default rate", "$40.00/hr", "$50.00/hr", "2026-02-01"],
    ]);
  });

  it("skips studio changes from before the student joined", () => {
    const log = [
      {
        ...change("studio_rate", 4000, 5000, "2025-02-01"),
        changed_at: "2025-02-01T00:00:00+00:00",
      },
    ];
    expect(studentRateHistory(log, { ...student, rateCents: null }, studio)).toEqual([]);
  });

  it("describes length rates and travel fees", () => {
    const log = [
      change("length_rates", {}, { "30": 4000, "60": 7000 }, "2026-02-01"),
      change("studio_travel_fee", null, 1000, "2026-02-01"),
    ];
    const history = studentRateHistory(log, { ...student, rateCents: null }, studio);
    expect(history.map((h) => [h.from, h.to])).toEqual([
      ["None", "$10.00"],
      ["None", "30 min $40.00, 60 min $70.00"],
    ]);
  });
});
