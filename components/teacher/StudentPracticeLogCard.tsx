import { Card } from "@/components/ui/card";
import { addDays, formatShortDate } from "@/lib/schedule";
import {
  formatMinutes,
  practiceLogTotals,
  type PracticeLogEntry,
} from "@/lib/practice-log";

/** What the family has logged on their portal. */
export function StudentPracticeLogCard({
  entries,
  today,
}: {
  entries: PracticeLogEntry[];
  today: string;
}) {
  const thisWeek = practiceLogTotals(entries, today);
  const lastWeek = practiceLogTotals(entries, addDays(today, -7));

  return (
    <Card padding="sm" className="mb-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-semibold">Practice log</h2>
        <p className="text-sm text-muted">
          Last 7 days: {formatMinutes(thisWeek.minutes)} on {thisWeek.days} day
          {thisWeek.days === 1 ? "" : "s"} · 7 before:{" "}
          {formatMinutes(lastWeek.minutes)}
        </p>
      </div>
      {entries.length === 0 ? (
        <p className="text-sm text-muted mt-2">
          Nothing logged in the last four weeks. Families add practice from their
          portal.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-border max-h-64 overflow-y-auto">
          {entries.map((entry) => (
            <li key={entry.id} className="py-2 text-sm break-words">
              {formatShortDate(`${entry.practiced_on}T12:00:00Z`, "UTC")} ·{" "}
              {formatMinutes(entry.minutes)}
              {entry.note && (
                <span className="text-muted"> · {entry.note}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
