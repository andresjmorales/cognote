import { formatCalendarDate } from "@/lib/billing";

/** A stretch of days the studio is closed, both ends included. */
export interface StudioClosure {
  id: string;
  title: string;
  start_date: string;
  end_date: string;
}

type ClosedDates = Pick<StudioClosure, "start_date" | "end_date">;

/** Whether a "YYYY-MM-DD" local date falls in any closure. */
export function isClosedOn(date: string, closures: ClosedDates[]): boolean {
  return closures.some((c) => c.start_date <= date && date <= c.end_date);
}

/** Closures touching [from, to], both ends included. */
export function closuresBetween<T extends ClosedDates>(
  closures: T[],
  from: string,
  to: string
): T[] {
  return closures.filter((c) => c.start_date <= to && c.end_date >= from);
}

/** "Dec 22, 2026" or "Dec 22, 2026 – Jan 2, 2027". */
export function formatClosureDates(closure: ClosedDates): string {
  const start = formatCalendarDate(closure.start_date);
  return closure.start_date === closure.end_date
    ? start
    : `${start} – ${formatCalendarDate(closure.end_date)}`;
}
