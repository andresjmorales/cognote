import { test, expect, type Locator, type Page } from "@playwright/test";
import { signInAsTeacher } from "./helpers/auth";
import {
  cleanupScheduleFixtures,
  createFixtureEvent,
  createFixtureLesson,
  createFixtureSlot,
  createScheduleFixture,
} from "./helpers/schedule";
import { zonedTimeToUtc } from "../lib/schedule";

/** The shared "Overlapping time — schedule anyway?" prompt. */
function overlapDialog(page: Page) {
  return page.getByRole("alertdialog", { name: "Overlapping time" });
}

function addDaysForTest(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

async function gotoSchedule(page: Page, weekStart: string): Promise<void> {
  await page.goto(`/schedule?week=${weekStart}`);
  // Agenda is the default; grid tests opt into Week before measuring cards.
  await expect(page.getByTestId("agenda-view")).toBeVisible();
  await page.getByRole("button", { name: "Calendar", exact: true }).click();
  // The grid parks its initial scroll after hydration. Measuring card boxes
  // earlier would race a layout shift, so wait for the anchor to settle.
  await page.waitForFunction(() => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="week-grid-scroll"]'
    );
    return scroller?.dataset.scrollReady === "true";
  });
}

async function expectGridCardGeometry(
  page: Page,
  day: Locator,
  card: Locator,
  startWallMinutes: number,
  endWallMinutes: number
): Promise<void> {
  const calendarView = page.getByTestId("calendar-view");
  const rangeStartMinutes = Number(
    await calendarView.getAttribute("data-range-start-minutes")
  );
  const pixelsPerMinute = Number(
    await calendarView.getAttribute("data-pixels-per-minute")
  );
  await expect(card).toBeVisible();
  await expect(day).toBeVisible();
  const cardBox = await card.boundingBox();
  const dayBox = await day.boundingBox();
  if (!cardBox || !dayBox) {
    const diagnostics = await card.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const parent = element.parentElement;
      const parentRect = parent?.getBoundingClientRect();
      return {
        cardRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        cardStyle: element.getAttribute("style"),
        parentRect: parentRect
          ? { x: parentRect.x, y: parentRect.y, width: parentRect.width, height: parentRect.height }
          : null,
        parentStyle: parent?.getAttribute("style"),
      };
    });
    throw new Error(
      `Grid card or day column has no bounding box: ${JSON.stringify({ cardBox, dayBox, diagnostics })}`
    );
  }
  if (!Number.isFinite(rangeStartMinutes) || !Number.isFinite(pixelsPerMinute)) {
    throw new Error("Week grid geometry metadata is missing or invalid");
  }

  expect(cardBox.y - dayBox.y).toBeCloseTo(
    (startWallMinutes - rangeStartMinutes) * pixelsPerMinute,
    1
  );
  expect(cardBox.height).toBeCloseTo(
    (endWallMinutes - startWallMinutes) * pixelsPerMinute,
    1
  );
}

async function expectDragPreviewMatchesLessonGeometry(
  page: Page,
  lessonId: string
): Promise<void> {
  const readGeometry = (
    locator: Locator,
    startAttribute: string,
    foldAttribute: string
  ) =>
    locator.evaluateAll(
      (elements, attributes) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          const day = element.closest("[data-grid-day]");
          if (!day) {
            throw new Error("Grid segment has no closest day column");
          }
          const dayRect = day.getBoundingClientRect();
          return {
            top: rect.top - dayRect.top,
            height: rect.height,
            start: element.getAttribute(attributes.startAttribute),
            fold: element.getAttribute(attributes.foldAttribute),
          };
        }),
      { startAttribute, foldAttribute }
    );

  const [previewGeometry, lessonGeometry] = await Promise.all([
    readGeometry(
      page.locator("[data-drag-preview-segment]"),
      "data-preview-segment-start",
      "data-preview-segment-fold"
    ),
    readGeometry(
      page.locator(`[data-grid-card-id="${lessonId}"]`),
      "data-grid-segment-start",
      "data-grid-fold"
    ),
  ]);
  const sortGeometry = (
    segments: typeof previewGeometry
  ): typeof previewGeometry =>
    segments.sort(
      (a, b) =>
        (a.start ?? "").localeCompare(b.start ?? "") ||
        (a.fold ?? "").localeCompare(b.fold ?? "") ||
        a.top - b.top ||
        a.height - b.height
    );
  const sortedPreview = sortGeometry(previewGeometry);
  const sortedLesson = sortGeometry(lessonGeometry);

  expect(sortedPreview).toHaveLength(sortedLesson.length);
  for (const [index, previewSegment] of sortedPreview.entries()) {
    const lessonSegment = sortedLesson[index];
    expect(previewSegment.start).toBe(lessonSegment.start);
    expect(previewSegment.fold).toBe(lessonSegment.fold);
    expect(previewSegment.top).toBeCloseTo(lessonSegment.top, 1);
    expect(previewSegment.height).toBeCloseTo(lessonSegment.height, 1);
  }
}

/**
 * Drag a lesson card to a day/time position on the week grid.
 *
 * Coordinates come from the calendar-view geometry metadata
 * (`data-range-start-minutes` / `data-pixels-per-minute`) and the target day
 * column box, so the helper stays correct across DST and expanded ranges.
 * The drag is left held open unless `release` is true (the default).
 */
async function dragLessonTo(
  page: Page,
  lessonId: string,
  date: string,
  time: string,
  options: { release?: boolean } = {}
): Promise<void> {
  const calendarView = page.getByTestId("calendar-view");
  const rangeStartMinutes = Number(
    await calendarView.getAttribute("data-range-start-minutes")
  );
  const pixelsPerMinute = Number(
    await calendarView.getAttribute("data-pixels-per-minute")
  );
  if (!Number.isFinite(rangeStartMinutes) || !Number.isFinite(pixelsPerMinute)) {
    throw new Error("Week grid geometry metadata is missing or invalid");
  }

  const card = page.locator(`[data-lesson-id="${lessonId}"]`).first();
  const day = page.locator(`[data-grid-day="${date}"]`);
  await expect(card).toBeVisible();
  await expect(day).toBeVisible();
  const cardBox = await card.boundingBox();
  const dayBox = await day.boundingBox();
  if (!cardBox || !dayBox) {
    throw new Error(`Drag source card or day ${date} has no bounding box`);
  }

  const [hours, minutes] = time.split(":").map(Number);
  const targetWallMinutes = hours * 60 + minutes;
  const startX = cardBox.x + cardBox.width / 2;
  const startY = cardBox.y + cardBox.height / 2;
  const targetX = dayBox.x + dayBox.width / 2;
  const targetY =
    dayBox.y + (targetWallMinutes - rangeStartMinutes) * pixelsPerMinute;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // Cross the 5px drag threshold first, then travel to the target slot.
  await page.mouse.move(startX, startY + 8, { steps: 2 });
  await page.mouse.move(targetX, targetY, { steps: 12 });
  await page.getByTestId("drag-preview").waitFor({ timeout: 15_000 });
  if (options.release ?? true) {
    await page.mouse.up();
  }
}

/**
 * Same geometry and pointer sequence as {@link dragLessonTo}, but does not
 * wait for a drag preview. Marked lessons refuse pointer drags, so no preview
 * is ever rendered; asserting its absence mid-gesture proves the drag is
 * disabled rather than merely slow.
 */
async function dragLessonWithoutPreview(
  page: Page,
  lessonId: string,
  date: string,
  time: string,
  options: { release?: boolean } = {}
): Promise<void> {
  const { startX, startY, targetX, targetY } = await lessonDragGeometry(
    page,
    lessonId,
    date,
    time
  );
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // Cross the 5px drag threshold first, then travel to the target slot.
  await page.mouse.move(startX, startY + 8, { steps: 2 });
  await page.mouse.move(targetX, targetY, { steps: 12 });
  if (options.release ?? true) {
    await page.mouse.up();
  }
}

/**
 * Same geometry as {@link dragLessonTo}: card/day boxes plus the calendar-view
 * `data-range-start-minutes` / `data-pixels-per-minute` metadata.
 */
async function lessonDragGeometry(
  page: Page,
  lessonId: string,
  date: string,
  time: string
): Promise<{
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
}> {
  const calendarView = page.getByTestId("calendar-view");
  const rangeStartMinutes = Number(
    await calendarView.getAttribute("data-range-start-minutes")
  );
  const pixelsPerMinute = Number(
    await calendarView.getAttribute("data-pixels-per-minute")
  );
  if (!Number.isFinite(rangeStartMinutes) || !Number.isFinite(pixelsPerMinute)) {
    throw new Error("Week grid geometry metadata is missing or invalid");
  }

  const card = page.locator(`[data-lesson-id="${lessonId}"]`).first();
  const day = page.locator(`[data-grid-day="${date}"]`);
  await expect(card).toBeVisible();
  await expect(day).toBeVisible();
  const cardBox = await card.boundingBox();
  const dayBox = await day.boundingBox();
  if (!cardBox || !dayBox) {
    throw new Error(`Drag source card or day ${date} has no bounding box`);
  }

  const [hours, minutes] = time.split(":").map(Number);
  const targetWallMinutes = hours * 60 + minutes;
  return {
    startX: cardBox.x + cardBox.width / 2,
    startY: cardBox.y + cardBox.height / 2,
    targetX: dayBox.x + dayBox.width / 2,
    targetY: dayBox.y + (targetWallMinutes - rangeStartMinutes) * pixelsPerMinute,
  };
}

/**
 * Drag a lesson card with a synthetic pen pointer.
 *
 * Playwright cannot emit pen pointers (`page.mouse` always reports
 * pointerType "mouse"), so the pointer events are dispatched directly on the
 * lesson button. React listens at the root, so bubbling events dispatched on
 * the button reach the drag handlers. Synthetic pointers are not active, so
 * `setPointerCapture` throws and is swallowed by the component's try/catch.
 */
async function dragLessonWithPen(
  page: Page,
  lessonId: string,
  date: string,
  time: string,
  options: { release?: boolean } = {}
): Promise<void> {
  const { startX, startY, targetX, targetY } = await lessonDragGeometry(
    page,
    lessonId,
    date,
    time
  );
  const card = page.locator(`[data-lesson-id="${lessonId}"]`).first();

  await card.evaluate(
    (element, coords) => {
      element.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 42,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons: 1,
          clientX: coords.startX,
          clientY: coords.startY,
        })
      );
    },
    { startX, startY }
  );
  // Cross the 5px drag threshold, then travel to the target slot.
  await card.evaluate(
    (element, coords) => {
      element.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 42,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons: 1,
          clientX: coords.targetX,
          clientY: coords.targetY,
        })
      );
    },
    { targetX, targetY }
  );
  await page.getByTestId("drag-preview").waitFor({ timeout: 15_000 });
  if (options.release ?? true) {
    await card.evaluate(
      (element, coords) => {
        element.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            cancelable: true,
            pointerId: 42,
            pointerType: "pen",
            isPrimary: true,
            button: 0,
            buttons: 0,
            clientX: coords.targetX,
            clientY: coords.targetY,
          })
        );
      },
      { targetX, targetY }
    );
  }
}

/**
 * The grid Move control belonging to one lesson card. The button lives in the
 * card's wrapper div, so scope by lesson id: several fixture lessons can share
 * a student name and therefore the same accessible name.
 */
function moveButtonFor(page: Page, lessonId: string): Locator {
  return page
    .locator(`[data-lesson-id="${lessonId}"]`)
    .locator("xpath=..")
    .getByRole("button", { name: /^Move / });
}

