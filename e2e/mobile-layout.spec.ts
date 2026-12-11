import { test, expect, type Page } from "@playwright/test";
import { signInAsTeacher } from "./helpers/auth";
import {
  cleanupScheduleFixtures,
  createFixtureLesson,
  createScheduleFixture,
} from "./helpers/schedule";
import { addDays } from "../lib/schedule";

const MOBILE_WIDTHS = [320, 360, 375, 412];

function overflowOf(page: Page) {
  return page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return el.scrollWidth - el.clientWidth;
  });
}

async function selectTodayOnMobileStrip(page: Page, timeZone: string) {
  const weekday = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    timeZone,
  }).format(new Date());
  const isoToday = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).format(new Date());
  const [, month, day] = isoToday.split("-");
  await page
    .getByTestId("mobile-day-strip")
    .getByRole("button", {
      name: new RegExp(`^${weekday} ${Number(month)}/${Number(day)}\\b`),
    })
    .click();
}

/** Confirm the "Overlapping time" prompt if this save triggers it. */
async function acceptOverlapIfAsked(page: Page) {
  const dialog = page.getByRole("alertdialog", { name: "Overlapping time" });
  const asked = await dialog
    .waitFor({ state: "visible", timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (asked) {
    await dialog.getByRole("button", { name: "Schedule anyway" }).click();
    await expect(dialog).toHaveCount(0);
  }
}

async function openCalendar(page: Page) {
  await page.getByRole("button", { name: "Calendar", exact: true }).click();
  await page.waitForFunction(() => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="week-grid-scroll"]'
    );
    return scroller?.dataset.scrollReady === "true";
  });
}

