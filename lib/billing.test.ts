import { describe, it, expect } from "vitest";
import {
  resolveLessonRate,
  resolveLessonCharge,
  resolveTravelFeeCents,
  isBillable,
  deriveInvoiceItems,
  lessonAmountCents,
  groupItemsByGuardian,
  sumAmountCents,
  formatMoney,
  dollarsToCents,
  centsToDollarsInput,
  defaultInvoicePeriod,
  maskSecret,
  validateLiveStripeKeys,
  summarizePayments,
  resolveManualPaymentAmount,
  draftTotalBelowPaidError,
  agingBuckets,
  daysOverdue,
  invoiceBalance,
  invoiceDueAt,
  attendanceNudgePeriod,
  shouldDraftInvoicesOn,
  type AgingInvoice,
  type BillableLessonInput,
} from "@/lib/billing";
import { DEFAULT_POLICY, type StudioPolicy } from "@/lib/schedule";

const baseLesson: BillableLessonInput = {
  lessonId: "lesson-1",
  studentId: "s-1",
  studentName: "Gloria",
  guardianId: "g-1",
  lessonDate: "2026-06-15",
  startsAt: "2026-06-15T21:00:00.000Z", // 4 PM CDT
  durationMinutes: 30,
  makeupFor: null,
  attendanceStatus: "attended",
  noticeAt: null,
  rate: {
    slotRateCents: null,
    studentDefaultRateCents: null,
    studioDefaultRateCents: 4000,
  },
};

describe("resolveLessonRate", () => {
  it("prefers slot over student over studio", () => {
    expect(
      resolveLessonRate({
        slotRateCents: 5500,
        studentDefaultRateCents: 4500,
        studioDefaultRateCents: 4000,
      })
    ).toBe(5500);
    expect(
      resolveLessonRate({
        slotRateCents: null,
        studentDefaultRateCents: 4500,
        studioDefaultRateCents: 4000,
      })
    ).toBe(4500);
    expect(
      resolveLessonRate({
        slotRateCents: null,
        studentDefaultRateCents: null,
        studioDefaultRateCents: 4000,
      })
    ).toBe(4000);
  });

  it("returns null when nothing is set", () => {
    expect(
      resolveLessonRate({
        slotRateCents: null,
        studentDefaultRateCents: null,
        studioDefaultRateCents: null,
      })
    ).toBeNull();
  });

  it("treats zero as a valid rate", () => {
    expect(
      resolveLessonRate({
        slotRateCents: 0,
        studentDefaultRateCents: 4000,
        studioDefaultRateCents: 4000,
      })
    ).toBe(0);
  });
});

describe("isBillable", () => {
  it("follows attended / no_show / teacher_cancel flags", () => {
    expect(isBillable({ ...baseLesson, attendanceStatus: "attended" }, DEFAULT_POLICY)).toBe(
      true
    );
    expect(isBillable({ ...baseLesson, attendanceStatus: "no_show" }, DEFAULT_POLICY)).toBe(
      true
    );
    expect(
      isBillable({ ...baseLesson, attendanceStatus: "teacher_cancel" }, DEFAULT_POLICY)
    ).toBe(false);
  });

  it("distinguishes timely vs late student cancellations", () => {
    const timely = {
      ...baseLesson,
      attendanceStatus: "student_cancel" as const,
      noticeAt: "2026-06-13T21:00:00.000Z", // 48h before
    };
    const late = {
      ...baseLesson,
      attendanceStatus: "student_cancel" as const,
      noticeAt: "2026-06-15T19:00:00.000Z", // 2h before
    };
    expect(isBillable(timely, DEFAULT_POLICY)).toBe(false);
    expect(isBillable(late, DEFAULT_POLICY)).toBe(true);
  });

  it("skips make-up lessons when bill_makeup is false", () => {
    expect(
      isBillable(
        { ...baseLesson, makeupFor: "att-1", attendanceStatus: "attended" },
        DEFAULT_POLICY
      )
    ).toBe(false);
    const policy: StudioPolicy = { ...DEFAULT_POLICY, bill_makeup: true };
    expect(
      isBillable(
        { ...baseLesson, makeupFor: "att-1", attendanceStatus: "attended" },
        policy
      )
    ).toBe(true);
  });
});

