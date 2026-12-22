import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/server/fetch-all";

interface SessionRow {
  id: string;
  started_at: string;
  total_correct: number;
  total_questions: number;
  student_plans?: unknown;
}

interface AttemptRow {
  id: string;
  note_displayed: string;
  is_correct: boolean;
  response_time_ms: number | null;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: studentId } = await params;
  const supabase = await createClient();
  const user = await getSessionUser(supabase);

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Verify student belongs to teacher
  const { data: student } = await supabase
    .from("students")
    .select("id, name")
    .eq("id", studentId)
    .eq("teacher_id", user.id)
    .single();

  if (!student) {
    return NextResponse.json({ error: "Student not found" }, { status: 404 });
  }

  const [sessions, attempts] = await Promise.all([
    fetchAllRows<SessionRow>(() =>
      supabase
        .from("practice_sessions")
        .select("*, student_plans!inner ()")
        .eq("student_plans.student_id", studentId)
    ),
    fetchAllRows<AttemptRow>(() =>
      supabase
        .from("note_attempts")
        .select(
          "id, note_displayed, is_correct, response_time_ms, practice_sessions!inner ( student_plans!inner () )"
        )
        .eq("practice_sessions.student_plans.student_id", studentId)
    ),
  ]);
  sessions.sort((a, b) => b.started_at.localeCompare(a.started_at));

  const noteAccuracy: Record<
    string,
    { correct: number; total: number; avgTime: number }
  > = {};
  const timed: Record<string, number[]> = {};
  for (const a of attempts) {
    const stats = (noteAccuracy[a.note_displayed] ??= {
      correct: 0,
      total: 0,
      avgTime: 0,
    });
    stats.total++;
    if (a.is_correct) stats.correct++;
    if (a.response_time_ms) (timed[a.note_displayed] ??= []).push(a.response_time_ms);
  }
  // Average over the answers that were timed, not over all of them.
  for (const [note, times] of Object.entries(timed)) {
    noteAccuracy[note].avgTime = Math.round(
      times.reduce((sum, t) => sum + t, 0) / times.length
    );
  }

  const totalCorrect = sessions.reduce(
    (sum, s) => sum + s.total_correct,
    0
  );
  const totalQuestions = sessions.reduce(
    (sum, s) => sum + s.total_questions,
    0
  );

  return NextResponse.json({
    student,
    totalSessions: sessions.length,
    totalQuestions,
    overallAccuracy:
      totalQuestions > 0
        ? Math.round((totalCorrect / totalQuestions) * 100)
        : null,
    noteAccuracy,
    sessions: sessions.slice(0, 20),
  });
}