test.describe("mobile layout", () => {
  test("schedule has no horizontal overflow across mobile widths", async ({
    page,
  }) => {
    await signInAsTeacher(page);

    for (const width of MOBILE_WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto("/schedule");
      await expect(
        page.getByRole("heading", { name: "Schedule" })
      ).toBeVisible();

      const overflow = await overflowOf(page);
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(
        1
      );

      // Agenda is the default; the Week grid must fit the same phone widths.
      await openCalendar(page);
      expect(
        await overflowOf(page),
        `week grid horizontal overflow at ${width}px`
      ).toBeLessThanOrEqual(1);
    }
  });

  test("week grid shows one selected day at 412px without page overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await signInAsTeacher(page);
    await page.goto("/schedule");
    await openCalendar(page);

    const calendarView = page.getByTestId("calendar-view");
    await expect(calendarView).toBeVisible();
    await expect(page.getByTestId("mobile-day-strip")).toBeVisible();

    // Mobile keeps Today and the week summary in the toolbar; the separate
    // summary line below the grid is desktop-only.
    await expect(page.getByTestId("week-summary-mobile")).toBeVisible();
    await expect(page.getByTestId("week-summary-mobile")).toContainText(
      /lesson/
    );
    await expect(page.getByTestId("week-summary")).toBeHidden();

    // Below md the grid renders one full-width day, not a 980px scroller.
    await expect(page.locator("[data-grid-day]:visible")).toHaveCount(1);

    const pageMetrics = await page.evaluate(() => {
      const element = document.scrollingElement ?? document.documentElement;
      return {
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        viewportWidth: window.innerWidth,
      };
    });
    expect(
      pageMetrics.scrollWidth,
      `page scroll width ${pageMetrics.scrollWidth} at ${pageMetrics.viewportWidth}px`
    ).toBeLessThanOrEqual(pageMetrics.clientWidth + 1);

    // The grid itself no longer scrolls sideways on a phone.
    const gridMetrics = await calendarView.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(gridMetrics.scrollWidth).toBeLessThanOrEqual(
      gridMetrics.clientWidth + 1
    );

    expect(await overflowOf(page), "overflow after render").toBeLessThanOrEqual(
      1
    );
  });

  test("day strip selects one full-width day at 390px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsTeacher(page);

    try {
      const fixture = await createScheduleFixture(page);
      const lessonDate = addDays(fixture.weekStart, 1);
      const otherDate = addDays(fixture.weekStart, 3);
      const lesson = await createFixtureLesson(page, fixture, {
        date: lessonDate,
        time: "16:00",
      });

      await page.goto(`/schedule?week=${fixture.weekStart}`);
      await openCalendar(page);

      const strip = page.getByTestId("mobile-day-strip");
      await expect(strip).toBeVisible();
      const dayButtons = strip.getByRole("button");
      await expect(dayButtons).toHaveCount(7);

      // Today is outside this fixture week, so the first lesson day wins.
      const selected = strip.locator('button[aria-pressed="true"]');
      await expect(selected).toHaveCount(1);
      const selectedLabel = await selected.getAttribute("aria-label");
      expect(selectedLabel).toMatch(/ lesson/);
      await expect(
        selected.locator('span[aria-hidden="true"] > span')
      ).toHaveCount(1);

      const visibleDays = page.locator("[data-grid-day]:visible");
      await expect(visibleDays).toHaveCount(1);
      await expect(visibleDays).toHaveAttribute("data-grid-day", lessonDate);
      await expect(
        page.locator(`[data-lesson-id="${lesson.id}"]`)
      ).toBeVisible();

      await dayButtons.nth(3).click();
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await expect(visibleDays).toHaveAttribute("data-grid-day", otherDate);

      expect(await overflowOf(page), "overflow at 390px").toBeLessThanOrEqual(
        1
      );
    } finally {
      await cleanupScheduleFixtures(page);
    }
  });

  test("week view parks the page on the first lesson at 390px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsTeacher(page);

    try {
      const fixture = await createScheduleFixture(page);
      const lessonDate = addDays(fixture.weekStart, 1);
      const lesson = await createFixtureLesson(page, fixture, {
        date: lessonDate,
        time: "16:00",
      });

      await page.goto(`/schedule?week=${fixture.weekStart}`);
      await openCalendar(page);

      const card = page.locator(`[data-lesson-id="${lesson.id}"]`);
      await expect(card).toBeVisible();

      // The grid starts at 08:00; without an anchor the 16:00 lesson sat far
      // down the page. The page must park on real content instead.
      await expect
        .poll(async () => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(0);
      const box = await card.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeLessThan(844);

      // The day strip stays reachable while parked on lesson content, and
      // the lesson must sit fully below the sticky strip, not behind it.
      const stripBox = await page
        .getByTestId("mobile-day-strip")
        .boundingBox();
      expect(stripBox).not.toBeNull();
      expect(stripBox!.y).toBeGreaterThanOrEqual(-1);
      expect(stripBox!.y).toBeLessThan(844);
      expect(box!.y).toBeGreaterThanOrEqual(
        stripBox!.y + stripBox!.height - 2
      );
    } finally {
      await cleanupScheduleFixtures(page);
    }
  });

  test("one-off lesson date input is labelled on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await signInAsTeacher(page);
    await page.goto("/schedule");

    await page.getByRole("button", { name: "Add One-off Lesson" }).click();
    await expect(page.getByLabel("Date")).toBeVisible();
  });

  test("long student names wrap without overflow", async ({ page }) => {
    const longName = `AlexandertheGreatLongnameExtraordinaire${Date.now()}`;
    let studentId: string | null = null;
    await page.setViewportSize({ width: 360, height: 812 });
    await signInAsTeacher(page);

    try {
      await page.goto("/students");
      await page.getByPlaceholder("Student name").fill(longName);
      await page.getByRole("button", { name: "Add Student" }).click();
      const studentLink = page.getByRole("link", {
        name: new RegExp(`^${longName}\\b`),
      });
      await expect(studentLink).toBeVisible();
      studentId = (await studentLink.getAttribute("href"))
        ?.split("/")
        .filter(Boolean)
        .pop() ?? null;

      // Match the studio's weekday, not the browser's: the slot's start_date
      // is the studio-timezone today, so a wrong weekday can schedule the
      // lesson next week and the card never appears.
      const policy = await (
        await page.request.get("/api/settings/policy")
      ).json();
      const todayLabel = new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        timeZone: policy.timezone ?? "America/Chicago",
      }).format(new Date());

      await page.goto("/schedule");
      await page.getByRole("button", { name: "Add Slot" }).click();
      const form = page
        .locator("form")
        .filter({ has: page.getByRole("button", { name: "Add Slot" }) });
      await form.locator("select").nth(0).selectOption({ label: longName });
      await form.locator("select").nth(1).selectOption({ label: todayLabel });
      await page.getByRole("button", { name: "Add Slot" }).last().click();
      // The default 4:00 PM can overlap a seed lesson; double-booking is fine here.
      await acceptOverlapIfAsked(page);

      await openCalendar(page);
      // The mobile week opens on content, not necessarily today. Select the
      // day whose slot was just created before looking for its card.
      await page.getByTestId("mobile-day-strip").waitFor();
      await selectTodayOnMobileStrip(page, policy.timezone ?? "America/Chicago");

      // Wait for the refreshed schedule (slot row + lesson card) before
      // measuring, otherwise the row under test has not rendered yet.
      const lessonButton = page
        .getByRole("button", { name: new RegExp(longName) })
        .first();
      await expect(lessonButton).toBeVisible();

      const overflow = await overflowOf(page);
      expect(overflow, "slot row overflow").toBeLessThanOrEqual(1);

      // The lesson modal must keep the long name inside the viewport.
      await lessonButton.click();
      const heading = page.getByRole("heading", { level: 3, name: longName });
      await expect(heading).toBeVisible();
      const box = await heading.boundingBox();
      if (!box) throw new Error("lesson heading has no layout box");
      expect(box.x).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width).toBeLessThanOrEqual(360 + 1);
    } finally {
      if (studentId) {
        await page.request
          .delete(`/api/students/${studentId}`)
          .catch(() => undefined);
      }
    }
  });

  test("notifications panel stays inside the viewport on mobile", async ({
    page,
  }) => {
    await signInAsTeacher(page);

    for (const width of MOBILE_WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto("/schedule");
      await page.getByRole("button", { name: /^Notifications/ }).click();

      const panel = page.getByRole("dialog", { name: "Notifications" });
      await expect(panel).toBeVisible();

      const box = await panel.boundingBox();
      if (!box) throw new Error("notification panel has no layout box");
      expect(box.x, `panel left edge at ${width}px`).toBeGreaterThanOrEqual(-1);
      expect(
        box.x + box.width,
        `panel right edge at ${width}px`
      ).toBeLessThanOrEqual(width + 1);
      expect(
        await overflowOf(page),
        `overflow at ${width}px`
      ).toBeLessThanOrEqual(1);
    }
  });

  test("account menu has no blank band above Sign out", async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await signInAsTeacher(page);
    await page.goto("/dashboard");

    await page.getByRole("button", { name: "Account menu" }).click();
    const help = page.getByRole("menuitem", { name: "Help" });
    const signOut = page.getByRole("menuitem", { name: "Sign out" });
    await expect(help).toBeVisible();
    await expect(signOut).toBeVisible();

    const above = await help.boundingBox();
    const below = await signOut.boundingBox();
    if (!above || !below) throw new Error("account menu has no layout box");

    // The iOS install hint is hidden on every other browser, but its wrapper kept
    // its border and padding anyway, so an empty band sat between Help and Sign
    // out with a divider on each side of it. One divider plus its margin is a few
    // pixels; the blank band measured roughly thirty.
    expect(below.y - (above.y + above.height)).toBeLessThanOrEqual(12);
  });

  test("create new lesson page has no horizontal overflow on mobile", async ({
    page,
  }) => {
    await signInAsTeacher(page);

    for (const width of MOBILE_WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto("/lessons/new");
      await expect(
        page.getByRole("heading", { name: "Create New Lesson" })
      ).toBeVisible();

      const overflow = await overflowOf(page);
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(
        1
      );
    }
  });

  test("attendance buttons share one size in the lesson modal", async ({
    page,
  }) => {
    const name = `AttendanceSize${Date.now()}`;
    let studentId: string | null = null;
    await page.setViewportSize({ width: 360, height: 812 });
    await signInAsTeacher(page);

    try {
      await page.goto("/students");
      await page.getByPlaceholder("Student name").fill(name);
      await page.getByRole("button", { name: "Add Student" }).click();
      const studentLink = page.getByRole("link", {
        name: new RegExp(`^${name}\\b`),
      });
      await expect(studentLink).toBeVisible();
      studentId =
        (await studentLink.getAttribute("href"))
          ?.split("/")
          .filter(Boolean)
          .pop() ?? null;

      // Match the studio's weekday, not the browser's: the slot's start_date
      // is the studio-timezone today, so a wrong weekday can schedule the
      // lesson next week and the card never appears.
      const policy = await (
        await page.request.get("/api/settings/policy")
      ).json();
      const todayLabel = new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        timeZone: policy.timezone ?? "America/Chicago",
      }).format(new Date());

      await page.goto("/schedule");
      await page.getByRole("button", { name: "Add Slot" }).click();
      const form = page
        .locator("form")
        .filter({ has: page.getByRole("button", { name: "Add Slot" }) });
      await form.locator("select").nth(0).selectOption({ label: name });
      await form.locator("select").nth(1).selectOption({ label: todayLabel });
      await page.getByRole("button", { name: "Add Slot" }).last().click();
      // The default 4:00 PM can overlap a seed lesson; double-booking is fine here.
      await acceptOverlapIfAsked(page);

      await openCalendar(page);
      // Select the day with the newly created slot before opening its card.
      await page.getByTestId("mobile-day-strip").waitFor();
      await selectTodayOnMobileStrip(page, policy.timezone ?? "America/Chicago");

      const lessonButton = page
        .getByRole("button", { name: new RegExp(name) })
        .first();
      await expect(lessonButton).toBeVisible();
      await lessonButton.click();

      const modal = page
        .locator("div.fixed.inset-0")
        .filter({ has: page.getByText("Attendance", { exact: true }) });

      // "Attended" and "No-show" are single-line; the two "cancelled" labels
      // wrap to two lines. The grid gave the four buttons equal widths, but the
      // shared Button's self-start stopped them stretching to a common height.
      const sizes: { width: number; height: number }[] = [];
      for (const label of [
        "Attended",
        "Teacher cancelled",
        "Student cancelled",
        "No-show",
      ]) {
        const box = await modal
          .getByRole("button", { name: label, exact: true })
          .boundingBox();
        if (!box) throw new Error(`attendance button "${label}" has no box`);
        sizes.push({ width: box.width, height: box.height });
      }

      const heights = sizes.map((s) => s.height);
      const widths = sizes.map((s) => s.width);
      expect(
        Math.max(...heights) - Math.min(...heights),
        `heights ${heights.join(", ")}`
      ).toBeLessThanOrEqual(1);
      expect(
        Math.max(...widths) - Math.min(...widths),
        `widths ${widths.join(", ")}`
      ).toBeLessThanOrEqual(1);
    } finally {
      if (studentId) {
        await page.request
          .delete(`/api/students/${studentId}`)
          .catch(() => undefined);
      }
    }
  });
});