describe("lessonAmountCents", () => {
  it("charges the full rate per lesson", () => {
    expect(lessonAmountCents(4500, 30, "per_lesson")).toBe(4500);
    expect(lessonAmountCents(4500, 45, "per_lesson")).toBe(4500);
  });

  it("scales hourly rates by duration", () => {
    expect(lessonAmountCents(4500, 60, "per_hour")).toBe(4500);
    expect(lessonAmountCents(4500, 30, "per_hour")).toBe(2250);
    expect(lessonAmountCents(4500, 45, "per_hour")).toBe(3375);
  });
});

describe("resolveLessonCharge", () => {
  it("uses duration flat rates when no slot or student rate is set", () => {
    const charge = resolveLessonCharge(
      {
        slotRateCents: null,
        studentDefaultRateCents: null,
        studioDefaultRateCents: 6000,
        durationRateCents: 4000,
      },
      30,
      "per_hour"
    );
    expect(charge).toMatchObject({
      amountCents: 4000,
      missingRate: false,
      usedDurationFlat: true,
    });
  });

  it("prefers slot rate over student and duration flat", () => {
    const charge = resolveLessonCharge(
      {
        slotRateCents: 8000,
        studentDefaultRateCents: 7000,
        studioDefaultRateCents: 6000,
        durationRateCents: 4000,
      },
      30,
      "per_hour"
    );
    expect(charge.amountCents).toBe(4000); // $80/hr × 30 min
    expect(charge.usedDurationFlat).toBe(false);
  });

  it("prefers student rate over duration flat", () => {
    const charge = resolveLessonCharge(
      {
        slotRateCents: null,
        studentDefaultRateCents: 7000,
        studioDefaultRateCents: 6000,
        durationRateCents: 4000,
      },
      30,
      "per_hour"
    );
    expect(charge.amountCents).toBe(3500); // $70/hr × 30 min
    expect(charge.usedDurationFlat).toBe(false);
  });
});

describe("resolveTravelFeeCents", () => {
  it("prefers student override over studio default", () => {
    expect(
      resolveTravelFeeCents({
        studentTravelFeeCents: 700,
        studioTravelFeeCents: 500,
      })
    ).toBe(700);
    expect(
      resolveTravelFeeCents({
        studentTravelFeeCents: null,
        studioTravelFeeCents: 500,
      })
    ).toBe(500);
    expect(
      resolveTravelFeeCents({
        studentTravelFeeCents: 0,
        studioTravelFeeCents: 500,
      })
    ).toBe(0);
  });
});

