import { addDays } from "@/lib/schedule";

/** How far back a family can log practice. */
export const PRACTICE_LOG_BACKDATE_DAYS = 14;
/** Entries per student per day; more than anyone needs, and a cap on abuse. */
export const PRACTICE_LOG_DAILY_LIMIT = 10;

export interface PracticeLogEntry {
  id: string;
  practiced_on: string;
  minutes: number;
  note: string;
}

/** Minutes and distinct days logged in the `days` days ending today. */
export function practiceLogTotals(
  entries: Pick<PracticeLogEntry, "practiced_on" | "minutes">[],
  today: string,
  days = 7
): { minutes: number; days: number } {
  const from = addDays(today, -(days - 1));
  const recent = entries.filter(
    (e) => e.practiced_on >= from && e.practiced_on <= today
  );
  return {
    minutes: recent.reduce((sum, e) => sum + e.minutes, 0),
    days: new Set(recent.map((e) => e.practiced_on)).size,
  };
}

/** 95 → "1 h 35 min" */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h && `${h} h`, (m || !h) && `${m} min`].filter(Boolean).join(" ");
}
