import { test, expect, type Page } from "@playwright/test";
import { SEED, signInAsTeacher } from "./helpers/auth";

/** Closures, requests to move a lesson, and the practice log, end to end. */
test.describe.configure({ mode: "serial" });

const portal = `/portal/${SEED.portalTokenJordan}`;
const OPTIONS = ["Requests to move a lesson", "Practice log"];

async function setFamilyOptions(page: Page, on: boolean) {
  await page.goto("/studio");
  for (const name of OPTIONS) {
    await page.getByRole("checkbox", { name: new RegExp(`^${name}`) }).setChecked(on);
  }
  await page.getByRole("button", { name: "Save family options" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
}

function addDays(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test.describe("family features", () => {
  test("families see no move or log controls until the teacher turns them on", async ({
    page,
  }) => {
    await page.goto(portal);
    await expect(page.getByRole("heading", { name: "Upcoming Lessons" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask to move" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Practice Log" })).toHaveCount(0);
  });

  test("a closure takes weekly lessons off the portal and reopening brings them back", async ({
    page,
  }) => {
    const title = `Break ${Date.now()}`;
    const lessons = page.getByRole("button", { name: "Cancel lesson" });

    await signInAsTeacher(page);
    await page.goto(portal);
    await expect(lessons.first()).toBeVisible();
    const before = await lessons.count();

    // Covers everything the portal shows. Only the seed's make-up stays: it was
    // booked by hand, so it is the teacher's to move.
    await page.goto("/studio");
    await page.getByLabel("Name (families see this)").fill(title);
    await page.getByLabel("First day").fill(addDays(-1));
    await page.getByLabel("Last day (blank for one day)").fill(addDays(40));
    await page.getByRole("button", { name: "Add closure" }).click();
    await page.getByRole("button", { name: "Close these days" }).click();

    // Everything after the closure is saved runs in try, so a failure still
    // reopens those days instead of leaving later tests on a closed studio.
    try {
      const saved = page.getByRole("status").filter({ hasText: "taken off the schedule" });
      await expect(saved).toContainText("still on those days");
      await page.goto(portal);
      await expect(page.getByText(`Studio closed: ${title}`)).toBeVisible();
      await expect(lessons).toHaveCount(1);
      await expect(page.getByText(/· make-up/)).toBeVisible();
      // Pages that fill in weekly lessons must leave closed days alone.
      await page.goto("/schedule");
      await expect(page.getByText(`Studio closed: ${title}`)).toBeVisible();
      await page.goto(portal);
      await expect(lessons).toHaveCount(1);
    } finally {
      await page.goto("/studio");
      const closure = page.getByRole("listitem").filter({ hasText: title });
      if ((await closure.count()) > 0) {
        await closure.getByRole("button", { name: "Remove" }).click();
        await page.getByRole("button", { name: "Reopen" }).click();
        await expect(page.getByText(title)).toHaveCount(0);
      }
    }

    await page.goto(portal);
    await expect(lessons).toHaveCount(before);
  });

  test("a family asks to move a lesson and the teacher moves it", async ({ page }) => {
    const message = `Thursday after 4, please ${Date.now()}`;
    await signInAsTeacher(page);
    await setFamilyOptions(page, true);

    await page.goto(portal);
    // The last lesson: far enough out that other tests don't touch it.
    await page.getByRole("button", { name: "Ask to move" }).last().click();
    await page.getByLabel("Which times would work instead?").fill(message);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByText(/You asked to move this lesson/)).toBeVisible();

    await page.goto("/schedule");
    await expect(page.getByText(message)).toBeVisible();
    await page.getByRole("button", { name: "Move lesson", exact: true }).click();
    await page.getByLabel("New time").fill("07:15");
    await page.getByRole("button", { name: "Move and email" }).click();
    await expect(page.getByText(/Lesson moved\./)).toBeVisible();
    await expect(page.getByText(message)).toHaveCount(0);

    await page.goto(portal);
    await expect(page.getByText(/7:15 AM/)).toBeVisible();
    await expect(page.getByText(/You asked to move this lesson/)).toHaveCount(0);
  });

  test("a declined request tells the family why", async ({ page }) => {
    const reply = `Fully booked that week ${Date.now()}`;
    await signInAsTeacher(page);
    await page.goto(portal);
    await page.getByRole("button", { name: "Ask to move" }).first().click();
    await page.getByLabel("Which times would work instead?").fill("Any morning");
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByText(/You asked to move this lesson/)).toBeVisible();

    await page.goto("/schedule");
    await page.getByRole("button", { name: "Decline", exact: true }).click();
    await page.getByLabel("Message to the family (optional)").fill(reply);
    await page.getByRole("button", { name: "Decline and email" }).click();
    await expect(page.getByText(/Request declined\./)).toBeVisible();

    await page.goto(portal);
    await expect(page.getByText(reply)).toBeVisible();
  });

  test("logged practice reaches the teacher, then the options go off", async ({ page }) => {
    const note = `Scales ${Date.now()}`;
    await signInAsTeacher(page);
    await page.goto(portal);
    await page.getByRole("button", { name: "30 min" }).first().click();
    await page.getByLabel("What did you work on? (optional)").first().fill(note);
    await page.getByRole("button", { name: "Log practice" }).first().click();
    await expect(page.getByText(note)).toBeVisible();

    await page.goto("/students");
    await page
      .getByRole("link", { name: new RegExp(`^${SEED.students.emma}\\b`) })
      .first()
      .click();
    await expect(page.getByRole("heading", { name: "Practice log" })).toBeVisible();
    await expect(page.getByText(note)).toBeVisible();

    await setFamilyOptions(page, false);
    await page.goto(portal);
    await expect(page.getByRole("button", { name: "Ask to move" })).toHaveCount(0);
  });
});