describe("deriveInvoiceItems", () => {
  it("creates one line per billable lesson with a rate", () => {
    const policy: StudioPolicy = {
      ...DEFAULT_POLICY,
      rate_basis: "per_lesson",
    };
    const items = deriveInvoiceItems([baseLesson], policy);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      guardianId: "g-1",
      unitCents: 4000,
      amountCents: 4000,
      missingRate: false,
    });
    expect(items[0].description).toContain("Gloria");
    expect(items[0].description).toContain("30 min");
  });

  it("scales amounts when rate_basis is per_hour", () => {
    const policy: StudioPolicy = { ...DEFAULT_POLICY, rate_basis: "per_hour" };
    const items = deriveInvoiceItems(
      [
        baseLesson, // 30 min @ $40/hr
        {
          ...baseLesson,
          lessonId: "l2",
          durationMinutes: 45,
        },
      ],
      policy
    );
    expect(items[0].amountCents).toBe(2000);
    expect(items[1].amountCents).toBe(3000);
    expect(items[0].description).toContain("/hr");
  });

  it("uses duration flat map instead of hourly default", () => {
    const policy: StudioPolicy = {
      ...DEFAULT_POLICY,
      rate_basis: "per_hour",
      default_rate_cents: 6000,
      duration_rate_cents: { 30: 4000, 45: 6000 },
    };
    const items = deriveInvoiceItems(
      [
        baseLesson,
        { ...baseLesson, lessonId: "l2", durationMinutes: 45 },
      ],
      policy
    );
    expect(items[0].amountCents).toBe(4000);
    expect(items[1].amountCents).toBe(6000);
    expect(items[0].description).not.toContain("/hr");
  });

  it("adds a travel fee line for home visits", () => {
    const policy: StudioPolicy = {
      ...DEFAULT_POLICY,
      rate_basis: "per_hour",
      travel_fee_cents: 500,
    };
    const items = deriveInvoiceItems(
      [
        {
          ...baseLesson,
          isHomeVisit: true,
          travel: {
            studentTravelFeeCents: null,
            studioTravelFeeCents: 500,
          },
        },
      ],
      policy
    );
    expect(items).toHaveLength(2);
    expect(items[0].amountCents).toBe(2000);
    expect(items[1]).toMatchObject({
      lessonId: "lesson-1",
      guardianId: "g-1",
      description: expect.stringContaining("Travel fee"),
      amountCents: 500,
      missingRate: false,
    });
    // Same lesson_id on both lines is intentional; invoice insert allows it
    // and double-billing exclusion keys off the lesson once.
    expect(items[0].lessonId).toBe(items[1].lessonId);
    expect(sumAmountCents(items)).toBe(2500);
  });

  it("rolls travel fees into family subtotals with multiple lessons", () => {
    const policy: StudioPolicy = {
      ...DEFAULT_POLICY,
      rate_basis: "per_hour",
      duration_rate_cents: { 30: 4000 },
      travel_fee_cents: 500,
    };
    const items = deriveInvoiceItems(
      [
        {
          ...baseLesson,
          isHomeVisit: true,
          travel: {
            studentTravelFeeCents: 700,
            studioTravelFeeCents: 500,
          },
        },
        {
          ...baseLesson,
          lessonId: "l2",
          studentName: "Nico",
          isHomeVisit: false,
          travel: {
            studentTravelFeeCents: null,
            studioTravelFeeCents: 500,
          },
        },
      ],
      policy
    );
    // Gloria: $40 flat + $7 travel; Nico: $40 flat, no travel
    expect(items).toHaveLength(3);
    const groups = groupItemsByGuardian(items);
    expect(sumAmountCents(groups.get("g-1")!)).toBe(8700);
  });

  it("skips travel fee when not a home visit or fee is zero", () => {
    const items = deriveInvoiceItems(
      [
        {
          ...baseLesson,
          isHomeVisit: false,
          travel: {
            studentTravelFeeCents: null,
            studioTravelFeeCents: 500,
          },
        },
        {
          ...baseLesson,
          lessonId: "l2",
          isHomeVisit: true,
          travel: {
            studentTravelFeeCents: 0,
            studioTravelFeeCents: 500,
          },
        },
      ],
      { ...DEFAULT_POLICY, rate_basis: "per_hour" }
    );
    expect(items).toHaveLength(2);
    expect(items.every((i) => !i.description.includes("Travel fee"))).toBe(true);
  });

  it("tags lesson and travel lines with their kind", () => {
    const items = deriveInvoiceItems(
      [
        {
          ...baseLesson,
          isHomeVisit: true,
          travel: { studentTravelFeeCents: 500, studioTravelFeeCents: null },
        },
      ],
      DEFAULT_POLICY
    );
    expect(items.map((i) => i.kind)).toEqual(["lesson", "travel"]);
  });

  it("skips the lesson line for credited lessons but keeps travel", () => {
    const items = deriveInvoiceItems(
      [
        {
          ...baseLesson,
          isHomeVisit: true,
          travel: { studentTravelFeeCents: 500, studioTravelFeeCents: null },
        },
        { ...baseLesson, lessonId: "lesson-2" },
      ],
      DEFAULT_POLICY,
      { creditedLessonIds: new Set(["lesson-1"]) }
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "travel",
      lessonId: "lesson-1",
      amountCents: 500,
    });
    expect(items[1]).toMatchObject({ kind: "lesson", lessonId: "lesson-2" });
  });

  it("doesn't bill a travel fee twice", () => {
    const items = deriveInvoiceItems(
      [
        {
          ...baseLesson,
          isHomeVisit: true,
          travel: { studentTravelFeeCents: 500, studioTravelFeeCents: null },
        },
      ],
      DEFAULT_POLICY,
      { travelInvoicedLessonIds: new Set(["lesson-1"]) }
    );
    expect(items.map((i) => i.kind)).toEqual(["lesson"]);
  });

  it("flags missing rates but still emits a $0 line", () => {
    const items = deriveInvoiceItems(
      [
        {
          ...baseLesson,
          rate: {
            slotRateCents: null,
            studentDefaultRateCents: null,
            studioDefaultRateCents: null,
          },
        },
      ],
      DEFAULT_POLICY
    );
    expect(items).toHaveLength(1);
    expect(items[0].missingRate).toBe(true);
    expect(items[0].amountCents).toBe(0);
  });

  it("skips non-billable and guardian-less lessons", () => {
    const items = deriveInvoiceItems(
      [
        { ...baseLesson, attendanceStatus: "teacher_cancel" },
        { ...baseLesson, lessonId: "l2", guardianId: null },
      ],
      DEFAULT_POLICY
    );
    expect(items).toHaveLength(0);
  });

  it("groups by guardian and sums totals", () => {
    const policy: StudioPolicy = {
      ...DEFAULT_POLICY,
      rate_basis: "per_lesson",
    };
    const items = deriveInvoiceItems(
      [
        baseLesson,
        {
          ...baseLesson,
          lessonId: "l2",
          studentId: "s-2",
          studentName: "Nico",
          guardianId: "g-1",
        },
        {
          ...baseLesson,
          lessonId: "l3",
          studentId: "s-3",
          studentName: "Stella",
          guardianId: "g-2",
          rate: {
            slotRateCents: 5000,
            studentDefaultRateCents: null,
            studioDefaultRateCents: null,
          },
        },
      ],
      policy
    );
    const groups = groupItemsByGuardian(items);
    expect(groups.size).toBe(2);
    expect(sumAmountCents(groups.get("g-1")!)).toBe(8000);
    expect(sumAmountCents(groups.get("g-2")!)).toBe(5000);
  });
});

