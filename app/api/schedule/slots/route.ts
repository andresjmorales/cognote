import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { materializeLessons, getPolicy } from "@/lib/server/scheduling";
import { addDays, isDateString, toLocalDateString } from "@/lib/schedule";
import { parseConflictPolicy } from "@/lib/schedule-overlap";
import { slotOverlapResponse } from "@/lib/server/schedule-conflicts";
import { readJsonObject } from "@/lib/server/http";

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const user = await getSessionUser(supabase);

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await readJsonObject(req);
  const conflictPolicy = parseConflictPolicy(body.conflictPolicy);
  if (conflictPolicy === null) {
    return NextResponse.json({ error: "Invalid conflictPolicy" }, { status: 400 });
  }
  const dayOfWeek = Number(body.dayOfWeek);
  if (
    !body.studentId ||
    !Number.isInteger(dayOfWeek) ||
    dayOfWeek < 0 ||
    dayOfWeek > 6 ||
    !/^\d{2}:\d{2}$/.test(body.startTime ?? "")
  ) {
    return NextResponse.json(
      { error: "studentId, dayOfWeek (0-6) and startTime (HH:mm) are required" },
      { status: 400 }
    );
  }

  // The slot's student must belong to this teacher.
  const { data: student } = await supabase
    .from("students")
    .select("id")
    .eq("id", body.studentId)
    .eq("teacher_id", user.id)
    .single();
  if (!student) {
    return NextResponse.json({ error: "Student not found" }, { status: 404 });
  }

  if (
    (body.startDate && !isDateString(body.startDate)) ||
    (body.endDate && !isDateString(body.endDate))
  ) {
    return NextResponse.json(
      { error: "startDate and endDate must be YYYY-MM-DD" },
      { status: 400 }
    );
  }

  const policy = await getPolicy(supabase, user.id);
  const today = toLocalDateString(new Date(), policy.timezone);
  const startDate: string = body.startDate || today;
  if (body.endDate && body.endDate < startDate) {
    return NextResponse.json(
      { error: "End date can't be before the start date" },
      { status: 400 }
    );
  }

  const durationMinutes = Number(body.durationMinutes) || 30;

  if (conflictPolicy === "block") {
    const blocked = await slotOverlapResponse(supabase, user.id, {
      slot: {
        id: "",
        teacher_id: user.id,
        student_id: body.studentId,
        day_of_week: dayOfWeek,
        start_time: body.startTime,
        duration_minutes: durationMinutes,
        start_date: startDate,
        end_date: body.endDate || null,
        active: true,
      },
      timeZone: policy.timezone,
      today,
    });
    if (blocked) return blocked;
  }

  const { data: slot, error } = await supabase
    .from("lesson_slots")
    .insert({
      teacher_id: user.id,
      student_id: body.studentId,
      day_of_week: dayOfWeek,
      start_time: body.startTime,
      duration_minutes: durationMinutes,
      // Explicit local date — the DB default CURRENT_DATE is the *UTC* date,
      // which is already tomorrow during US evenings, silently skipping a
      // same-day slot's first occurrence.
      start_date: startDate,
      end_date: body.endDate || null,
      rate_cents:
        body.rateCents === null || body.rateCents === undefined || body.rateCents === ""
          ? null
          : Math.max(0, Math.round(Number(body.rateCents))),
      is_home_visit: Boolean(body.isHomeVisit),
    })
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Materialize the standard horizon right away so the new slot shows up
  await materializeLessons(supabase, user.id, today, addDays(today, 56));

  return NextResponse.json(slot);
}
