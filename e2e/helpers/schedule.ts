import type { APIResponse, Page } from "@playwright/test";
import {
  addDays,
  startOfWeek,
  toLocalDateString,
  zonedTimeToUtc,
} from "../../lib/schedule";

export interface ScheduleFixture {
  weekStart: string;
  timezone: string;
  studentId: string;
  studentName: string;
  lessonIds: string[];
  eventIds: string[];
  slotIds: string[];
}

const fixturesByPage = new WeakMap<Page, ScheduleFixture[]>();

export interface FixtureLesson {
  id: string;
  student_id: string;
  lesson_date: string;
  starts_at: string;
  duration_minutes: number;
}

export interface FixtureEventResponse {
  event: {
    id: string;
    title: string;
    startsAt: string;
    endsAt: string | null;
  };
}

async function jsonResponse<T>(
  response: APIResponse,
  expectedStatus: number
): Promise<T> {
  if (response.status() !== expectedStatus) {
    throw new Error(
      `Expected HTTP ${expectedStatus}, got ${response.status()}: ${await response.text()}`
    );
  }
  return (await response.json()) as T;
}

export async function createScheduleFixture(
  page: Page
): Promise<ScheduleFixture> {
  const policyResponse = await page.request.get("/api/settings/policy");
  const policy = await jsonResponse<{ timezone: string }>(policyResponse, 200);
  const today = toLocalDateString(new Date(), policy.timezone);
  const weekStart = addDays(startOfWeek(today), 56);
  const studentName = `Schedule E2E ${Date.now()} ${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  const studentResponse = await page.request.post("/api/students", {
    data: { name: studentName },
  });
  const student = await jsonResponse<{ id: string; name: string }>(
    studentResponse,
    201
  );

  const fixture: ScheduleFixture = {
    weekStart,
    timezone: policy.timezone,
    studentId: student.id,
    studentName: student.name,
    lessonIds: [],
    eventIds: [],
    slotIds: [],
  };
  const fixtures = fixturesByPage.get(page) ?? [];
  fixtures.push(fixture);
  fixturesByPage.set(page, fixtures);
  return fixture;
}

export async function createFixtureLesson(
  page: Page,
  fixture: ScheduleFixture,
  input: { date: string; time: string; durationMinutes?: number }
): Promise<FixtureLesson> {
  const response = await page.request.post("/api/schedule/lessons", {
    data: {
      studentId: fixture.studentId,
      date: input.date,
      time: input.time,
      durationMinutes: input.durationMinutes ?? 30,
    },
  });
  const lesson = await jsonResponse<FixtureLesson>(response, 200);
  fixture.lessonIds.push(lesson.id);
  return lesson;
}

export interface FixtureSlot {
  id: string;
  student_id: string;
  day_of_week: number;
  start_time: string;
  duration_minutes: number;
  start_date: string;
  end_date: string | null;
}

export async function createFixtureSlot(
  page: Page,
  fixture: ScheduleFixture,
  input: {
    dayOfWeek: number;
    startTime: string;
    startDate: string;
    endDate?: string;
  }
): Promise<FixtureSlot> {
  const response = await page.request.post("/api/schedule/slots", {
    data: {
      studentId: fixture.studentId,
      dayOfWeek: input.dayOfWeek,
      startTime: input.startTime,
      durationMinutes: 30,
      startDate: input.startDate,
      endDate: input.endDate,
    },
  });
  const slot = await jsonResponse<FixtureSlot>(response, 200);
  fixture.slotIds.push(slot.id);
  return slot;
}

export async function createFixtureEvent(
  page: Page,
  fixture: ScheduleFixture,
  input: {
    date: string;
    time: string;
    durationMinutes?: number | null;
    title?: string;
  }
): Promise<FixtureEventResponse> {
  const startsAt = zonedTimeToUtc(input.date, input.time, fixture.timezone);
  const durationMinutes =
    input.durationMinutes === undefined ? 60 : input.durationMinutes;
  const endsAt =
    durationMinutes === null
      ? null
      : new Date(startsAt.getTime() + durationMinutes * 60_000).toISOString();

  const response = await page.request.post("/api/events", {
    data: {
      title: input.title ?? `Schedule E2E event ${Date.now()}`,
      startsAt: startsAt.toISOString(),
      endsAt,
    },
  });
  const result = await jsonResponse<FixtureEventResponse>(response, 201);
  fixture.eventIds.push(result.event.id);
  return result;
}

async function deleteFixtureResource(
  page: Page,
  path: string
): Promise<void> {
  const response = await page.request.delete(path);
  if (response.ok() || response.status() === 404) return;
  throw new Error(
    `Fixture cleanup failed for ${path}: HTTP ${response.status()} ${await response.text()}`
  );
}

export async function cleanupScheduleFixtures(page: Page): Promise<void> {
  const fixtures = fixturesByPage.get(page);
  if (!fixtures) return;

  for (const fixture of fixtures) {
    while (fixture.eventIds.length > 0) {
      await deleteFixtureResource(page, `/api/events/${fixture.eventIds[0]}`);
      fixture.eventIds.shift();
    }
  }
  for (const fixture of fixtures) {
    while (fixture.slotIds.length > 0) {
      await deleteFixtureResource(
        page,
        `/api/schedule/slots/${fixture.slotIds[0]}`
      );
      fixture.slotIds.shift();
    }
  }
  for (const fixture of fixtures) {
    while (fixture.lessonIds.length > 0) {
      await deleteFixtureResource(
        page,
        `/api/schedule/lessons/${fixture.lessonIds[0]}`
      );
      fixture.lessonIds.shift();
    }
  }
  while (fixtures.length > 0) {
    await deleteFixtureResource(page, `/api/students/${fixtures[0].studentId}`);
    fixtures.shift();
  }

  fixturesByPage.delete(page);
}