describe("money helpers", () => {
  it("formats cents as currency", () => {
    expect(formatMoney(4500, "USD")).toBe("$45.00");
    expect(formatMoney(0, "USD")).toBe("$0.00");
  });

  it("parses dollars to cents", () => {
    expect(dollarsToCents("45")).toBe(4500);
    expect(dollarsToCents("45.50")).toBe(4550);
    expect(dollarsToCents("$40")).toBe(4000);
    expect(dollarsToCents("")).toBeNull();
    expect(dollarsToCents("-5")).toBeNull();
  });

  it("round-trips cents to dollars input", () => {
    expect(centsToDollarsInput(4500)).toBe("45.00");
    expect(centsToDollarsInput(null)).toBe("");
  });
});

describe("defaultInvoicePeriod", () => {
  it("returns the previous calendar month for monthly cadence", () => {
    expect(defaultInvoicePeriod("2026-07-10", "monthly")).toEqual({
      start: "2026-06-01",
      end: "2026-06-30",
    });
    expect(defaultInvoicePeriod("2026-01-05", "monthly")).toEqual({
      start: "2025-12-01",
      end: "2025-12-31",
    });
  });

  it("returns month-to-date for manual cadence", () => {
    expect(defaultInvoicePeriod("2026-07-10", "manual")).toEqual({
      start: "2026-07-01",
      end: "2026-07-10",
    });
  });
});

