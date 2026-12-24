import { test, expect, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * A teacher who teaches for free starts charging: past lessons stay free
 * unless she says otherwise, one student stays free throughout, and lessons
 * marked late still reach an invoice.
 *
 * Runs in a new account, so nothing here touches the seed studio.
 */
test.describe.configure({ mode: "serial" });

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const EMAIL = `rates-${Date.now()}@example.com`;
const PASSWORD = "password123!";

function daysFromToday(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const START = daysFromToday(-12);
const TODAY = daysFromToday(0);

type Draft = {
  familyName: string;
  subtotalCents: number;
  existingInvoice: string | null;
  items: { description: string; amountCents: number }[];
};

test.describe("starting to charge", () => {
  test.skip(!ANON_KEY, "NEXT_PUBLIC_SUPABASE_ANON_KEY not set");

  let db: SupabaseClient;
  let paying: string;
  let free: string;

  async function signIn(page: Page) {
    await page.goto("/login");
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("**/dashboard");
  }

  async function post(page: Page, url: string, data: unknown) {
    const response = await page.request.post(url, { data });
    expect(response.ok(), `${url}: ${await response.text()}`).toBe(true);
    return response.json();
  }

  async function addLesson(page: Page, studentId: string, date: string, marked: boolean) {
    const lesson = await post(page, "/api/schedule/lessons", {
      studentId,
      date,
      time: "00:05",
      durationMinutes: 30,
    });
    if (marked) await mark(page, lesson.id);
    return lesson.id as string;
  }

  function mark(page: Page, id: string) {
    return post(page, "/api/schedule/attendance/bulk", {
      ids: [id],
      status: "attended",
    });
  }

  async function preview(page: Page): Promise<{ drafts: Draft[] }> {
    return post(page, "/api/billing/generate", {
      periodStart: START,
      periodEnd: TODAY,
    });
  }

  /** Amounts by family, oldest lesson first. */
  async function amounts(page: Page) {
    const { drafts } = await preview(page);
    return Object.fromEntries(
      drafts.map((d) => [d.familyName, d.items.map((i) => i.amountCents)])
    );
  }

  test.beforeAll(async () => {
    db = createClient(SUPABASE_URL, ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await db.auth.signUp({ email: EMAIL, password: PASSWORD });
    expect(error).toBeNull();
  });

  test("a studio that has always been free", async ({ page }) => {
    await signIn(page);
    await page.request.post("/api/onboarding/tour", { data: { completed: true } });
    const settings = await page.request.put("/api/settings/policy", {
      data: { defaultRateCents: 0, timezone: "UTC" },
    });
    expect(settings.ok()).toBe(true);

    paying = (
      await post(page, "/api/students", {
        name: "Paying Kid",
        contactName: "Pat Paying",
        contactEmail: "paying@example.com",
      })
    ).id;
    free = (
      await post(page, "/api/students", {
        name: "Free Kid",
        contactName: "Fran Free",
        contactEmail: "free@example.com",
      })
    ).id;
    await page.request.put(`/api/students/${free}`, { data: { defaultRateCents: 0 } });

    await addLesson(page, paying, daysFromToday(-10), true);
    await addLesson(page, paying, daysFromToday(-3), true);
    await addLesson(page, paying, daysFromToday(-5), false);
    await addLesson(page, paying, TODAY, true);
    await addLesson(page, free, daysFromToday(-4), true);

    // Setting rates up before the first lesson isn't a change worth logging.
    const { data } = await db.from("rate_changes").select("id");
    expect(data).toEqual([]);
    expect(Object.values(await amounts(page)).flat()).toEqual([0, 0, 0, 0]);
  });

  test("the dashboard and invoice preview point out the unmarked lesson", async ({
    page,
  }) => {
    await signIn(page);
    await expect(page.getByText("Mark attendance for 1 past lesson")).toBeVisible();

    await page.goto("/billing");
    await page.getByRole("button", { name: /Generate/ }).first().click();
    await page.getByLabel("From").fill(START);
    await page.getByLabel("To", { exact: true }).fill(TODAY);
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(
      page.getByText("Not included: 1 past lesson has no attendance")
    ).toBeVisible();
  });

  test("charging from today leaves past lessons and the free kid alone", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto("/studio");
    await page.getByLabel(/^Default rate \/ hour/).fill("60");
    await page.getByRole("button", { name: "Save Rates" }).click();

    const dialog = page.getByRole("dialog", { name: "When does the new rate start?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("radio", { name: /^Today/ })).toBeChecked();
    // Looking at the other option saves nothing by itself.
    await dialog.getByRole("radio", { name: /^An earlier date/ }).check();
    await expect(dialog.getByText("2 lessons ready to invoice: $0.00 → $60.00")).toBeVisible();
    await expect(dialog.getByText(/1 lesson with no attendance/)).toBeVisible();
    await dialog.getByRole("radio", { name: /^Today/ }).check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();

    const byFamily = await amounts(page);
    expect(Object.values(byFamily).sort((a, b) => b.length - a.length)).toEqual([
      [0, 0, 3000],
      [0],
    ]);

    await page.goto(`/students/${paying}`);
    await expect(page.getByText("Default ($60.00/hr)")).toBeVisible();
    await page.getByText("Rate history (1)").click();
    await expect(page.getByText("Studio default rate: $0.00/hr → $60.00/hr")).toBeVisible();
    // Their own $0 kept the change away from this one.
    await page.goto(`/students/${free}`);
    await expect(page.getByText("$0.00/hr")).toBeVisible();
    await expect(page.getByText(/Studio default rate/)).toHaveCount(0);
  });

  test("a backdated rate reaches only lessons from its start date", async ({ page }) => {
    await signIn(page);
    await page.goto(`/students/${paying}`);
    await page.getByRole("button", { name: "Default ($60.00/hr)" }).click();
    await page.getByPlaceholder("Use default").fill("50");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: /^An earlier date/ }).check();
    await dialog.getByLabel("New rate starts on").fill(daysFromToday(-4));
    await expect(dialog.getByText("1 lesson ready to invoice: $0.00 → $25.00")).toBeVisible();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "$50.00/hr" })).toBeVisible();
    await expect(page.getByText("Rate history (2)")).toBeVisible();

    expect(Object.values(await amounts(page))).toContainEqual([0, 2500, 2500]);

    const future = await page.request.put(`/api/students/${paying}`, {
      data: { defaultRateCents: 9900, ratesEffectiveFrom: daysFromToday(5) },
    });
    expect(future.ok()).toBe(false);
  });

  test("the studio default can be backdated too", async ({ page }) => {
    await signIn(page);
    // Give the student the default again, so the studio rate reaches them.
    await page.request.put(`/api/students/${paying}`, {
      data: { defaultRateCents: null, ratesEffectiveFrom: START },
    });
    expect(Object.values(await amounts(page))).toContainEqual([0, 0, 3000]);

    await page.goto("/studio");
    await page.getByLabel(/^Default rate \/ hour/).fill("80");
    await page.getByRole("button", { name: "Save Rates" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: /^An earlier date/ }).check();
    await dialog.getByLabel("New rate starts on").fill(daysFromToday(-4));
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    expect(Object.values(await amounts(page))).toContainEqual([0, 4000, 4000]);

    // Back to the student's own $50 from the same day, for the next test.
    await page.request.put(`/api/students/${paying}`, {
      data: { defaultRateCents: 5000, ratesEffectiveFrom: daysFromToday(-4) },
    });
    expect(Object.values(await amounts(page))).toContainEqual([0, 2500, 2500]);
    // The start date is never left behind for a later save to pick up.
    const { data } = await db.from("studio_policies").select("rates_effective_from");
    expect(data).toEqual([{ rates_effective_from: null }]);
  });

  test("lessons marked late join the draft, or a second invoice once it's sent", async ({
    page,
  }) => {
    await signIn(page);
    const generate = () =>
      post(page, "/api/billing/generate", {
        periodStart: START,
        periodEnd: TODAY,
        commit: true,
      });
    expect((await generate()).created).toHaveLength(2);

    const { data: unmarked } = await db
      .from("lessons")
      .select("id, attendance!lesson_id ( id )")
      .eq("student_id", paying);
    const late = unmarked!.find((l) => !l.attendance || [l.attendance].flat().length === 0)!;
    await mark(page, late.id);

    await page.goto("/billing");
    await page.getByRole("button", { name: /Generate/ }).first().click();
    await page.getByLabel("From").fill(START);
    await page.getByLabel("To", { exact: true }).fill(TODAY);
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByText(/added to this family's draft/)).toBeVisible();
    await page.getByRole("button", { name: "Add to drafts" }).click();
    // The dialog closes once it is saved.
    await expect(page.getByRole("heading", { name: "Generate invoices" })).toHaveCount(0);

    const payingInvoices = async () => {
      const { data } = await db
        .from("invoices")
        .select("id, status, subtotal_cents, period_start, invoice_items ( amount_cents, lessons ( student_id ) )")
        .order("created_at");
      return data!.filter((inv) =>
        inv.invoice_items.some(
          (i) => [i.lessons].flat()[0]?.student_id === paying
        )
      );
    };
    let invoices = await payingInvoices();
    expect(invoices).toHaveLength(1);
    expect(invoices[0].invoice_items).toHaveLength(4);
    expect(invoices[0].subtotal_cents).toBe(
      invoices[0].invoice_items.reduce((sum, i) => sum + i.amount_cents, 0)
    );

    // Sent invoices are frozen.
    const { error } = await db
      .from("invoices")
      .update({ status: "sent" })
      .eq("id", invoices[0].id);
    expect(error).toBeNull();
    await addLesson(page, paying, daysFromToday(-2), true);
    expect((await preview(page)).drafts[0].existingInvoice).toBe("sent");
    expect((await generate()).created).toHaveLength(1);
    invoices = await payingInvoices();
    expect(invoices.map((i) => [i.status, i.period_start, i.subtotal_cents])).toEqual([
      // The late lesson is from before the $50 rate started, so it was free.
      ["sent", START, 5000],
      ["draft", daysFromToday(-2), 2500],
    ]);
  });

  test("a deleted weekly slot leaves its rate with past lessons", async ({ page }) => {
    await signIn(page);
    const { data: user } = await db.auth.signInWithPassword({
      email: EMAIL,
      password: PASSWORD,
    });
    const slot = await post(page, "/api/schedule/slots", {
      studentId: free,
      dayOfWeek: new Date(`${daysFromToday(-1)}T00:00:00Z`).getUTCDay(),
      startTime: "03:00",
      durationMinutes: 60,
      startDate: daysFromToday(-1),
      rateCents: 7000,
    });
    const { data: lesson } = await db
      .from("lessons")
      .insert({
        teacher_id: user.user!.id,
        student_id: free,
        slot_id: slot.id,
        lesson_date: daysFromToday(-1),
        starts_at: `${daysFromToday(-1)}T03:00:00Z`,
        duration_minutes: 60,
      })
      .select("id")
      .single();
    await mark(page, lesson!.id);

    // A new slot rate starts today; yesterday's lesson keeps the old one.
    await page.request.put(`/api/schedule/slots/${slot.id}`, {
      data: { rateCents: 9000 },
    });
    expect(Object.values(await amounts(page))).toEqual([[7000]]);
    await page.request.delete(`/api/schedule/slots/${slot.id}`);
    expect(Object.values(await amounts(page))).toEqual([[7000]]);
  });
});
