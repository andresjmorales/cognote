import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  recordTokenLookupFailure,
  rejectIfTokenLookupsBlocked,
} from "@/lib/server/token-guard";
import { getPolicy } from "@/lib/server/scheduling";
import { createTeacherNotification } from "@/lib/server/notifications";
import {
  formatLessonDate,
  formatLessonTime,
  oneToOne,
  startOfWeek,
  toLocalDateString,
} from "@/lib/schedule";
import { requestOrigin, readJsonObject } from "@/lib/server/http";
import { moveRequestCreateSchema, parseBody } from "@/lib/server/api-schemas";

/** Family portal: ask the teacher to move an upcoming lesson. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string; id: string }> }
) {
  const blocked = rejectIfTokenLookupsBlocked(req);
  if (blocked) return blocked;

  const { token, id: lessonId } = await params;
  const supabase = createServiceClient();

  const { data: guardian } = await supabase
    .from("guardians")
    .select("id, teacher_id, students ( id, name )")
    .eq("portal_token", token)
    .single();
  if (!guardian) {
    recordTokenLookupFailure(req);
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const parsed = parseBody(moveRequestCreateSchema, await readJsonObject(req));
  if (!parsed.ok) return parsed.response;

  const students = (guardian.students ?? []) as { id: string; name: string }[];
  const [policy, { data: lesson }] = await Promise.all([
    getPolicy(supabase, guardian.teacher_id),
    supabase
      .from("lessons")
      .select("id, student_id, starts_at, attendance!lesson_id ( status )")
      .eq("id", lessonId)
      .eq("teacher_id", guardian.teacher_id)
      .maybeSingle(),
  ]);

  const student = students.find((s) => s.id === lesson?.student_id);
  if (!lesson || !student || !policy.reschedule_requests_enabled) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (
    new Date(lesson.starts_at).getTime() <= Date.now() ||
    oneToOne(lesson.attendance as { status: string }[] | null)
  ) {
    return NextResponse.json(
      { error: "Only upcoming lessons can be moved" },
      { status: 400 }
    );
  }

  const { error } = await supabase.from("reschedule_requests").insert({
    teacher_id: guardian.teacher_id,
    lesson_id: lessonId,
    guardian_id: guardian.id,
    message: parsed.data.message,
  });
  if (error) {
    // One open request per lesson.
    if (error.code === "23505") {
      return NextResponse.json(
        { error: "You already asked to move this lesson" },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const { timezone } = policy;
  await createTeacherNotification(supabase, {
    teacherId: guardian.teacher_id,
    type: "reschedule_request",
    title: `Request to move ${student.name}'s lesson`,
    body: `${formatLessonDate(lesson.starts_at, timezone, "long")} at ${formatLessonTime(lesson.starts_at, timezone)}\nTimes that work: ${parsed.data.message}`,
    href: `/schedule?week=${startOfWeek(toLocalDateString(new Date(lesson.starts_at), timezone))}`,
    origin: requestOrigin(req),
    policy,
  });

  return NextResponse.json({ ok: true });
}