describe("maskSecret", () => {
  // Build fake keys at runtime so GitHub push protection does not treat
  // literal sk_live_… strings in source as secrets.
  const fakeLiveSecret = ["sk", "live", "abcdefghijklmnopqrstuvwxyz"].join("_");

  it("masks long secrets", () => {
    expect(maskSecret(fakeLiveSecret)).toBe("sk_live…wxyz");
  });

  it("handles empty", () => {
    expect(maskSecret(null)).toBeNull();
    expect(maskSecret("short")).toBe("••••••••");
  });
});

describe("validateLiveStripeKeys", () => {
  const liveSecret = ["sk", "live", "abc"].join("_");
  const livePublishable = ["pk", "live", "xyz"].join("_");
  const testSecret = ["sk", "test", "abc"].join("_");
  const testPublishable = ["pk", "test", "xyz"].join("_");
  const restrictedSecret = ["rk", "live", "abc"].join("_");

  it("accepts live keys and empty values", () => {
    expect(
      validateLiveStripeKeys({
        secretKey: liveSecret,
        publishableKey: livePublishable,
      })
    ).toBeNull();
    expect(validateLiveStripeKeys({})).toBeNull();
    expect(
      validateLiveStripeKeys({ secretKey: null, publishableKey: "" })
    ).toBeNull();
  });

  it("rejects test keys", () => {
    expect(validateLiveStripeKeys({ secretKey: testSecret })).toMatch(
      /Test\/sandbox/
    );
    expect(
      validateLiveStripeKeys({ publishableKey: testPublishable })
    ).toMatch(/Test\/sandbox/);
  });

  it("rejects restricted keys", () => {
    expect(validateLiveStripeKeys({ secretKey: restrictedSecret })).toMatch(
      /Restricted/
    );
  });

  it("rejects keys that are not live-prefixed", () => {
    expect(validateLiveStripeKeys({ secretKey: "not_a_key" })).toMatch(
      /sk_live_/
    );
    expect(validateLiveStripeKeys({ publishableKey: "pk_abc" })).toMatch(
      /pk_live_/
    );
  });
});

describe("summarizePayments", () => {
  it("reports a partial payment with the balance still owed", () => {
    expect(summarizePayments(31500, [{ amountCents: 28000 }])).toEqual({
      paidCents: 28000,
      balanceCents: 3500,
      settled: false,
    });
  });

  it("settles once payments add up to the subtotal", () => {
    expect(
      summarizePayments(31500, [{ amountCents: 28000 }, { amountCents: 3500 }])
    ).toEqual({ paidCents: 31500, balanceCents: 0, settled: true });
  });

  it("never reports a negative balance on overpayment", () => {
    expect(summarizePayments(1000, [{ amountCents: 1500 }]).balanceCents).toBe(0);
  });

  it("treats no payments as fully owed", () => {
    expect(summarizePayments(4500, [])).toEqual({
      paidCents: 0,
      balanceCents: 4500,
      settled: false,
    });
  });
});

describe("resolveManualPaymentAmount", () => {
  it("defaults to the full balance", () => {
    expect(resolveManualPaymentAmount(undefined, 3500)).toEqual({
      ok: true,
      amountCents: 3500,
    });
    expect(resolveManualPaymentAmount(null, 3500)).toEqual({
      ok: true,
      amountCents: 3500,
    });
  });

  it("accepts a partial amount", () => {
    expect(resolveManualPaymentAmount(28000, 31500)).toEqual({
      ok: true,
      amountCents: 28000,
    });
  });

  it("rejects more than the balance", () => {
    expect(resolveManualPaymentAmount(31501, 31500).ok).toBe(false);
  });

  it("rejects zero, negative, and fractional cents", () => {
    expect(resolveManualPaymentAmount(0, 31500).ok).toBe(false);
    expect(resolveManualPaymentAmount(-100, 31500).ok).toBe(false);
    expect(resolveManualPaymentAmount(10.5, 31500).ok).toBe(false);
  });

  it("rejects any payment when nothing is owed", () => {
    expect(resolveManualPaymentAmount(undefined, 0).ok).toBe(false);
  });
});

