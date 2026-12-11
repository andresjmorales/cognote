import { test, expect, type Page } from "@playwright/test";
import { signInAsTeacher } from "./helpers/auth";
import {
  cleanupScheduleFixtures,
  createFixtureLesson,
  createScheduleFixture,
  type ScheduleFixture,
} from "./helpers/schedule";
import { addDays, toLocalDateString } from "../lib/schedule";

/**
 * Every scheduling write follows one overlap rule: with conflictPolicy
 * "block" the server answers 409 listing the overlaps; the UI then asks
 * "schedule anyway?" and resends with "warn". Existing overlaps are never
 * re-checked unless the overlapping item's own time changes.
 */

// An early-morning time keeps these fixtures clear of seed lessons.
const EARLY = "05:30";
const EARLY_OVERLAP = "05:45";

function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** A date inside the slot-check horizon (next week, studio-local). */
function nextWeek(fixture: ScheduleFixture): string {
  return addDays(toLocalDateString(new Date(), fixture.timezone), 7);
}

async function postSlot(
  page: Page,
  fixture: ScheduleFixture,
  data: Record<string, unknown>
) {
  const response = await page.request.post("/api/schedule/slots", {
    data: { studentId: fixture.studentId, durationMinutes: 30, ...data },
  });
  if (response.ok()) {
    fixture.slotIds.push(((await response.json()) as { id: string }).id);
  }
  return response;
}

test.describe("schedule overlap rule", () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTeacher(page);
  });

  test.afterEach(async ({ page }) => {
    await cleanupScheduleFixtures(page);
  });

  test("a one-off or make-up lesson is checked like a move", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = fixture.weekStart;
    await createFixtureLesson(page, fixture, { date, time: EARLY });

    const blocked = await page.request.post("/api/schedule/lessons", {
      data: {
        studentId: fixture.studentId,
        date,
        time: EARLY_OVERLAP,
        durationMinutes: 30,
        conflictPolicy: "block",
      },
    });
    expect(blocked.status()).toBe(409);
    const body = await blocked.json();
    expect(body.error).toBe("That time is already occupied");
    expect(body.conflicts.lessons).toHaveLength(1);
    expect(body.conflicts.lessons[0].studentName).toBe(fixture.studentName);

    const allowed = await page.request.post("/api/schedule/lessons", {
      data: {
        studentId: fixture.studentId,
        date,
        time: EARLY_OVERLAP,
        durationMinutes: 30,
        conflictPolicy: "warn",
      },
    });
    expect(allowed.status()).toBe(200);
    fixture.lessonIds.push(((await allowed.json()) as { id: string }).id);

    const invalid = await page.request.post("/api/schedule/lessons", {
      data: {
        studentId: fixture.studentId,
        date,
        time: EARLY,
        conflictPolicy: "strict",
      },
    });
    expect(invalid.status()).toBe(400);
  });

  test("a new slot is checked against upcoming lessons", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const date = nextWeek(fixture);
    await createFixtureLesson(page, fixture, { date, time: EARLY_OVERLAP });
    const slot = {
      dayOfWeek: weekdayOf(date),
      startTime: EARLY,
      startDate: date,
      endDate: addDays(date, 14),
    };

    const blocked = await postSlot(page, fixture, {
      ...slot,
      conflictPolicy: "block",
    });
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).conflicts.lessons).toHaveLength(1);

    const allowed = await postSlot(page, fixture, {
      ...slot,
      conflictPolicy: "warn",
    });
    expect(allowed.status()).toBe(200);
  });

  test("editing an already-overlapping slot only asks about new overlaps", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = nextWeek(fixture);
    // A sibling lesson the teacher deliberately overlaps.
    await createFixtureLesson(page, fixture, { date, time: EARLY_OVERLAP });
    const created = await postSlot(page, fixture, {
      dayOfWeek: weekdayOf(date),
      startTime: EARLY,
      startDate: date,
      endDate: addDays(date, 14),
      conflictPolicy: "warn",
    });
    expect(created.status()).toBe(200);
    const slotId = fixture.slotIds[fixture.slotIds.length - 1];
    const put = (data: Record<string, unknown>) =>
      page.request.put(`/api/schedule/slots/${slotId}`, {
        data: { ...data, conflictPolicy: "block" },
      });

    // Rate and home-visit edits never re-check.
    expect((await put({ rateCents: 4500 })).status()).toBe(200);
    expect((await put({ isHomeVisit: true })).status()).toBe(200);
    // Lengthening keeps the same overlap and adds none.
    expect((await put({ durationMinutes: 45 })).status()).toBe(200);

    // Moving onto a different lesson is a new overlap.
    await createFixtureLesson(page, fixture, { date, time: "06:30" });
    const moved = await put({ startTime: "06:30" });
    expect(moved.status()).toBe(409);
    const body = await moved.json();
    expect(body.conflicts.lessons).toHaveLength(1);
  });

  test("the one-off dialog asks before double-booking", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const date = fixture.weekStart;
    await createFixtureLesson(page, fixture, { date, time: EARLY });

    await page.goto(`/schedule?week=${date}`);
    await page.getByRole("button", { name: "Add One-off Lesson" }).click();
    const form = page.locator("form").filter({ hasText: "Schedule" }).last();
    await form.locator("select").first().selectOption(fixture.studentId);
    await form.locator('input[type="date"]').fill(date);
    await form.locator('input[type="time"]').fill(EARLY_OVERLAP);

    const created = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/schedule/lessons" &&
        response.status() === 200
    );
    await form.getByRole("button", { name: "Schedule", exact: true }).click();

    const dialog = page.getByRole("alertdialog", { name: "Overlapping time" });
    await expect(dialog).toContainText(fixture.studentName);
    await dialog.getByRole("button", { name: "Schedule anyway" }).click();

    const response = await created;
    fixture.lessonIds.push(((await response.json()) as { id: string }).id);
    await expect(dialog).toHaveCount(0);
  });
});
