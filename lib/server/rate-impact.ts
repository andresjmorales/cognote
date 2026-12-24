import type { SupabaseClient } from "@supabase/supabase-js";
import type { InvoiceItemDraft } from "@/lib/billing";
import {
  createRateBook,
  withProposedRates,
  type ProposedRates,
  type RateBook,
  type RateImpactLesson,
} from "@/lib/rate-history";
import { addDays, oneToOne, type StudioPolicy } from "@/lib/schedule";
import {
  deriveItems,
  getInvoicedLessonIds,
  LESSON_ROW_SELECT,
  type DerivePeriodOptions,
  type LessonRow,
} from "@/lib/server/billing";
import { loadCreditInputs } from "@/lib/server/credits";
import { fetchAllRows } from "@/lib/server/fetch-all";
import { loadRateChanges } from "@/lib/server/rate-changes";

const BEFORE_ANY_LESSON = "0001-01-01";
const ALREADY_FIXED = ["sent", "paid"] as const;

interface Charge {
  cents: number | null;
}

function chargesByLesson(items: InvoiceItemDraft[]): Map<string, Charge> {
  const charges = new Map<string, Charge>();
  for (const item of items) {
    const soFar = charges.get(item.lessonId);
    const cents = item.missingRate ? null : item.amountCents;
    charges.set(item.lessonId, {
      cents:
        soFar?.cents == null && cents == null
          ? null
          : (soFar?.cents ?? 0) + (cents ?? 0),
    });
  }
  return charges;
}

/**
 * Past lessons a new rate would reprice if it were backdated, with their price
 * before and after. Lessons on a sent or paid invoice are settled and never
 * listed; lessons whose price would stay the same are left out too.
 */
export async function loadRateImpact(
  supabase: SupabaseClient,
  args: {
    teacherId: string;
    policy: StudioPolicy;
    proposed: ProposedRates;
    /** YYYY-MM-DD, studio-local. Only earlier lessons count. */
    today: string;
  }
): Promise<RateImpactLesson[]> {
  const { teacherId, policy, proposed, today } = args;
  const [rows, changes, credits, fixed, fixedTravel, live] = await Promise.all([
    fetchAllRows<LessonRow>(() => {
      const query = supabase
        .from("lessons")
        .select(LESSON_ROW_SELECT)
        .eq("teacher_id", teacherId)
        .lte("lesson_date", addDays(today, -1));
      return proposed.studentId ? query.eq("student_id", proposed.studentId) : query;
    }),
    loadRateChanges(supabase, teacherId),
    loadCreditInputs(supabase, teacherId),
    getInvoicedLessonIds(supabase, teacherId, { statuses: [...ALREADY_FIXED] }),
    getInvoicedLessonIds(supabase, teacherId, {
      statuses: [...ALREADY_FIXED],
      kind: "travel",
    }),
    getInvoicedLessonIds(supabase, teacherId),
  ]);

  const now = createRateBook(changes);
  const after = createRateBook(
    withProposedRates(changes, proposed, BEFORE_ANY_LESSON)
  );
  const options: DerivePeriodOptions = {
    excludeLessonIds: fixed,
    travelInvoicedLessonIds: fixedTravel,
    credits,
  };

  const billable: LessonRow[] = [];
  // Not billable yet, priced as they would be once marked and given a family.
  const waiting: LessonRow[] = [];
  for (const row of rows) {
    const student = oneToOne(row.students);
    if (!student) continue;
    const attendance = oneToOne(row.attendance);
    if (attendance && student.guardian_id) {
      billable.push(row);
      continue;
    }
    if (
      !attendance &&
      student.archived_at &&
      Date.parse(row.starts_at) > Date.parse(student.archived_at)
    ) {
      continue;
    }
    waiting.push({
      ...row,
      students: { ...student, guardian_id: student.guardian_id ?? "none" },
      attendance: attendance ?? { status: "attended", notice_at: null },
    });
  }

  const compare = (
    lessons: LessonRow[],
    state: (lessonId: string) => RateImpactLesson["state"]
  ): RateImpactLesson[] => {
    const price = (book: RateBook) =>
      chargesByLesson(deriveItems(lessons, book, policy, options).items);
    const beforeById = price(now);
    const afterById = price(after);
    return lessons.flatMap((row) => {
      const beforeCents = beforeById.get(row.id)?.cents ?? null;
      const afterCents = afterById.get(row.id)?.cents ?? null;
      if (beforeCents === afterCents) return [];
      return [
        {
          lessonId: row.id,
          studentName: oneToOne(row.students)?.name ?? "",
          lessonDate: row.lesson_date,
          state: state(row.id),
          beforeCents,
          afterCents,
        },
      ];
    });
  };

  return [
    ...compare(billable, (id) => (live.has(id) ? "draft" : "ready")),
    ...compare(waiting, () => "waiting"),
  ].sort((a, b) =>
    a.lessonDate < b.lessonDate ? -1 : a.lessonDate > b.lessonDate ? 1 : 0
  );
}