describe("draftTotalBelowPaidError", () => {
  it("allows a total at or above what is paid", () => {
    expect(draftTotalBelowPaidError(10000, 0)).toBeNull();
    expect(draftTotalBelowPaidError(10000, 4000)).toBeNull();
    expect(draftTotalBelowPaidError(4000, 4000)).toBeNull();
  });

  it("rejects a total below what is paid, naming the paid amount", () => {
    const error = draftTotalBelowPaidError(3999, 4000);
    expect(error).toContain("$40.00");
    expect(draftTotalBelowPaidError(0, 1)).not.toBeNull();
  });
});

describe("invoiceDueAt", () => {
  const sent = "2026-11-01T14:00:00.000Z";

  it("treats terms 0 as due at the sent instant", () => {
    expect(invoiceDueAt(sent, 0).toISOString()).toBe(sent);
  });

  it("adds the payment terms to the sent instant", () => {
    expect(invoiceDueAt(sent, 14).toISOString()).toBe("2026-11-15T14:00:00.000Z");
  });

  it("accepts a Date as well as an ISO string", () => {
    expect(invoiceDueAt(new Date(sent), 14).toISOString()).toBe(
      "2026-11-15T14:00:00.000Z"
    );
  });
});

describe("daysOverdue", () => {
  const sent = "2026-11-01T14:00:00.000Z";

  it("is 0 at the due instant", () => {
    expect(daysOverdue(sent, 14, new Date("2026-11-15T14:00:00Z"))).toBe(0);
  });

  it("counts whole days past due", () => {
    expect(daysOverdue(sent, 14, new Date("2026-11-18T14:00:00Z"))).toBe(3);
  });

  it("is negative before the invoice is due", () => {
    expect(daysOverdue(sent, 14, new Date("2026-11-10T14:00:00Z"))).toBe(-5);
  });

  it("is NaN for an empty or garbage sentAt so callers must guard", () => {
    expect(Number.isNaN(daysOverdue("", 14, new Date("2026-11-18T14:00:00Z")))).toBe(true);
    expect(
      Number.isNaN(daysOverdue("not-a-date", 14, new Date("2026-11-18T14:00:00Z")))
    ).toBe(true);
  });
});

