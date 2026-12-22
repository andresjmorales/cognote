import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  recordTokenLookupFailure,
  rejectIfTokenLookupsBlocked,
} from "@/lib/server/token-guard";
import { getPolicy } from "@/lib/server/scheduling";
import { addDays, toLocalDateString } from "@/lib/schedule";
import { readJsonObject } from "@/lib/server/http";
import { parseBody, practiceLogCreateSchema } from "@/lib/server/api-schemas";
import { PRACTICE_LOG_BACKDATE_DAYS, PRACTICE_LOG_DAILY_LIMIT } from "@/lib/practice-log";

/** Family portal: log practice done away from the app. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const blocked = rejectIfTokenLookupsBlocked(req);
  if (blocked) return blocked;

  const { token } = await params;
  const supabase = createServiceClient();
  const { data: guardian } = await supabase
    .from("guardians")
    .select("id, teacher_id, students ( id )")
    .eq("portal_token", token)
    .single();
  if (!guardian) {
    recordTokenLookupFailure(req);
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const parsed = parseBody(practiceLogCreateSchema, await readJsonObject(req));
  if (!parsed.ok) return parsed.response;
  const { studentId, date, minutes, note } = parsed.data;

  const policy = await getPolicy(supabase, guardian.teacher_id);
  const students = (guardian.students ?? []) as { id: string }[];
  if (!policy.practice_log_enabled || !students.some((s) => s.id === studentId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const today = toLocalDateString(new Date(), policy.timezone);
  if (date > today || date < addDays(today, -PRACTICE_LOG_BACKDATE_DAYS)) {
    return NextResponse.json(
      { error: `Pick a day in the last ${PRACTICE_LOG_BACKDATE_DAYS} days` },
      { status: 400 }
    );
  }

  const { count, error: countError } = await supabase
    .from("practice_logs")
    .select("id", { count: "exact", head: true })
    .eq("student_id", studentId)
    .eq("practiced_on", date);
  if (countError) {
    return NextResponse.json({ error: countError.message }, { status: 500 });
  }
  if ((count ?? 0) >= PRACTICE_LOG_DAILY_LIMIT) {
    return NextResponse.json(
      { error: "That day already has plenty of entries" },
      { status: 400 }
    );
  }

  const { error } = await supabase.from("practice_logs").insert({
    teacher_id: guardian.teacher_id,
    student_id: studentId,
    practiced_on: date,
    minutes,
    note: note ?? "",
  });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