test.describe("schedule move API", () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTeacher(page);
  });

  test.afterEach(async ({ page }) => {
    await cleanupScheduleFixtures(page);
  });

  test("agenda is the default view and calendar remains available", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const lesson = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await page.goto(`/schedule?week=${fixture.weekStart}`);

    // First load, before any click: Agenda is shown, Week is not.
    await expect(page.getByTestId("agenda-view")).toBeVisible();
    await expect(page.getByTestId("calendar-view")).toHaveCount(0);
    await expect(
      page.getByRole("group", { name: "Schedule view" }).getByRole("button")
    ).toHaveText(["Agenda", "Calendar"]);
    await expect(
      page.getByRole("button", {
        name: new RegExp(`${fixture.studentName}.*9:00`),
      })
    ).toBeVisible();

    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    await page.waitForFunction(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="week-grid-scroll"]'
      );
      return scroller?.dataset.scrollReady === "true";
    });
    await expect(page.getByTestId("calendar-view")).toBeVisible();
    const lessonCard = page.locator(`[data-lesson-id="${lesson.id}"]`);
    await expect(lessonCard).toBeVisible();
    await expect(lessonCard).toHaveAttribute("data-date", monday);
    await expect(lessonCard).toHaveAttribute("data-time", "09:00");
    // Week is for rescheduling; attendance stays in Agenda so short cards
    // don't carry a second control.
    await expect(
      page.getByRole("button", {
        name: `Mark ${fixture.studentName} attended`,
        exact: true,
      })
    ).toHaveCount(0);
    const moveButton = page.getByRole("button", {
      name: `Move ${fixture.studentName}`,
      exact: true,
    });
    await expect(moveButton).toBeVisible();
    await expect(moveButton).toHaveCSS("opacity", "1");

    // The first hour label must sit fully inside the scroll body, not clipped
    // by the sticky day header.
    await page.getByTestId("week-grid-scroll").evaluate((el) => {
      el.scrollTop = 0;
    });
    const timeColumn = await page
      .getByTestId("grid-time-column")
      .boundingBox();
    const startLabel = await page
      .locator('[data-time-label="480"]')
      .boundingBox();
    expect(timeColumn).not.toBeNull();
    expect(startLabel).not.toBeNull();
    expect(startLabel!.y).toBeGreaterThanOrEqual(timeColumn!.y - 0.5);

    await page.getByRole("button", { name: "Agenda", exact: true }).click();
    await expect(page.getByTestId("agenda-view")).toBeVisible();
  });

  test("agenda quick-mark records attendance without opening the lesson", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    await createFixtureLesson(page, fixture, {
      date: addDaysForTest(fixture.weekStart, 1),
      time: "16:00",
    });

    await page.goto(`/schedule?week=${fixture.weekStart}`);
    const agenda = page.getByTestId("agenda-view");
    await expect(agenda).toBeVisible();

    const quick = agenda.getByRole("button", {
      name: `Mark ${fixture.studentName} attended`,
      exact: true,
    });
    await expect(quick).toBeVisible();
    await quick.click();

    await expect(
      page.getByRole("status").filter({ hasText: "Marked attended" })
    ).toBeVisible();
    await expect(agenda.getByText("Attended", { exact: true })).toBeVisible();
    await expect(quick).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("modal move stays disabled until the target changes", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const lesson = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    const card = page.locator(`[data-lesson-id="${lesson.id}"]`).first();
    await card.click();

    const modal = page.getByRole("dialog", { name: fixture.studentName });
    await expect(modal.getByText("This occurrence only", { exact: true })).toBeVisible();
    const move = modal.getByRole("button", {
      name: "Move lesson",
      exact: true,
    });
    await expect(move).toBeDisabled();

    await modal.getByLabel("Time", { exact: true }).fill("10:00");
    await expect(move).toBeEnabled();
    await modal.getByLabel("Time", { exact: true }).fill("09:00");
    await expect(move).toBeDisabled();

    await modal.getByRole("button", { name: "Close lesson", exact: true }).click();
    await expect(modal).toHaveCount(0);
  });

  test("one-off delete asks for confirmation with the student and date", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const lesson = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "14:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    const card = page.locator(`[data-lesson-id="${lesson.id}"]`).first();
    await card.click();
    const modal = page.getByRole("dialog", { name: fixture.studentName });
    const deleteButton = modal.getByRole("button", {
      name: "Delete this one-off lesson",
      exact: true,
    });

    await deleteButton.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Delete one-off lesson?");
    await expect(dialog).toContainText(fixture.studentName);
    await expect(dialog).toContainText("Monday");

    await dialog.getByRole("button", { name: "Keep lesson", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(modal).toBeVisible();
    await expect(card).toBeVisible();

    await deleteButton.click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(card).toHaveCount(0);
  });

  test("modal move shows Undo and restores the original occurrence", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const lesson = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    const card = page.locator(`[data-lesson-id="${lesson.id}"]`).first();
    await card.click();

    const modal = page.getByRole("dialog", { name: fixture.studentName });
    await modal.getByLabel("Date", { exact: true }).fill(tuesday);
    await modal.getByLabel("Time", { exact: true }).fill("10:30");
    await modal.getByRole("button", { name: "Move lesson", exact: true }).click();

    const toast = page
      .getByRole("status")
      .filter({ hasText: "Lesson moved" });
    await expect(toast).toBeVisible();
    const undo = toast.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeVisible();
    await expect(page.getByText("Reschedule", { exact: true })).toHaveCount(0);
    await expect(card).toHaveAttribute("data-date", tuesday);
    await expect(card).toHaveAttribute("data-time", "10:30");

    await undo.click();
    await expect(card).toHaveAttribute("data-date", monday);
    await expect(card).toHaveAttribute("data-time", "09:00");
  });

  test("initial scroll reveals afternoon content and the toolbar summarises lessons", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    await createFixtureLesson(page, fixture, {
      date: monday,
      time: "16:00",
      durationMinutes: 60,
    });

    await gotoSchedule(page, fixture.weekStart);

    await expect(page.getByTestId("week-summary")).toHaveText(
      /\d+ lessons? · \d{1,2}:\d{2} (?:AM|PM)–\d{1,2}:\d{2} (?:AM|PM)/
    );
    await expect(page.getByTestId("week-summary")).toContainText("lesson");
    await expect
      .poll(() =>
        page
          .getByTestId("week-grid-scroll")
          .evaluate((element) => element.scrollTop)
      )
      .toBeGreaterThan(0);
  });

  test("week grid lays out seven full-width day columns without page overflow", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const calendarView = page.getByTestId("calendar-view");
    await expect(calendarView).toBeVisible();
    const dayColumns = page.locator("[data-grid-day]");
    await expect(dayColumns).toHaveCount(7);

    const grid = await calendarView.evaluate((container) => {
      const innerGrid = container.querySelector<HTMLElement>(
        '[data-testid="week-grid-scroll"]'
      );
      if (!innerGrid) throw new Error("Week grid inner container is missing");
      const innerGridBox = innerGrid.getBoundingClientRect();
      return {
        clientWidth: container.clientWidth,
        innerGridLeft: innerGridBox.left,
        innerGridWidth: innerGridBox.width,
      };
    });
    const dayBoxes = await dayColumns.evaluateAll((columns) =>
      columns.map((column) => {
        const { x, width, right } = column.getBoundingClientRect();
        return { x, width, right };
      })
    );

    expect(grid.innerGridWidth).toBeGreaterThanOrEqual(grid.clientWidth);
    dayBoxes.forEach((dayBox) => {
      expect(dayBox.width).toBeGreaterThan(100);
    });
    for (let index = 1; index < dayBoxes.length; index += 1) {
      expect(dayBoxes[index].x).toBeGreaterThan(dayBoxes[index - 1].x);
    }
    expect(
      dayBoxes[dayBoxes.length - 1].right - grid.innerGridLeft
    ).toBeLessThanOrEqual(grid.innerGridWidth);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      )
    ).toBe(true);
  });

  test("week grid keeps overlapping lesson and event cards reachable", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const lesson = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
      durationMinutes: 30,
    });
    const title = `Overlapping E2E event ${Date.now()}`;
    const { event } = await createFixtureEvent(page, fixture, {
      date: monday,
      time: "09:00",
      durationMinutes: 30,
      title,
    });

    await gotoSchedule(page, fixture.weekStart);

    const day = page.locator(`[data-grid-day="${monday}"]`);
    const lessonCard = day.locator(
      `[data-grid-card-kind="lesson"][data-grid-card-id="${lesson.id}"]`
    );
    const eventCard = day.locator(
      `[data-grid-card-kind="event"][data-grid-card-id="${event.id}"]`
    );
    await expect(lessonCard).toBeVisible();
    await expect(eventCard).toBeVisible();
    await expect(lessonCard).toHaveAttribute("data-grid-lane-count", "2");
    await expect(eventCard).toHaveAttribute("data-grid-lane-count", "2");

    const lessonBox = await lessonCard.boundingBox();
    const eventBox = await eventCard.boundingBox();
    if (!lessonBox || !eventBox) {
      throw new Error("Overlapping grid cards have no bounding boxes");
    }
    expect(lessonBox.width).toBeGreaterThan(0);
    expect(eventBox.width).toBeGreaterThan(0);
    expect(Math.abs(lessonBox.x - eventBox.x)).toBeGreaterThan(1);

    for (const [kind, box] of [
      ["lesson", lessonBox],
      ["event", eventBox],
    ] as const) {
      const hit = await page.evaluate(
        ({ x, y }) => {
          const element = document.elementFromPoint(x, y);
          return {
            kind:
              element
                ?.closest("[data-grid-card-kind]")
                ?.getAttribute("data-grid-card-kind") ?? null,
            tag: element?.tagName ?? null,
            className:
              element instanceof HTMLElement ? element.className : null,
            x,
            y,
            viewport: { width: window.innerWidth, height: window.innerHeight },
          };
        },
        // Quick-attend and Move controls own the right edge (44px hit pads);
        // probe the card body on its left side so a control is not the hit.
        { x: box.x + 12, y: box.y + box.height / 2 }
      );
      expect(hit.kind, JSON.stringify(hit)).toBe(kind);
    }

    await lessonCard.click({
      position: { x: 12, y: Math.max(1, lessonBox.height / 2) },
    });
    await expect(
      page.getByRole("heading", { name: fixture.studentName, exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Close lesson", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: fixture.studentName, exact: true })
    ).toHaveCount(0);
    await expect(eventCard).toHaveAttribute("href", `/events/${event.id}`);
  });

  test("week grid keeps 40 overlapping percentage lanes positive, contiguous, and hit-testable", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        createFixtureEvent(page, fixture, {
          date: monday,
          time: "09:00",
          durationMinutes: 30,
          title: `Dense overlap E2E ${index} ${Date.now()}`,
        })
      )
    );

    await gotoSchedule(page, fixture.weekStart);

    const day = page.locator(`[data-grid-day="${monday}"]`);
    const cards = day.locator('[data-grid-card-kind="event"]');
    await expect(day).toBeVisible();
    await expect(cards).toHaveCount(40);
    const dayBox = await day.boundingBox();
    if (!dayBox) throw new Error("Dense overlap day column has no bounding box");

    const cardMetrics = await cards.evaluateAll((elements) =>
      elements
        .map((element, domIndex) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            domIndex,
            left: rect.left,
            right: rect.right,
            width: rect.width,
            centerX: rect.left + rect.width / 2,
            centerY: rect.top + rect.height / 2,
            declaredLeft: element.style.left,
            declaredWidth: element.style.width,
            laneCount: element.getAttribute("data-grid-lane-count"),
            boxSizing: style.boxSizing,
          };
        })
        .sort((left, right) => left.left - right.left)
    );

    for (const [index, card] of cardMetrics.entries()) {
      const laneWidthPercent = 100 / 40;
      expect(card.laneCount).toBe("40");
      expect(card.boxSizing).toBe("border-box");
      expect(card.declaredWidth).toBe(`${laneWidthPercent}%`);
      expect(Number.parseFloat(card.declaredLeft)).toBeCloseTo(
        index * laneWidthPercent
      );
      expect(card.width).toBeGreaterThan(0);
      expect(card.left).toBeGreaterThanOrEqual(dayBox.x - 0.5);
      expect(card.left).toBeLessThan(dayBox.x + dayBox.width);
      if (index > 0) {
        expect(card.left).toBeGreaterThan(cardMetrics[index - 1].left);
      }
    }

    for (let index = 0; index < cardMetrics.length - 1; index += 1) {
      const current = cardMetrics[index];
      const next = cardMetrics[index + 1];
      expect(
        current.right,
        `Cards ${current.domIndex} and ${next.domIndex} physically overlap`
      ).toBeLessThanOrEqual(next.left + 0.5);
    }

    for (const card of cardMetrics) {
      const hitMatchesCard = await cards.nth(card.domIndex).evaluate(
        (element, center) =>
          document
            .elementFromPoint(center.x, center.y)
            ?.closest("[data-grid-card-kind]") === element,
        { x: card.centerX, y: card.centerY }
      );
      expect(
        hitMatchesCard,
        `Card ${card.domIndex} is not the topmost element at its center`
      ).toBe(true);
    }
  });

  test("narrow screens show one full-width day without horizontal scrolling", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fixture = await createScheduleFixture(page);
    await createFixtureLesson(page, fixture, {
      date: addDaysForTest(fixture.weekStart, 1),
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const calendarView = page.getByTestId("calendar-view");
    await expect(calendarView).toBeVisible();
    await expect(page.getByTestId("mobile-day-strip")).toBeVisible();
    await expect(page.locator("[data-grid-day]:visible")).toHaveCount(1);

    const metrics = await calendarView.evaluate((container) => ({
      clientWidth: container.clientWidth,
      scrollWidth: container.scrollWidth,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      )
    ).toBe(true);
  });

  test("week grid keeps day headers sticky while the body scrolls", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const calendarView = page.getByTestId("calendar-view");
    await expect(calendarView).toBeVisible();
    const scrollViewport = page.getByTestId("week-grid-scroll");
    const scroller =
      (await scrollViewport.count()) > 0
        ? scrollViewport
        : page.locator('[data-testid="calendar-view"] > div');
    const header = scroller.locator(":scope > :first-child");
    await expect(scroller).toBeVisible();
    await expect(header).toBeVisible();

    const initialScrollerBox = await scroller.boundingBox();
    const initialHeaderBox = await header.boundingBox();
    if (!initialScrollerBox || !initialHeaderBox) {
      throw new Error("Week grid scroller or sticky header has no bounding box");
    }

    await scroller.evaluate((element) => {
      element.scrollTop = 500;
    });

    expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(
      0
    );
    const scrolledScrollerBox = await scroller.boundingBox();
    const scrolledHeaderBox = await header.boundingBox();
    if (!scrolledScrollerBox || !scrolledHeaderBox) {
      throw new Error("Scrolled week grid scroller or header has no bounding box");
    }
    expect(
      Math.abs(scrolledHeaderBox.y - scrolledScrollerBox.y)
    ).toBeLessThanOrEqual(1);
  });

  test("week grid renders spring-forward events on the wall-clock axis", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    expect(fixture.timezone).toBe("America/Chicago");
    const date = "2027-03-14";
    const title = `Spring-forward E2E ${Date.now()} ${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const { event } = await createFixtureEvent(page, fixture, {
      date,
      time: "01:30",
      durationMinutes: 60,
      title,
    });

    await gotoSchedule(page, date);

    const sunday = page.locator(`[data-grid-day="${date}"]`);
    const eventCard = sunday.locator(
      `[data-grid-card-kind="event"][data-grid-card-id="${event.id}"]`
    );
    await expect(eventCard).toBeVisible();
    await expect(eventCard).toHaveAttribute(
      "data-grid-segment-start",
      new Date(event.startsAt).toISOString()
    );
    await expect(eventCard).toHaveAttribute("data-grid-fold", "none");
    await expect(eventCard).toHaveAccessibleName(`${title}, ${date}, 1:30 AM`);
    await expect(eventCard).toContainText("1:30 AM");
    await expectGridCardGeometry(page, sunday, eventCard, 90, 210);
  });

  test("week grid derives spring-forward lesson geometry from grid metadata", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    expect(fixture.timezone).toBe("America/Chicago");
    const date = "2027-03-14";
    const lesson = await createFixtureLesson(page, fixture, {
      date,
      time: "01:30",
      durationMinutes: 60,
    });

    await gotoSchedule(page, date);

    const sunday = page.locator(`[data-grid-day="${date}"]`);
    const lessonCard = sunday.locator(
      `[data-grid-card-kind="lesson"][data-grid-card-id="${lesson.id}"]`
    );
    await expect(lessonCard).toBeVisible();
    await expect(lessonCard).toHaveAttribute(
      "data-grid-segment-start",
      new Date(lesson.starts_at).toISOString()
    );
    await expect(lessonCard).toHaveAttribute("data-grid-fold", "none");
    await expect(lessonCard).toHaveAttribute("data-grid-lane-count", "1");
    await expect(page.getByTestId("calendar-view")).toHaveAttribute(
      "data-range-start-minutes",
      "60"
    );
    await expectGridCardGeometry(page, sunday, lessonCard, 90, 210);
  });

  test("week grid splits fall-back events into explicit normal and fold segments", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    expect(fixture.timezone).toBe("America/Chicago");
    const date = "2026-11-01";
    const title = `Fall-back E2E ${Date.now()} ${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const startsAt = "2026-11-01T05:30:00.000Z";
    const endsAt = "2026-11-01T07:15:00.000Z";
    const response = await page.request.post("/api/events", {
      data: { title, startsAt, endsAt },
    });
    expect(response.status()).toBe(201);
    const { event } = (await response.json()) as {
      event: { id: string };
    };
    fixture.eventIds.push(event.id);

    await gotoSchedule(page, date);

    const sunday = page.locator(`[data-grid-day="${date}"]`);
    const cards = sunday.locator(
      `[data-grid-card-kind="event"][data-grid-card-id="${event.id}"]`
    );
    await expect(cards).toHaveCount(3);

    const expectedSegments = [
      {
        fold: "none",
        startsAt,
        startWallMinutes: 30,
        endWallMinutes: 60,
        accessibleName: `${title}, ${date}, 12:30 AM`,
      },
      {
        fold: "before",
        startsAt: "2026-11-01T06:00:00.000Z",
        startWallMinutes: 60,
        endWallMinutes: 120,
        accessibleName: `${title}, ${date}, 1:00 AM (first occurrence) (continued)`,
      },
      {
        fold: "after",
        startsAt: "2026-11-01T07:00:00.000Z",
        startWallMinutes: 60,
        endWallMinutes: 75,
        accessibleName: `${title}, ${date}, 1:00 AM (second occurrence) (continued)`,
      },
    ] as const;

    for (const [index, expected] of expectedSegments.entries()) {
      const card = cards.nth(index);
      await expect(card).toBeVisible();
      await expect(card).toHaveAttribute(
        "data-grid-segment-start",
        expected.startsAt
      );
      await expect(card).toHaveAttribute("data-grid-fold", expected.fold);
      await expect(card).toHaveAccessibleName(expected.accessibleName);
      await expectGridCardGeometry(
        page,
        sunday,
        card,
        expected.startWallMinutes,
        expected.endWallMinutes
      );
    }

    const dayBox = await sunday.boundingBox();
    const beforeBox = await cards.nth(1).boundingBox();
    const afterBox = await cards.nth(2).boundingBox();
    if (!dayBox || !beforeBox || !afterBox) {
      throw new Error("Fall-back fold card or day column has no bounding box");
    }
    const dayMidpoint = dayBox.x + dayBox.width / 2;
    expect(beforeBox.x + beforeBox.width / 2).toBeLessThan(dayMidpoint);
    expect(afterBox.x + afterBox.width / 2).toBeGreaterThan(dayMidpoint);
    expect(beforeBox.width).toBeCloseTo(afterBox.width, 1);
  });

  test("week grid renders fall-back lesson segments from grid metadata", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    expect(fixture.timezone).toBe("America/Chicago");
    const date = "2026-11-01";
    const lesson = await createFixtureLesson(page, fixture, {
      date,
      time: "01:45",
      durationMinutes: 30,
    });

    await gotoSchedule(page, date);

    const sunday = page.locator(`[data-grid-day="${date}"]`);
    const cards = sunday.locator(
      `[data-grid-card-kind="lesson"][data-grid-card-id="${lesson.id}"]`
    );
    await expect(cards).toHaveCount(2);
    await expect(page.getByTestId("calendar-view")).toHaveAttribute(
      "data-range-start-minutes",
      "60"
    );

    const beforeCard = cards.nth(0);
    const afterCard = cards.nth(1);
    await expect(beforeCard).toHaveAccessibleName(
      `${fixture.studentName}, ${date}, 1:45 AM, 30 min (first occurrence)`
    );
    await expect(afterCard).toHaveAccessibleName(
      `${fixture.studentName}, ${date}, 1:00 AM, 30 min (second occurrence) (continued)`
    );
    await expect(beforeCard).toHaveAttribute(
      "data-grid-segment-start",
      new Date(lesson.starts_at).toISOString()
    );
    await expect(beforeCard).toHaveAttribute("data-grid-fold", "before");
    await expect(beforeCard).toHaveAttribute("data-grid-lane", "0");
    await expect(beforeCard).toHaveAttribute("data-grid-lane-count", "1");
    await expectGridCardGeometry(page, sunday, beforeCard, 105, 120);

    await expect(afterCard).toHaveAttribute(
      "data-grid-segment-start",
      "2026-11-01T07:00:00.000Z"
    );
    await expect(afterCard).toHaveAttribute("data-grid-fold", "after");
    await expect(afterCard).toHaveAttribute("data-grid-lane", "0");
    await expect(afterCard).toHaveAttribute("data-grid-lane-count", "1");
    await expectGridCardGeometry(page, sunday, afterCard, 60, 75);

    const dayBox = await sunday.boundingBox();
    const beforeBox = await beforeCard.boundingBox();
    const afterBox = await afterCard.boundingBox();
    if (!dayBox || !beforeBox || !afterBox) {
      throw new Error("Fall-back lesson card or day column has no bounding box");
    }
    const dayMidpoint = dayBox.x + dayBox.width / 2;
    expect(beforeBox.x + beforeBox.width / 2).toBeLessThan(dayMidpoint);
    expect(afterBox.x + afterBox.width / 2).toBeGreaterThan(dayMidpoint);
    await expect(
      page.getByRole("button", {
        name: `Move ${fixture.studentName}`,
        exact: true,
      })
    ).toHaveCount(1);
  });

  test("week grid renders an overnight event continuation with its own date and time", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const title = `Overnight E2E ${Date.now()} ${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const { event } = await createFixtureEvent(page, fixture, {
      date: addDaysForTest(fixture.weekStart, -1),
      time: "23:30",
      durationMinutes: 60,
      title,
    });
    const continuedStartsAt = zonedTimeToUtc(
      fixture.weekStart,
      "00:00",
      fixture.timezone
    ).toISOString();

    await gotoSchedule(page, fixture.weekStart);

    const sunday = page.locator(
      `[data-grid-day="${fixture.weekStart}"]`
    );
    const eventCard = sunday.locator(
      `[data-grid-card-kind="event"][data-grid-card-id="${event.id}"]`
    );
    await expect(eventCard).toBeVisible();
    await expect(eventCard).toHaveAttribute(
      "data-grid-segment-start",
      continuedStartsAt
    );
    await expect(eventCard).toHaveAttribute("data-grid-fold", "none");
    await expect(eventCard).toHaveAccessibleName(
      `${title}, ${fixture.weekStart}, 12:00 AM (continued)`
    );
    await expect(eventCard).toContainText("12:00 AM");
    await expect(eventCard).not.toContainText("11:30 PM");
    await expectGridCardGeometry(page, sunday, eventCard, 0, 30);
  });

  test("week grid derives normal lesson geometry from grid metadata", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 1);
    const lesson = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
      durationMinutes: 45,
    });

    await gotoSchedule(page, fixture.weekStart);

    const monday = page.locator(`[data-grid-day="${date}"]`);
    const lessonCard = monday.locator(
      `[data-grid-card-kind="lesson"][data-grid-card-id="${lesson.id}"]`
    );
    await expect(lessonCard).toBeVisible();
    await expect(lessonCard).toHaveAttribute(
      "data-grid-segment-start",
      new Date(lesson.starts_at).toISOString()
    );
    await expect(lessonCard).toHaveAttribute("data-grid-fold", "none");
    await expectGridCardGeometry(page, monday, lessonCard, 540, 585);
  });

  test("week grid renders a lesson continuation from the previous week", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const lesson = await createFixtureLesson(page, fixture, {
      date: addDaysForTest(fixture.weekStart, -1),
      time: "23:45",
      durationMinutes: 30,
    });
    const continuedStartsAt = zonedTimeToUtc(
      fixture.weekStart,
      "00:00",
      fixture.timezone
    ).toISOString();

    await gotoSchedule(page, fixture.weekStart);

    const sunday = page.locator(
      `[data-grid-day="${fixture.weekStart}"]`
    );
    const lessonCard = sunday.locator(
      `[data-grid-card-kind="lesson"][data-grid-card-id="${lesson.id}"]`
    );
    await expect(lessonCard).toBeVisible();
    await expect(lessonCard).toHaveAttribute(
      "data-grid-segment-start",
      continuedStartsAt
    );
    await expectGridCardGeometry(page, sunday, lessonCard, 0, 15);

    const cardBox = await lessonCard.boundingBox();
    const dayBox = await sunday.boundingBox();
    if (!cardBox || !dayBox) {
      throw new Error("Previous-week lesson continuation or day column has no bounding box");
    }
    expect(cardBox.x).toBeLessThan(dayBox.x + dayBox.width);
    expect(cardBox.x + cardBox.width).toBeGreaterThan(dayBox.x);
    expect(cardBox.y).toBeLessThan(dayBox.y + dayBox.height);
    expect(cardBox.y + cardBox.height).toBeGreaterThan(dayBox.y);
  });

  test("week grid renders a cross-midnight lesson continuation with one move button", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 1);
    const nextDate = addDaysForTest(date, 1);
    const lesson = await createFixtureLesson(page, fixture, {
      date,
      time: "23:45",
      durationMinutes: 30,
    });
    const continuedStartsAt = zonedTimeToUtc(
      nextDate,
      "00:00",
      fixture.timezone
    ).toISOString();

    await gotoSchedule(page, fixture.weekStart);

    const cards = page.locator(
      `[data-grid-card-kind="lesson"][data-grid-card-id="${lesson.id}"]`
    );
    await expect(cards).toHaveCount(2);
    const monday = page.locator(`[data-grid-day="${date}"]`);
    const tuesday = page.locator(`[data-grid-day="${nextDate}"]`);
    const firstCard = monday.locator(
      `[data-grid-card-kind="lesson"][data-grid-card-id="${lesson.id}"]`
    );
    const continuedCard = tuesday.locator(
      `[data-grid-card-kind="lesson"][data-grid-card-id="${lesson.id}"]`
    );

    await expect(firstCard).toHaveAccessibleName(
      `${fixture.studentName}, ${date}, 11:45 PM, 30 min`
    );
    await expect(continuedCard).toHaveAccessibleName(
      `${fixture.studentName}, ${nextDate}, 12:00 AM, 30 min (continued)`
    );
    await expect(firstCard).toHaveAttribute(
      "data-grid-segment-start",
      new Date(lesson.starts_at).toISOString()
    );
    await expect(firstCard).toHaveAttribute("data-grid-fold", "none");
    await expectGridCardGeometry(page, monday, firstCard, 1425, 1440);
    await expect(continuedCard).toHaveAttribute(
      "data-grid-segment-start",
      continuedStartsAt
    );
    await expect(continuedCard).toHaveAttribute("data-grid-fold", "none");
    await expectGridCardGeometry(page, tuesday, continuedCard, 0, 15);
    const continuedCardBox = await continuedCard.boundingBox();
    const tuesdayBox = await tuesday.boundingBox();
    if (!continuedCardBox || !tuesdayBox) {
      throw new Error("Cross-midnight continuation or day column has no bounding box");
    }
    expect(continuedCardBox.y).toBeGreaterThanOrEqual(tuesdayBox.y - 1);
    expect(continuedCardBox.y + continuedCardBox.height).toBeGreaterThan(
      tuesdayBox.y + 1
    );
    await expect(
      monday.getByRole("button", {
        name: `Move ${fixture.studentName}`,
        exact: true,
      })
    ).toHaveCount(1);
    await expect(
      tuesday.getByRole("button", {
        name: `Move ${fixture.studentName}`,
        exact: true,
      })
    ).toHaveCount(0);
  });

  test("strict move detects a lesson starting two local days earlier", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 7);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });
    const blocker = await createFixtureLesson(page, fixture, {
      date: addDaysForTest(date, -2),
      time: "09:00",
      durationMinutes: 3 * 24 * 60,
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "09:00",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );

    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({
      error: "That time is already occupied",
      conflicts: {
        lessons: [
          {
            id: blocker.id,
            studentName: expect.any(String),
            startsAt: blocker.starts_at,
            durationMinutes: 3 * 24 * 60,
          },
        ],
        events: [],
      },
    });
  });

  test("strict move finds a recent conflict beyond 1,000 historical lessons", async ({
    page,
  }) => {
    test.setTimeout(600_000);
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 9);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "11:00",
    });

    // PostgREST caps a response at 1,000 rows. Seed a history that fills the
    // cap before the recent blocker so an unbounded candidate scan loses it.
    const createHistoryLesson = async (historyDate: string) => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await createFixtureLesson(page, fixture, {
            date: historyDate,
            time: "09:00",
          });
        } catch (error) {
          if (attempt >= 2) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    };
    const historyCount = 1_001;
    const historyDates = Array.from({ length: historyCount }, (_, index) =>
      addDaysForTest(date, -(historyCount - index + 1))
    );
    let nextHistoryIndex = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        while (nextHistoryIndex < historyDates.length) {
          const historyDate = historyDates[nextHistoryIndex];
          nextHistoryIndex += 1;
          await createHistoryLesson(historyDate);
        }
      })
    );

    const blocker = await createFixtureLesson(page, fixture, {
      date,
      time: "09:15",
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "09:00",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );

    expect(response.status()).toBe(409);
    const body = (await response.json()) as {
      error: string;
      conflicts: { lessons: { id: string }[]; events: unknown[] };
    };
    expect(body.error).toBe("That time is already occupied");
    expect(body.conflicts.lessons.map((conflict) => conflict.id)).toContain(
      blocker.id
    );
  });

  test("valid strict move returns the canonical moved date and time", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 8);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "10:15",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );

    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      id: moving.id,
      lesson_date: date,
      duration_minutes: 30,
    });
    expect(new Date(body.starts_at).toISOString()).toBe(
      zonedTimeToUtc(date, "10:15", fixture.timezone).toISOString()
    );
  });

  test("strict move allows a lesson ending when the next lesson begins", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 9);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "08:00",
    });
    await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "08:30",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );

    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.id).toBe(moving.id);
    expect(new Date(body.starts_at).toISOString()).toBe(
      zonedTimeToUtc(date, "08:30", fixture.timezone).toISOString()
    );
  });

  test("fixture cleanup removes created events, lessons, and student", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 10);
    const lesson = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });
    const { event } = await createFixtureEvent(page, fixture, {
      date,
      time: "10:00",
      title: `${fixture.studentName} event`,
    });

    await cleanupScheduleFixtures(page);

    const eventsResponse = await page.request.get("/api/events");
    expect(eventsResponse.status()).toBe(200);
    const { events } = (await eventsResponse.json()) as {
      events: { id: string; title: string }[];
    };
    expect(
      events.some(
        (item) => item.id === event.id || item.title === event.title
      )
    ).toBe(false);

    const studentsResponse = await page.request.get("/api/students");
    expect(studentsResponse.status()).toBe(200);
    const students = (await studentsResponse.json()) as {
      id: string;
      name: string;
    }[];
    expect(
      students.some(
        (student) =>
          student.id === fixture.studentId || student.name === fixture.studentName
      )
    ).toBe(false);

    const deletedLessonResponse = await page.request.put(
      `/api/schedule/lessons/${lesson.id}`,
      {
        data: {
          date: lesson.lesson_date,
          time: "10:00",
          conflictPolicy: "block",
        },
      }
    );
    expect(deletedLessonResponse.status()).toBe(404);
  });

  test("fixture cleanup removes lesson and student when the event is already deleted", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 10);
    const lesson = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });
    const { event } = await createFixtureEvent(page, fixture, {
      date,
      time: "10:00",
      title: `${fixture.studentName} event`,
    });

    const deletedEventResponse = await page.request.delete(
      `/api/events/${event.id}`
    );
    expect(deletedEventResponse.ok()).toBe(true);

    await cleanupScheduleFixtures(page);

    const studentsResponse = await page.request.get("/api/students");
    expect(studentsResponse.status()).toBe(200);
    const students = (await studentsResponse.json()) as {
      id: string;
      name: string;
    }[];
    expect(students.some((student) => student.id === fixture.studentId)).toBe(
      false
    );

    const deletedLessonResponse = await page.request.put(
      `/api/schedule/lessons/${lesson.id}`,
      {
        data: {
          date: lesson.lesson_date,
          time: "10:00",
          conflictPolicy: "block",
        },
      }
    );
    expect(deletedLessonResponse.status()).toBe(404);
  });

  test("strict lesson overlap returns 409 with one conflict lesson", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });
    const blocker = await createFixtureLesson(page, fixture, {
      date,
      time: "09:15",
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "09:15",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );

    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({
      error: "That time is already occupied",
      conflicts: {
        lessons: [
          {
            id: blocker.id,
            studentName: expect.any(String),
            startsAt: blocker.starts_at,
            durationMinutes: 30,
          },
        ],
        events: [],
      },
    });
  });

  test("strict timed event overlap returns 409 with one conflict event", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });
    const { event } = await createFixtureEvent(page, fixture, {
      date,
      time: "09:10",
      durationMinutes: 30,
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "09:00",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );

    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({
      error: "That time is already occupied",
      conflicts: {
        lessons: [],
        events: [
          {
            id: event.id,
            title: expect.any(String),
            startsAt: event.startsAt,
            endsAt: event.endsAt,
          },
        ],
      },
    });
  });

  test("strict point event inside target returns 409", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 3);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });
    const { event } = await createFixtureEvent(page, fixture, {
      date,
      time: "09:15",
      durationMinutes: null,
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "09:00",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );

    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({
      error: "That time is already occupied",
      conflicts: {
        lessons: [],
        events: [
          {
            id: event.id,
            title: expect.any(String),
            startsAt: event.startsAt,
            endsAt: null,
          },
        ],
      },
    });
  });

  test("strict timed event beginning the previous local day overlaps", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 4);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "10:00",
    });
    const { event } = await createFixtureEvent(page, fixture, {
      date: addDaysForTest(date, -1),
      time: "23:45",
      durationMinutes: 30,
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "00:05",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );

    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({
      error: "That time is already occupied",
      conflicts: {
        lessons: [],
        events: [
          {
            id: event.id,
            title: expect.any(String),
            startsAt: event.startsAt,
            endsAt: event.endsAt,
          },
        ],
      },
    });
  });

  test("invalid conflictPolicy returns 400", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 5);
    const lesson = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${lesson.id}`,
      {
        data: {
          date,
          time: "09:15",
          conflictPolicy: "strict",
        },
      }
    );

    expect(response.status()).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid conflictPolicy" });
  });

  test("omitted conflictPolicy preserves warning-only behavior", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const date = addDaysForTest(fixture.weekStart, 6);
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
    });
    const blocker = await createFixtureLesson(page, fixture, {
      date,
      time: "09:15",
    });

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date,
          time: "09:15",
          durationMinutes: 30,
        },
      }
    );

    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.id).toBe(moving.id);
    expect(body.starts_at).toBe(blocker.starts_at);
    expect(body.warnings).toEqual([
      "This student already has a lesson at that time",
    ]);
  });

  test("the grip handle drags a lesson and shows grab cursors", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const handle = moveButtonFor(page, moving.id);
    await expect(handle).toHaveCSS("cursor", "grab");

    const { targetX, targetY } = await lessonDragGeometry(
      page,
      moving.id,
      tuesday,
      "10:30"
    );
    const handleBox = await handle.boundingBox();
    if (!handleBox) throw new Error("Grip handle has no bounding box");
    const startX = handleBox.x + handleBox.width / 2;
    const startY = handleBox.y + handleBox.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, startY + 8, { steps: 2 });
    await page.mouse.move(targetX, targetY, { steps: 12 });
    await page.getByTestId("drag-preview").waitFor({ timeout: 15_000 });
    // Closed hand everywhere while the drag is live, cleared on release.
    await expect(page.locator("html")).toHaveClass(/\bis-grabbing\b/);
    await page.mouse.up();
    await expect(page.locator("html")).not.toHaveClass(/\bis-grabbing\b/);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toHaveAttribute("data-date", tuesday);
    await expect(movingCard).toHaveAttribute("data-time", "10:30");
    // Releasing a drag must not also open keyboard move mode.
    await expect(page.getByTestId("move-mode")).toHaveCount(0);

    // A plain click on the handle still opens move mode.
    await moveButtonFor(page, moving.id).click();
    await expect(page.getByTestId("move-mode")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("move-mode")).toHaveCount(0);
  });

  test("a valid drag saves the new day and time", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const putRequest = page.waitForRequest(
      (request) =>
        request.method() === "PUT" &&
        new URL(request.url()).pathname === `/api/schedule/lessons/${moving.id}`
    );
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    const request = await putRequest;
    expect(request.postDataJSON()).toEqual({
      date: tuesday,
      time: "10:30",
      durationMinutes: moving.duration_minutes,
      conflictPolicy: "block",
    });

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toHaveAttribute("data-date", tuesday);
    await expect(movingCard).toHaveAttribute("data-time", "10:30");
    await expect(
      page.getByRole("status").filter({ hasText: /moved/i })
    ).toBeVisible();

    await page.getByRole("button", { name: "Agenda", exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: new RegExp(`${fixture.studentName}.*10:30`),
      })
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: new RegExp(`${fixture.studentName}.*9:00`),
      })
    ).toHaveCount(0);
  });

  test("a moved lesson keeps the same details in the agenda view", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    // Wait for the save response (not just the request) so the agenda opens
    // against server-confirmed data rather than an optimistic move.
    const putResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === `/api/schedule/lessons/${moving.id}`
    );
    await dragLessonTo(page, moving.id, tuesday, "10:30");
    expect((await putResponse).status()).toBe(200);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toHaveAttribute("data-date", tuesday);
    await expect(movingCard).toHaveAttribute("data-time", "10:30");
    await expect(
      page.getByRole("status").filter({ hasText: "Lesson moved" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Agenda", exact: true }).click();
    const agenda = page.getByTestId("agenda-view");
    await expect(agenda).toBeVisible();

    const agendaLesson = agenda.getByRole("button", {
      name: new RegExp(`${fixture.studentName}.*10:30`),
    });
    await expect(agendaLesson).toHaveCount(1);
    await expect(agendaLesson).toBeVisible();
    await expect(agendaLesson).toContainText("10:30 AM");
    await expect(agendaLesson).toContainText("30m");
    await expect(
      agenda.getByRole("button", {
        name: new RegExp(`${fixture.studentName}.*9:00`),
      })
    ).toHaveCount(0);

    await agendaLesson.click();

    const heading = page.getByRole("heading", {
      level: 3,
      name: fixture.studentName,
      exact: true,
    });
    await expect(heading).toBeVisible();
    const modal = page
      .locator("div.fixed.inset-0")
      .filter({ has: heading });
    const expectedDate = new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      timeZone: fixture.timezone,
    }).format(zonedTimeToUtc(tuesday, "10:30", fixture.timezone));
    await expect(
      modal
        .locator("p")
        .filter({ hasText: `${expectedDate} at 10:30 AM · 30 min` })
    ).toHaveCount(1);
    await expect(modal.getByText("Attendance", { exact: true })).toBeVisible();
    await expect(
      modal.getByRole("button", { name: "Attended", exact: true })
    ).toBeVisible();

    await modal.getByRole("button", { name: "Close lesson", exact: true }).click();
    await expect(heading).toHaveCount(0);
    await expect(agendaLesson).toBeVisible();
  });

  test("undo restores the previous lesson position without an overlap check", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    const movedToast = page
      .getByRole("status")
      .filter({ hasText: "Lesson moved" });
    await expect(movedToast).toBeVisible();
    const undoButton = movedToast.getByRole("button", {
      name: "Undo",
      exact: true,
    });
    await expect(undoButton).toBeVisible();

    const undoRequest = page.waitForRequest(
      (request) =>
        request.method() === "PUT" &&
        new URL(request.url()).pathname === `/api/schedule/lessons/${moving.id}`
    );
    await undoButton.click();

    // Undo returns the lesson to where it already was, so it never asks
    // about overlaps there.
    const request = await undoRequest;
    expect(request.postDataJSON()).toEqual({
      date: monday,
      time: "09:00",
      durationMinutes: moving.duration_minutes,
      conflictPolicy: "warn",
    });

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
    await expect(
      page.getByRole("status").filter({ hasText: "Move undone" })
    ).toBeVisible();
  });

  test("a manual move invalidates an older undo action", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const wednesday = addDaysForTest(fixture.weekStart, 3);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    const movedToast = page
      .getByRole("status")
      .filter({ hasText: "Lesson moved" });
    const undoButton = movedToast
      .getByRole("button", {
        name: "Undo",
        exact: true,
      })
      .first();
    await expect(undoButton).toBeVisible();

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await movingCard.click();
    await page.getByLabel("Date", { exact: true }).fill(wednesday);
    await page.getByLabel("Time", { exact: true }).fill("11:15");
    await page.getByRole("button", { name: "Move lesson", exact: true }).click();
    await expect(page.getByText("Reschedule", { exact: true })).toHaveCount(0);
    await expect(movingCard).toHaveAttribute("data-date", wednesday);
    await expect(movingCard).toHaveAttribute("data-time", "11:15");

    let undoPutCount = 0;
    const countUndoPut = (request: import("@playwright/test").Request) => {
      if (
        request.method() === "PUT" &&
        new URL(request.url()).pathname === `/api/schedule/lessons/${moving.id}`
      ) {
        undoPutCount += 1;
      }
    };
    page.on("request", countUndoPut);
    await undoButton.click();
    await page.waitForTimeout(300);
    page.off("request", countUndoPut);

    await expect(movingCard).toHaveAttribute("data-date", wednesday);
    await expect(movingCard).toHaveAttribute("data-time", "11:15");
    expect(undoPutCount).toBe(0);
  });

  test("undo is suppressed for an ambiguous fall-back start time", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1800 });
    const fixture = await createScheduleFixture(page);
    expect(fixture.timezone).toBe("America/Chicago");
    const date = "2026-11-01";
    const tuesday = addDaysForTest(date, 2);
    fixture.weekStart = date;
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "01:45",
      durationMinutes: 30,
    });
    const firstFoldStartsAt = new Date(moving.starts_at).toISOString();
    const secondFoldStartsAt = new Date(
      Date.parse(moving.starts_at) + 60 * 60_000
    ).toISOString();
    const scheduleRoute = `**/schedule?week=${date}**`;
    await gotoSchedule(page, fixture.weekStart);
    await page.getByRole("button", { name: "Agenda", exact: true }).click();
    await expect(page.getByTestId("agenda-view")).toBeVisible();
    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    await expect(page.getByTestId("calendar-view")).toBeVisible();

    await page.route(scheduleRoute, async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      await route.fulfill({
        response,
        body: body
          .replaceAll(moving.starts_at, secondFoldStartsAt)
          .replaceAll(firstFoldStartsAt, secondFoldStartsAt),
      });
    });
    const previousWeek = addDaysForTest(date, -7);
    await page.getByRole("link", { name: "Previous week" }).click();
    await page.waitForURL(
      (url) => url.searchParams.get("week") === previousWeek
    );
    await page.getByRole("link", { name: "Next week" }).click();
    await page.waitForURL((url) => url.searchParams.get("week") === date);
    await page.unroute(scheduleRoute);

    const movingCard = page.locator(
      `[data-lesson-id="${moving.id}"][data-grid-segment-start="${secondFoldStartsAt}"]`
    );
    await expect(movingCard).toHaveAttribute(
      "data-grid-segment-start",
      secondFoldStartsAt
    );
    await dragLessonWithPen(page, moving.id, tuesday, "10:30");

    await expect(
      page.getByRole("status").filter({ hasText: "Lesson moved" })
    ).toBeVisible();
    const undoCount = await page
      .getByRole("button", { name: "Undo", exact: true })
      .count();
    expect(undoCount).toBe(0);
  });

  test("deleting a moved lesson invalidates undo", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    const movedToast = page
      .getByRole("status")
      .filter({ hasText: "Lesson moved" });
    const undoButton = movedToast.getByRole("button", {
      name: "Undo",
      exact: true,
    });
    await expect(undoButton).toBeVisible();

    let undoPutCount = 0;
    const countUndoPut = (request: import("@playwright/test").Request) => {
      if (
        request.method() === "PUT" &&
        new URL(request.url()).pathname === `/api/schedule/lessons/${moving.id}`
      ) {
        undoPutCount += 1;
      }
    };
    page.on("request", countUndoPut);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await movingCard.click();
    await page
      .getByRole("button", { name: "Delete this one-off lesson", exact: true })
      .click();
    const confirmDelete = page.getByRole("alertdialog");
    await expect(confirmDelete).toContainText(fixture.studentName);
    await confirmDelete
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(page.getByText("Reschedule", { exact: true })).toHaveCount(0);
    await expect(movingCard).toHaveCount(0);

    await undoButton.click();
    await page.waitForTimeout(300);
    page.off("request", countUndoPut);

    expect(undoPutCount).toBe(0);
    await expect(movingCard).toHaveCount(0);
  });

  test("undo network failure keeps the moved lesson", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    const movedToast = page
      .getByRole("status")
      .filter({ hasText: "Lesson moved" });
    const undoButton = movedToast.getByRole("button", {
      name: "Undo",
      exact: true,
    });
    await expect(undoButton).toBeVisible();

    await page.route(`**/api/schedule/lessons/${moving.id}`, async (route) => {
      if (route.request().method() === "PUT") {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    await undoButton.click();

    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /Failed to move lesson.*connection/i })
    ).toBeVisible();
    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toHaveAttribute("data-date", tuesday);
    await expect(movingCard).toHaveAttribute("data-time", "10:30");
    await expect(
      page.getByRole("status").filter({ hasText: "Move undone" })
    ).toHaveCount(0);
  });

  test("undo action expires after eight seconds", async ({ page }) => {
    await page.clock.install();
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    const movedToast = page
      .getByRole("status")
      .filter({ hasText: "Lesson moved" });
    await expect(movedToast).toBeVisible();
    const undoButton = page.getByRole("button", {
      name: "Undo",
      exact: true,
    });
    await expect(undoButton).toBeVisible();

    await page.clock.fastForward(8001);

    await expect(undoButton).toHaveCount(0);
    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toHaveAttribute("data-date", tuesday);
    await expect(movingCard).toHaveAttribute("data-time", "10:30");
  });

  test("undo restores the original time even if it now overlaps", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    const movedToast = page
      .getByRole("status")
      .filter({ hasText: "Lesson moved" });
    await expect(movedToast).toBeVisible();
    const undoButton = movedToast.getByRole("button", {
      name: "Undo",
      exact: true,
    });
    await expect(undoButton).toBeVisible();

    await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    await undoButton.click();

    // Undo puts the lesson back where it was, even though that spot now
    // overlaps another lesson; it doesn't ask again.
    await expect(
      page.getByRole("status").filter({ hasText: "Move undone" })
    ).toBeVisible();
    await expect(overlapDialog(page)).toHaveCount(0);
    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("a stale undo action cannot undo an older move", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const lessonA = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    const lessonB = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "11:00",
    });

    await gotoSchedule(page, fixture.weekStart);
    await dragLessonTo(page, lessonA.id, tuesday, "10:30");

    const movedToasts = page
      .getByRole("status")
      .filter({ hasText: "Lesson moved" });
    const undoButtons = page.getByRole("button", {
      name: "Undo",
      exact: true,
    });
    await expect(movedToasts).toHaveCount(1);
    await expect(undoButtons).toHaveCount(1);

    await dragLessonTo(page, lessonB.id, tuesday, "11:30");
    await expect(movedToasts).toHaveCount(2);
    await expect(undoButtons).toHaveCount(2);

    await undoButtons.first().click();
    await expect(undoButtons).toHaveCount(1);

    const cardA = page.locator(`[data-lesson-id="${lessonA.id}"]`);
    const cardB = page.locator(`[data-lesson-id="${lessonB.id}"]`);
    await expect(cardA).toHaveAttribute("data-date", tuesday);
    await expect(cardA).toHaveAttribute("data-time", "10:30");
    await expect(cardB).toHaveAttribute("data-date", tuesday);
    await expect(cardB).toHaveAttribute("data-time", "11:30");

    await undoButtons.click();
    await expect(cardB).toHaveAttribute("data-date", monday);
    await expect(cardB).toHaveAttribute("data-time", "11:00");
    await expect(cardA).toHaveAttribute("data-date", tuesday);
    await expect(cardA).toHaveAttribute("data-time", "10:30");
  });

  test("a failed save restores the original card position", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    await page.route(`**/api/schedule/lessons/${moving.id}`, async (route) => {
      await saveGate;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Fixture save failure" }),
      });
    });

    await gotoSchedule(page, fixture.weekStart);

    const putRequest = page.waitForRequest(
      (request) =>
        request.method() === "PUT" &&
        new URL(request.url()).pathname === `/api/schedule/lessons/${moving.id}`
    );
    await dragLessonTo(page, moving.id, tuesday, "10:30");
    await putRequest;

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toHaveAttribute("data-date", tuesday);
    await expect(movingCard).toHaveAttribute("data-time", "10:30");
    await expect(page.getByTestId("calendar-view")).toHaveAttribute(
      "aria-busy",
      "true"
    );

    releaseSave();
    await expect(
      page.getByRole("alert").filter({ hasText: "Fixture save failure" })
    ).toBeVisible();
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("agenda mutations stay disabled while a grid move is pending", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    await page.route(`**/api/schedule/lessons/${moving.id}`, async (route) => {
      await saveGate;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Fixture save failure" }),
      });
    });

    await gotoSchedule(page, fixture.weekStart);

    try {
      const putRequest = page.waitForRequest(
        (request) =>
          request.method() === "PUT" &&
          new URL(request.url()).pathname ===
            `/api/schedule/lessons/${moving.id}`
      );
      await dragLessonTo(page, moving.id, tuesday, "10:30");
      await putRequest;

      const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
      await expect(movingCard).toHaveAttribute("data-date", tuesday);
      await expect(movingCard).toHaveAttribute("data-time", "10:30");

      await page.getByRole("button", { name: "Agenda", exact: true }).click();
      const optimisticAgendaLesson = page.getByRole("button", {
        name: new RegExp(`${fixture.studentName}.*10:30`),
      });
      await expect(optimisticAgendaLesson).toBeVisible();
      await expect(optimisticAgendaLesson).toBeDisabled();
    } finally {
      releaseSave();
    }

    await expect(
      page.getByRole("alert").filter({ hasText: "Fixture save failure" })
    ).toBeVisible();
    const restoredAgendaLesson = page.getByRole("button", {
      name: new RegExp(`${fixture.studentName}.*9:00`),
    });
    await expect(restoredAgendaLesson).toBeVisible();
    await expect(restoredAgendaLesson).toBeEnabled();
  });

  test("a server conflict rolls back the optimistic move and asks", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    const blockerTitle = `Distinct blocker event ${Date.now()}`;
    const { event } = await createFixtureEvent(page, fixture, {
      date: monday,
      time: "14:00",
      title: blockerTitle,
    });

    await page.route(`**/api/schedule/lessons/${moving.id}`, async (route) => {
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: "That time is already occupied",
          conflicts: {
            lessons: [],
            events: [
              {
                id: event.id,
                title: blockerTitle,
                startsAt: event.startsAt,
                endsAt: event.endsAt,
              },
            ],
          },
        }),
      });
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    await expect(overlapDialog(page)).toContainText(blockerTitle);
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
    await overlapDialog(page)
      .getByRole("button", { name: "Pick another time" })
      .click();
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("a server lesson conflict names the overlapping student", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const blockerFixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    const blocker = await createFixtureLesson(page, blockerFixture, {
      date: addDaysForTest(blockerFixture.weekStart, 1),
      time: "14:00",
    });

    await page.route(`**/api/schedule/lessons/${moving.id}`, async (route) => {
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: "That time is already occupied",
          conflicts: {
            lessons: [
              {
                id: blocker.id,
                studentName: blockerFixture.studentName,
                startsAt: blocker.starts_at,
                durationMinutes: blocker.duration_minutes,
              },
            ],
            events: [],
          },
        }),
      });
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();
    await dragLessonTo(page, moving.id, tuesday, "10:30");

    const conflictDialog = overlapDialog(page);
    await expect(conflictDialog).toContainText(blockerFixture.studentName);
    await expect(conflictDialog).not.toContainText(fixture.studentName);
    await conflictDialog
      .getByRole("button", { name: "Pick another time" })
      .click();
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("a pending manual move cannot be closed into a competing grid drag", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    await page.route(`**/api/schedule/lessons/${moving.id}`, async (route) => {
      await saveGate;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Fixture save failure" }),
      });
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();
    await movingCard.click();
    await page.getByLabel("Date", { exact: true }).fill(tuesday);
    await page.getByLabel("Time", { exact: true }).fill("10:30");

    const putRequest = page.waitForRequest(
      (request) =>
        request.method() === "PUT" &&
        new URL(request.url()).pathname === `/api/schedule/lessons/${moving.id}`
    );
    await page.getByRole("button", { name: "Move lesson", exact: true }).click();
    await putRequest;

    const closeButton = page.getByRole("button", { name: "Close lesson", exact: true });
    try {
      await expect(
        page.getByRole("button", { name: "Moving...", exact: true })
      ).toBeVisible();
      await expect(closeButton).toBeDisabled();

      await closeButton.evaluate((button) =>
        (button as HTMLButtonElement).click()
      );
      await expect(page.getByText("Reschedule", { exact: true })).toBeVisible();
    } finally {
      releaseSave();
    }

    await expect(
      page.getByRole("alert").filter({ hasText: "Fixture save failure" })
    ).toBeVisible();
    await expect(closeButton).toBeEnabled();
    await closeButton.click();
    await expect(page.getByText("Reschedule", { exact: true })).toHaveCount(0);
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("dragging onto an overlap previews it and asks before saving", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    await createFixtureLesson(page, fixture, { date: monday, time: "10:00" });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await dragLessonTo(page, moving.id, monday, "10:00", { release: false });

    const preview = page.getByTestId("drag-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-conflict", "true");
    await expect(preview).toHaveAttribute("data-target-date", monday);
    await expect(preview).toHaveAttribute("data-target-time", "10:00");

    await page.mouse.up();
    await expect(overlapDialog(page)).toBeVisible();
    await overlapDialog(page)
      .getByRole("button", { name: "Pick another time" })
      .click();
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("spring-forward drag preview matches rendered lesson geometry", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    expect(fixture.timezone).toBe("America/Chicago");
    const date = "2026-03-08";
    fixture.weekStart = date;
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
      durationMinutes: 60,
    });
    const blocker = await createFixtureLesson(page, fixture, {
      date,
      time: "01:30",
      durationMinutes: 60,
    });

    await page.setViewportSize({ width: 1440, height: 1800 });
    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();
    await dragLessonTo(page, moving.id, date, "01:30", { release: false });

    const preview = page.getByTestId("drag-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-conflict", "true");
    await expectDragPreviewMatchesLessonGeometry(page, blocker.id);

    await page.mouse.up();
    await expect(overlapDialog(page)).toBeVisible();
    await overlapDialog(page)
      .getByRole("button", { name: "Pick another time" })
      .click();
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("fall-back drag preview matches rendered lesson geometry", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    expect(fixture.timezone).toBe("America/Chicago");
    const date = "2026-11-01";
    fixture.weekStart = date;
    const moving = await createFixtureLesson(page, fixture, {
      date,
      time: "09:00",
      durationMinutes: 105,
    });
    const blocker = await createFixtureLesson(page, fixture, {
      date,
      time: "00:30",
      durationMinutes: 105,
    });

    await page.setViewportSize({ width: 1440, height: 1800 });
    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();
    await dragLessonTo(page, moving.id, date, "00:30", { release: false });

    const preview = page.getByTestId("drag-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-conflict", "true");
    await expectDragPreviewMatchesLessonGeometry(page, blocker.id);

    await page.mouse.up();
    await expect(overlapDialog(page)).toBeVisible();
    await overlapDialog(page)
      .getByRole("button", { name: "Pick another time" })
      .click();
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("dragging onto an event asks before saving", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    const title = `Drag blocker event ${Date.now()}`;
    await createFixtureEvent(page, fixture, {
      date: monday,
      time: "10:00",
      durationMinutes: 60,
      title,
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await dragLessonTo(page, moving.id, monday, "10:00", { release: false });

    const preview = page.getByTestId("drag-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-conflict", "true");

    await page.mouse.up();
    await expect(overlapDialog(page)).toContainText(title);
    await overlapDialog(page)
      .getByRole("button", { name: "Pick another time" })
      .click();
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("pen drag onto an overlap asks before saving", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    await createFixtureLesson(page, fixture, { date: monday, time: "10:00" });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await dragLessonWithPen(page, moving.id, monday, "10:00");

    await expect(overlapDialog(page)).toBeVisible();
    await overlapDialog(page)
      .getByRole("button", { name: "Pick another time" })
      .click();
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("pen drag sets touch-action and touch pointers stay scrollable", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    const { startX, startY } = await lessonDragGeometry(
      page,
      moving.id,
      monday,
      "09:00"
    );

    await movingCard.evaluate(
      (element, coords) => {
        element.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            pointerId: 42,
            pointerType: "pen",
            isPrimary: true,
            button: 0,
            buttons: 1,
            clientX: coords.x,
            clientY: coords.y,
          })
        );
      },
      { x: startX, y: startY }
    );

    expect(
      await movingCard.evaluate(
        (element) => getComputedStyle(element).touchAction
      )
    ).toBe("none");

    await movingCard.evaluate(
      (element, coords) => {
        element.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            pointerId: 43,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            buttons: 1,
            clientX: coords.x,
            clientY: coords.y,
          })
        );
      },
      { x: startX, y: startY }
    );

    expect(
      await movingCard.evaluate(
        (element) => getComputedStyle(element).touchAction
      )
    ).toBe("auto");
    await expect(page.getByTestId("drag-preview")).not.toBeVisible();

    // Clean up the still-open pen drag session.
    await movingCard.evaluate(
      (element, coords) => {
        element.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            cancelable: true,
            pointerId: 42,
            pointerType: "pen",
            isPrimary: true,
            button: 0,
            buttons: 0,
            clientX: coords.x,
            clientY: coords.y,
          })
        );
      },
      { x: startX, y: startY }
    );
  });

  test("keyboard move mode saves with arrow keys and Enter", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await moveButtonFor(page, moving.id).click();

    const moveMode = page.getByTestId("move-mode");
    await expect(moveMode).toBeVisible();
    await expect(moveMode).toBeFocused();

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");

    await expect(movingCard).toHaveAttribute("data-date", tuesday);
    await expect(movingCard).toHaveAttribute("data-time", "09:15");
    await expect(
      page.getByRole("status").filter({ hasText: /moved/i })
    ).toBeVisible();
    await expect(page.getByTestId("move-mode")).toHaveCount(0);
    await expect(movingCard).toBeFocused();
    await expect(page.locator("body")).not.toBeFocused();
  });

  test("Escape cancels keyboard move mode", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await moveButtonFor(page, moving.id).click();
    await expect(page.getByTestId("move-mode")).toBeVisible();

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");

    await expect(page.getByTestId("move-mode")).toHaveCount(0);
    await expect(page.getByTestId("calendar-view")).toBeVisible();
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
    await expect(moveButtonFor(page, moving.id)).toBeFocused();
  });

  test("touch tap places a lesson in move mode", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await moveButtonFor(page, moving.id).click();
    const moveMode = page.getByTestId("move-mode");
    await expect(moveMode).toBeVisible();

    const rangeStartMinutes = Number(
      await moveMode.getAttribute("data-range-start-minutes")
    );
    const pixelsPerMinute = Number(
      await moveMode.getAttribute("data-pixels-per-minute")
    );
    // Grid metadata y: the 14:00 row measured from the day column top, nudged
    // 5px past the hour line so the click lands on empty column space.
    const targetRowOffset = (14 * 60 - rangeStartMinutes) * pixelsPerMinute + 5;

    // The grid scrolls vertically; bring the 14:00 row into the viewport first.
    // Let the mount-time anchor settle passes finish before taking control of
    // the scroller position, so the deferred anchor cannot stomp this scroll.
    await page.waitForTimeout(150);
    await page
      .getByTestId("week-grid-scroll")
      .evaluate((element, offset) => {
        element.scrollTop = Math.max(0, offset - element.clientHeight / 2);
      }, targetRowOffset);

    const tuesdayColumn = page.locator(`[data-grid-day="${tuesday}"]`);
    const columnBox = await tuesdayColumn.boundingBox();
    if (!columnBox) {
      throw new Error(`Day column ${tuesday} has no bounding box`);
    }
    await page.mouse.click(
      columnBox.x + columnBox.width / 2,
      columnBox.y + targetRowOffset
    );

    await expect(movingCard).toHaveAttribute("data-date", tuesday);
    await expect(movingCard).toHaveAttribute("data-time", "14:00");
    await expect(
      page.getByRole("status").filter({ hasText: /moved/i })
    ).toBeVisible();
    await expect(page.getByTestId("move-mode")).toHaveCount(0);
    await expect(movingCard).toBeFocused();
    await expect(page.locator("body")).not.toBeFocused();
  });

  test("mobile tap-to-place stays on the selected day", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "16:00",
    });

    await page.goto(`/schedule?week=${fixture.weekStart}`);
    await page.getByRole("button", { name: "Calendar", exact: true }).click();

    // Today is outside the fixture week, so the first lesson day is the
    // initially selected mobile day.
    const visibleDay = page.locator("[data-grid-day]:visible");
    await expect(visibleDay).toHaveAttribute("data-grid-day", monday);
    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await moveButtonFor(page, moving.id).click();
    const moveMode = page.getByTestId("move-mode");
    await expect(moveMode).toBeVisible();

    const rangeStartMinutes = Number(
      await moveMode.getAttribute("data-range-start-minutes")
    );
    const pixelsPerMinute = Number(
      await moveMode.getAttribute("data-pixels-per-minute")
    );
    const targetRowOffset =
      (18 * 60 - rangeStartMinutes) * pixelsPerMinute + 5;

    // Let the mount-time anchor settle passes finish, then park the page
    // deterministically so the target row sits mid-viewport regardless of
    // where the initial content anchor parked it.
    await page.waitForTimeout(150);
    await page.evaluate((offset) => {
      const grid = document.querySelector<HTMLElement>(
        '[data-testid="week-grid-scroll"]'
      );
      if (!grid) throw new Error("week grid not found");
      const gridTop = grid.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, Math.max(0, gridTop + offset - 300));
    }, targetRowOffset);

    const columnBox = await visibleDay.boundingBox();
    if (!columnBox) {
      throw new Error(`Day column ${monday} has no bounding box`);
    }
    const clickY = columnBox.y + targetRowOffset;
    if (clickY < 80 || clickY > 824) {
      throw new Error(`Target row is outside the tap range: ${clickY}`);
    }
    await page.mouse.click(
      columnBox.x + columnBox.width / 2,
      clickY
    );

    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "18:00");
    await expect(
      page.getByRole("status").filter({ hasText: /moved/i })
    ).toBeVisible();
    await expect(moveMode).toHaveCount(0);
  });

  test("keyboard move onto an overlap asks before saving", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    await createFixtureLesson(page, fixture, { date: tuesday, time: "09:00" });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await moveButtonFor(page, moving.id).click();
    await expect(page.getByTestId("move-mode")).toBeVisible();

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");

    await expect(overlapDialog(page)).toBeVisible();
    await overlapDialog(page)
      .getByRole("button", { name: "Pick another time" })
      .click();
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("confirming an overlapping drop saves the move", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    await createFixtureLesson(page, fixture, { date: monday, time: "10:00" });

    await gotoSchedule(page, fixture.weekStart);
    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await dragLessonTo(page, moving.id, monday, "10:00");
    await overlapDialog(page)
      .getByRole("button", { name: "Schedule anyway" })
      .click();

    await expect(
      page.getByRole("status").filter({ hasText: "Lesson moved" })
    ).toBeVisible();
    await expect(movingCard).toHaveAttribute("data-time", "10:00");
  });

  test("a cancelled lesson frees its time for a drop", async ({ page }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    const cancelled = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "10:00",
    });
    const mark = await page.request.put(
      `/api/schedule/lessons/${cancelled.id}/attendance`,
      { data: { status: "teacher_cancel", notifyFamily: false } }
    );
    expect(mark.ok()).toBe(true);

    const response = await page.request.put(
      `/api/schedule/lessons/${moving.id}`,
      {
        data: {
          date: monday,
          time: "10:00",
          durationMinutes: 30,
          conflictPolicy: "block",
        },
      }
    );
    expect(response.status()).toBe(200);
  });

  test("move mode keeps keyboard control after clicking a lesson card", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await moveButtonFor(page, moving.id).click();
    const moveMode = page.getByTestId("move-mode");
    await expect(moveMode).toBeVisible();
    await expect(moveMode).toBeFocused();
    await expect(page.getByTestId("drag-preview")).toHaveAttribute(
      "data-target-date",
      monday
    );

    // The card takes focus, but a tap must not open the modal or drop move mode.
    await movingCard.click();
    await expect(page.getByText("Reschedule", { exact: true })).toHaveCount(0);
    await expect(moveMode).toBeVisible();

    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("drag-preview")).toHaveAttribute(
      "data-target-date",
      tuesday
    );

    await page.keyboard.press("Escape");
    await expect(moveMode).toHaveCount(0);
    await expect(page.getByTestId("calendar-view")).toBeVisible();
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("move mode keeps keyboard control after clicking an event link", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    const { event } = await createFixtureEvent(page, fixture, {
      date: monday,
      time: "10:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const eventLink = page.locator(
      `[data-grid-card-kind="event"][data-grid-card-id="${event.id}"]`
    );
    await expect(eventLink).toBeVisible();

    await moveButtonFor(page, moving.id).click();
    const moveMode = page.getByTestId("move-mode");
    await expect(moveMode).toBeVisible();
    await expect(page.getByTestId("drag-preview")).toHaveAttribute(
      "data-target-date",
      monday
    );

    // The link takes focus, but must not navigate or drop move mode.
    await eventLink.click();
    expect(new URL(page.url()).pathname).toBe("/schedule");
    await expect(moveMode).toBeVisible();

    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("drag-preview")).toHaveAttribute(
      "data-target-date",
      tuesday
    );

    await page.keyboard.press("Escape");
    await expect(moveMode).toHaveCount(0);
    await expect(page.getByTestId("calendar-view")).toBeVisible();
  });

  test("move mode keeps keyboard control after tabbing to a card", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await moveButtonFor(page, moving.id).click();
    const moveMode = page.getByTestId("move-mode");
    await expect(moveMode).toBeVisible();
    await expect(moveMode).toBeFocused();
    await expect(page.getByTestId("drag-preview")).toHaveAttribute(
      "data-target-date",
      monday
    );

    // Tab steps focus into a descendant card; the grid must keep control.
    await page.keyboard.press("Tab");
    await expect(moveMode).toBeFocused();

    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("drag-preview")).toHaveAttribute(
      "data-target-date",
      tuesday
    );

    await page.keyboard.press("Escape");
    await expect(moveMode).toHaveCount(0);
    await expect(page.getByTestId("calendar-view")).toBeVisible();
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("leaving move mode with Shift+Tab cancels the armed mode", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const moving = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const movingCard = page.locator(`[data-lesson-id="${moving.id}"]`);
    await expect(movingCard).toBeVisible();

    await moveButtonFor(page, moving.id).click();
    const moveMode = page.getByTestId("move-mode");
    await expect(moveMode).toBeVisible();
    await expect(moveMode).toBeFocused();

    await page.keyboard.press("Shift+Tab");

    await expect(page.getByTestId("move-mode")).toHaveCount(0);
    await expect(movingCard).toHaveAttribute("data-date", monday);
    await expect(movingCard).toHaveAttribute("data-time", "09:00");
  });

  test("an attendance-marked lesson cannot be dragged but keeps Move mode", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const marked = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "09:00",
    });
    const unmarked = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "11:00",
    });

    const markResponse = await page.request.put(
      `/api/schedule/lessons/${marked.id}/attendance`,
      { data: { status: "attended" } }
    );
    expect(markResponse.status()).toBe(200);

    await gotoSchedule(page, fixture.weekStart);

    const markedCard = page.locator(`[data-lesson-id="${marked.id}"]`).first();
    await expect(markedCard).toBeVisible();
    await expect(markedCard).toHaveAttribute("data-date", monday);
    await expect(markedCard).toHaveAttribute("data-time", "09:00");
    await expect(
      markedCard.getByText("Attended", { exact: true })
    ).toBeVisible();

    // Both cards keep a Move control; attendance only blocks pointer drags.
    await expect(moveButtonFor(page, marked.id)).toHaveCount(1);
    await expect(moveButtonFor(page, unmarked.id)).toHaveCount(1);

    // Reschedule stays available once attendance is recorded.
    await markedCard.click();
    const modal = page.getByRole("dialog", { name: fixture.studentName });
    await expect(
      modal.getByText("Reschedule", { exact: true })
    ).toBeVisible();
    await modal.getByRole("button", { name: "Close lesson", exact: true }).click();

    // Marked lessons can still move through keyboard/touch Move mode.
    const markedMove = moveButtonFor(page, marked.id);
    await markedMove.click();
    await expect(page.getByTestId("move-mode")).toBeVisible();
    const banner = page.getByTestId("move-banner");
    await expect(banner).toContainText(`Moving ${fixture.studentName}`);
    await banner.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByTestId("move-mode")).toHaveCount(0);
    await expect(markedMove).toBeFocused();

    let putCount = 0;
    const countPut = (request: import("@playwright/test").Request) => {
      if (
        request.method() === "PUT" &&
        new URL(request.url()).pathname === `/api/schedule/lessons/${marked.id}`
      ) {
        putCount += 1;
      }
    };
    page.on("request", countPut);
    try {
      await dragLessonWithoutPreview(page, marked.id, monday, "10:00", {
        release: false,
      });
      // Hold the button down so a delayed preview would have time to render.
      await page.waitForTimeout(300);
      // Marked lessons never enter drag mode, so no preview is rendered.
      await expect(page.getByTestId("drag-preview")).toHaveCount(0);
    } finally {
      await page.mouse.up();
      await page.waitForTimeout(300);
      page.off("request", countPut);
    }

    expect(putCount).toBe(0);
    await expect(markedCard).toHaveAttribute("data-date", monday);
    await expect(markedCard).toHaveAttribute("data-time", "09:00");
    await expect(
      page.getByRole("status").filter({ hasText: /moved/i })
    ).toHaveCount(0);
  });

  test("lesson modal has dialog semantics, traps focus, and guards dirty notes", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const lesson = await createFixtureLesson(page, fixture, {
      date: monday,
      time: "10:00",
    });

    await gotoSchedule(page, fixture.weekStart);

    const card = page.locator(`[data-lesson-id="${lesson.id}"]`).first();
    await expect(card).toBeVisible();
    await card.click();

    const dialog = page.getByRole("dialog", { name: fixture.studentName });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("heading", { name: fixture.studentName })
    ).toBeFocused();

    // Shift+Tab from the title wraps to the last control inside the dialog.
    await page.keyboard.press("Shift+Tab");
    expect(
      await dialog.evaluate(
        (element) => element.contains(document.activeElement)
      )
    ).toBe(true);

    // Escape closes an untouched modal and returns focus to the card.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(card).toBeFocused();

    // A changed note makes Escape ask before discarding.
    await card.click();
    await expect(dialog).toBeVisible();
    await dialog
      .getByPlaceholder("Shown in the family portal: practice this week…")
      .fill("Draft practice note");
    await page.keyboard.press("Escape");

    const prompt = page.getByRole("alertdialog", {
      name: "Discard changes?",
    });
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "Keep editing" }).click();
    await expect(dialog).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card).toBeFocused();
  });

  test("dragging a recurring lesson moves only that occurrence", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const tuesday = addDaysForTest(fixture.weekStart, 2);
    const followingMonday = addDaysForTest(monday, 7);
    await createFixtureSlot(page, fixture, {
      dayOfWeek: 1,
      startTime: "09:00",
      startDate: monday,
      endDate: followingMonday,
    });

    await gotoSchedule(page, fixture.weekStart);
    await expect(page.getByTestId("calendar-view")).toBeVisible();

    const mondayDay = page.locator(`[data-grid-day="${monday}"]`);
    const originalOccurrence = mondayDay
      .locator('[data-grid-card-kind="lesson"]')
      .filter({ hasText: fixture.studentName });
    await expect(originalOccurrence).toHaveCount(1);
    await expect(originalOccurrence).toHaveAttribute("data-time", "09:00");
    const lessonId = await originalOccurrence.getAttribute("data-lesson-id");
    if (!lessonId) {
      throw new Error("Recurring lesson card has no data-lesson-id");
    }

    // Reload only after the move is persisted; a reload during the PUT would
    // let materialization recreate the original Monday occurrence.
    const moveResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname ===
          `/api/schedule/lessons/${lessonId}`
    );
    await dragLessonTo(page, lessonId, tuesday, "10:30");
    expect((await moveResponse).status()).toBe(200);

    await page.reload();
    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    await page.waitForFunction(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="week-grid-scroll"]'
      );
      return scroller?.dataset.scrollReady === "true";
    });
    await expect(page.getByTestId("calendar-view")).toBeVisible();

    const movedCard = page.locator(`[data-lesson-id="${lessonId}"]`).first();
    await expect(movedCard).toHaveAttribute("data-date", tuesday);
    await expect(movedCard).toHaveAttribute("data-time", "10:30");
    const [, fromMonth, fromDay] = monday.split("-").map(Number);
    await expect(movedCard.getByTestId("lesson-card-moved-from")).toHaveText(
      `↪ ${fromMonth}/${fromDay}`
    );
    const timeFits = await movedCard
      .getByTestId("lesson-card-time")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(timeFits, "lesson time line must not truncate").toBe(true);
    await expect(
      page
        .locator(`[data-grid-day="${monday}"]`)
        .locator('[data-grid-card-kind="lesson"]')
        .filter({ hasText: fixture.studentName })
    ).toHaveCount(0);

    // The slot plan is untouched: the following Monday still has its regular
    // 09:00 occurrence, with its own lesson id, while only this occurrence
    // carries the moved-from marker.
    await page.getByRole("link", { name: "Next week" }).click();
    await page.waitForURL(
      (url) =>
        url.searchParams.get("week") ===
        addDaysForTest(fixture.weekStart, 7)
    );

    const followingOccurrence = page
      .locator(`[data-grid-day="${followingMonday}"]`)
      .locator('[data-grid-card-kind="lesson"]')
      .filter({ hasText: fixture.studentName });
    await expect(followingOccurrence).toHaveCount(1);
    await expect(followingOccurrence).toHaveAttribute("data-time", "09:00");
    expect(await followingOccurrence.getAttribute("data-lesson-id")).not.toBe(
      lessonId
    );
    await expect(followingOccurrence).not.toContainText(/moved from/i);
  });

  test("moving a lesson then marking it attended keeps both chips apart", async ({
    page,
  }) => {
    const fixture = await createScheduleFixture(page);
    const monday = addDaysForTest(fixture.weekStart, 1);
    const wednesday = addDaysForTest(fixture.weekStart, 3);
    await createFixtureSlot(page, fixture, {
      dayOfWeek: 1,
      startTime: "09:00",
      startDate: monday,
      endDate: addDaysForTest(monday, 7),
    });

    await gotoSchedule(page, fixture.weekStart);
    await expect(page.getByTestId("calendar-view")).toBeVisible();

    const occurrence = page
      .locator(`[data-grid-day="${monday}"]`)
      .locator('[data-grid-card-kind="lesson"]')
      .filter({ hasText: fixture.studentName });
    await expect(occurrence).toHaveCount(1);
    const lessonId = await occurrence.getAttribute("data-lesson-id");
    if (!lessonId) {
      throw new Error("Recurring lesson card has no data-lesson-id");
    }

    // Move before marking: the server refuses to move an already-marked
    // lesson, so this order is the only one a teacher can actually perform.
    const moveResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname ===
          `/api/schedule/lessons/${lessonId}`
    );
    await dragLessonTo(page, lessonId, wednesday, "09:00");
    expect((await moveResponse).status()).toBe(200);

    const attendance = await page.request.put(
      `/api/schedule/lessons/${lessonId}/attendance`,
      { data: { status: "attended" } }
    );
    expect(attendance.status(), await attendance.text()).toBe(200);

    await page.reload();
    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    await page.waitForFunction(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="week-grid-scroll"]'
      );
      return scroller?.dataset.scrollReady === "true";
    });

    const card = page.locator(`[data-lesson-id="${lessonId}"]`).first();
    await expect(card).toHaveAttribute("data-date", wednesday);
    await expect(card).toHaveAttribute("data-time", "09:00");

    const [, fromMonth, fromDay] = monday.split("-").map(Number);
    const movedChip = card.getByTestId("lesson-card-moved-from");
    await expect(movedChip).toHaveText(`↪ ${fromMonth}/${fromDay}`);

    // A 30-minute card has no room for the corner badge, so the status sits
    // inline in the name row. It must not collide with the origin chip.
    const statusChip = card.getByTestId("lesson-card-status");
    await expect(statusChip).toHaveText("Attended");
    const movedBox = await movedChip.boundingBox();
    const statusBox = await statusChip.boundingBox();
    expect(movedBox).not.toBeNull();
    expect(statusBox).not.toBeNull();
    const overlaps =
      movedBox!.x < statusBox!.x + statusBox!.width &&
      statusBox!.x < movedBox!.x + movedBox!.width &&
      movedBox!.y < statusBox!.y + statusBox!.height &&
      statusBox!.y < movedBox!.y + movedBox!.height;
    expect(overlaps, "origin chip and status chip must not overlap").toBe(false);

    const timeFits = await card
      .getByTestId("lesson-card-time")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(timeFits, "lesson time line must not truncate").toBe(true);
  });
});