describe("agingBuckets", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const inv = (
    id: string,
    sentDaysAgo: number,
    subtotalCents: number,
    paidCents = 0,
    overrides: Partial<AgingInvoice> = {}
  ): AgingInvoice => ({
    id,
    familyName: `Family ${id}`,
    status: "sent",
    sentAt: new Date(now.getTime() - sentDaysAgo * 86_400_000).toISOString(),
    subtotalCents,
    paidCents,
    ...overrides,
  });

  it("uses the unpaid balance, not the subtotal", () => {
    const buckets = agingBuckets([inv("a", 5, 10_000, 4_000)], 14, now);
    expect(buckets.totalCents).toBe(6_000);
  });

  it("drops a fully paid invoice", () => {
    const buckets = agingBuckets([inv("b", 40, 9_000, 9_000)], 14, now);
    expect(buckets.totalCents).toBe(0);
    expect(buckets.buckets.overdue31plus.invoices).toHaveLength(0);
  });

  it("excludes a void invoice that still has a balance", () => {
    const buckets = agingBuckets([inv("v", 40, 9_000, 0, { status: "void" })], 14, now);
    expect(buckets.totalCents).toBe(0);
    expect(buckets.overdueCents).toBe(0);
    expect(buckets.buckets.overdue31plus.invoices).toHaveLength(0);
  });

  it("excludes an invoice with no sentAt instead of throwing", () => {
    const buckets = agingBuckets([inv("n", 40, 9_000, 0, { sentAt: null })], 14, now);
    expect(buckets.totalCents).toBe(0);
    expect(buckets.buckets.current.invoices).toHaveLength(0);
  });

  it("excludes an invoice with an unparseable sentAt", () => {
    const buckets = agingBuckets([inv("g", 40, 9_000, 0, { sentAt: "not-a-date" })], 14, now);
    expect(buckets.totalCents).toBe(0);
    expect(buckets.buckets.overdue31plus.invoices).toHaveLength(0);
  });

  it("places invoices in the right bucket at the edges", () => {
    // Buckets key off days PAST DUE, so the sent ages are termsDays + lateness:
    // 2 days (current), 14 late, 15 late, 31 late.
    const buckets = agingBuckets(
      [inv("cur", 2, 100), inv("d14", 28, 200), inv("d15", 29, 300), inv("d31", 45, 400)],
      14,
      now
    );
    expect(buckets.buckets.current.cents).toBe(100);
    expect(buckets.buckets.overdue1to14.cents).toBe(200);
    expect(buckets.buckets.overdue15to30.cents).toBe(300);
    expect(buckets.buckets.overdue31plus.cents).toBe(400);
    expect(buckets.totalCents).toBe(1_000);
  });

  it("keeps exactly 30 days past due in overdue15to30", () => {
    const buckets = agingBuckets([inv("d30", 44, 500)], 14, now);
    expect(buckets.buckets.overdue15to30.cents).toBe(500);
    expect(buckets.buckets.overdue31plus.cents).toBe(0);
  });

  it("reports overdueCents without the not-yet-due bucket", () => {
    const buckets = agingBuckets(
      [inv("cur", 2, 100), inv("d14", 28, 200), inv("d31", 45, 400)],
      14,
      now
    );
    expect(buckets.totalCents).toBe(700);
    expect(buckets.overdueCents).toBe(600);
  });
});

describe("attendanceNudgePeriod", () => {
  it("covers the month so far, on its last day only", () => {
    expect(attendanceNudgePeriod("2026-08-31")).toEqual({
      start: "2026-08-01",
      end: "2026-08-31",
    });
    expect(attendanceNudgePeriod("2026-08-30")).toBeNull();
    expect(attendanceNudgePeriod("2026-09-01")).toBeNull();
  });

  it("knows how long February is", () => {
    expect(attendanceNudgePeriod("2027-02-28")?.start).toBe("2027-02-01");
    expect(attendanceNudgePeriod("2028-02-28")).toBeNull();
    expect(attendanceNudgePeriod("2028-02-29")?.end).toBe("2028-02-29");
  });
});

describe("shouldDraftInvoicesOn", () => {
  it("runs on the 1st, 2nd and 3rd only", () => {
    expect(shouldDraftInvoicesOn("2026-12-01")).toBe(true);
    expect(shouldDraftInvoicesOn("2026-12-03")).toBe(true);
    expect(shouldDraftInvoicesOn("2026-12-04")).toBe(false);
    expect(shouldDraftInvoicesOn("2026-12-15")).toBe(false);
  });

  it("reads a non-zero-padded day instead of yielding NaN", () => {
    expect(shouldDraftInvoicesOn("2026-12-1")).toBe(true);
    expect(shouldDraftInvoicesOn("2026-12-3")).toBe(true);
    expect(shouldDraftInvoicesOn("2026-12-4")).toBe(false);
  });

  it("refuses a day it cannot read", () => {
    expect(shouldDraftInvoicesOn("")).toBe(false);
    expect(shouldDraftInvoicesOn("2026-12-xx")).toBe(false);
  });
});

describe("invoiceBalance", () => {
  it("is the unpaid part, never negative", () => {
    expect(invoiceBalance(10_000, 4_000)).toBe(6_000);
    expect(invoiceBalance(10_000, 10_000)).toBe(0);
    expect(invoiceBalance(10_000, 12_000)).toBe(0);
  });
});
