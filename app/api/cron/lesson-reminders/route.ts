import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { authorizeCron, cronOrigin } from "@/lib/server/cron";
import { fetchAllRows } from "@/lib/server/fetch-all";
import { sendLessonReminders } from "@/lib/server/lesson-reminders";
import { reportError } from "@/lib/server/report-error";
import { getPolicy } from "@/lib/server/scheduling";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Leaves time to answer before maxDuration cuts the run off. */
const TIME_BUDGET_MS = 50_000;

/**
 * Daily job: email families about tomorrow's lessons, for studios that turned
 * reminders on. Running it twice never sends twice.
 */
export async function GET(req: NextRequest) {
  if (!authorizeCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createServiceClient();
  const origin = cronOrigin(req);
  const now = new Date();
  const deadline = now.getTime() + TIME_BUDGET_MS;

  let studios: { id: string; email: string | null }[];
  try {
    studios = await fetchAllRows<{ id: string; email: string | null }>(() =>
      supabase
        .from("teachers")
        .select("id, email, studio_policies!inner ()")
        .eq("studio_policies.lesson_reminders_enabled", true)
    );
  } catch (error) {
    console.error("lesson-reminders load:", error);
    return NextResponse.json({ error: "Failed to load studios" }, { status: 500 });
  }

  let sent = 0;
  let failed = 0;
  let unfinished = 0;
  const failures: { teacherId: string; reason: string }[] = [];
  for (const studio of studios) {
    if (Date.now() >= deadline) {
      unfinished += 1;
      continue;
    }
    try {
      const result = await sendLessonReminders(supabase, {
        teacherId: studio.id,
        teacherEmail: studio.email,
        policy: await getPolicy(supabase, studio.id),
        origin,
        now,
        deadline,
      });
      sent += result.sent;
      failed += result.failed;
      if (result.unfinished) unfinished += 1;
    } catch (err) {
      failures.push({
        teacherId: studio.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (unfinished > 0 || failures.length > 0) {
    console.error("lesson-reminders incomplete:", { unfinished, failures });
    await reportError({
      source: "server",
      route: "/api/cron/lesson-reminders",
      error: new Error(
        failures[0]?.reason ?? `Ran out of time with ${unfinished} studios unfinished`
      ),
    });
  }

  return NextResponse.json({
    studios: studios.length,
    sent,
    failed,
    unfinished,
    failures,
  });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
