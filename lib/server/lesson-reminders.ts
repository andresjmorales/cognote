import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";
import {
  familyEmailBcc,
  familyEmailRecipients,
  familyGreetingNames,
  type FamilyContact,
} from "@/lib/guardians";
import {
  addDays,
  formatLessonDate,
  formatLessonTime,
  oneToOne,
  toLocalDateString,
  type StudioPolicy,
} from "@/lib/schedule";
import { fetchAllRows } from "@/lib/server/fetch-all";
import { materializeLessons } from "@/lib/server/scheduling";

type ReminderFamily = FamilyContact & {
  id: string;
  portal_token: string | null;
  archived_at: string | null;
};

interface ReminderLesson {
  id: string;
  starts_at: string;
  duration_minutes: number;
  reminder_sent_for: string | null;
  students: { name: string; guardians: ReminderFamily | null } | null;
  attendance: { id: string }[] | { id: string } | null;
}

export interface FamilyReminder {
  family: ReminderFamily;
  lessons: { id: string; startsAt: string; durationMinutes: number; student: string }[];
}

/** One entry per family that should hear about these lessons, siblings together. */
export function groupReminders(lessons: ReminderLesson[]): FamilyReminder[] {
  const byFamily = new Map<string, FamilyReminder>();
  for (const lesson of lessons) {
    const family = lesson.students?.guardians;
    const alreadySent =
      lesson.reminder_sent_for !== null &&
      Date.parse(lesson.reminder_sent_for) === Date.parse(lesson.starts_at);
    // Any mark means it is cancelled or already dealt with.
    if (!family || family.archived_at || alreadySent || oneToOne(lesson.attendance)) {
      continue;
    }
    if (familyEmailRecipients(family).length === 0) continue;
    const entry = byFamily.get(family.id) ?? { family, lessons: [] };
    entry.lessons.push({
      id: lesson.id,
      startsAt: lesson.starts_at,
      durationMinutes: lesson.duration_minutes,
      student: lesson.students!.name,
    });
    byFamily.set(family.id, entry);
  }
  for (const entry of byFamily.values()) {
    entry.lessons.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }
  return [...byFamily.values()];
}

export function reminderMessage(
  reminder: FamilyReminder,
  policy: StudioPolicy,
  now: Date
): { subject: string; text: string } {
  const { lessons, family } = reminder;
  const day = formatLessonDate(lessons[0].startsAt, policy.timezone, "long");
  const lines = lessons
    .map(
      (l) =>
        `• ${l.student}: ${formatLessonTime(l.startsAt, policy.timezone)} (${l.durationMinutes} min)`
    )
    .join("\n");
  const hours = policy.cancellation_window_hours;
  const canStillGiveNotice =
    Date.parse(lessons[0].startsAt) - now.getTime() >= hours * 3_600_000;
  const notice = !canStillGiveNotice
    ? "\n\nIf you can't make it, please let us know from your family portal as soon as you can."
    : hours > 0
      ? `\n\nIf you can't make it, please cancel from your family portal at least ${hours} hour${hours === 1 ? "" : "s"} ahead.`
      : "\n\nIf you can't make it, you can cancel from your family portal.";
  const signature = policy.studio_name
    ? `— ${policy.studio_name} (sent via CogNote Studio)`
    : "— Sent via CogNote Studio";
  return {
    subject:
      lessons.length === 1
        ? `Lesson tomorrow: ${lessons[0].student} at ${formatLessonTime(lessons[0].startsAt, policy.timezone)}`
        : `${lessons.length} lessons tomorrow`,
    text: `Hi ${familyGreetingNames(family)},\n\nA reminder about ${day}:\n\n${lines}${notice}\n\n${signature}`,
  };
}

/** Email one studio's families about tomorrow's lessons, each lesson once. */
export async function sendLessonReminders(
  supabase: SupabaseClient,
  args: {
    teacherId: string;
    teacherEmail: string | null;
    policy: StudioPolicy;
    origin: string;
    now: Date;
    /** Stop starting new emails after this time (ms). */
    deadline: number;
  }
): Promise<{ sent: number; failed: number; unfinished: boolean }> {
  const { teacherId, policy } = args;
  const tomorrow = addDays(toLocalDateString(args.now, policy.timezone), 1);
  // A teacher who hasn't opened the app lately may not have tomorrow yet.
  await materializeLessons(supabase, teacherId, tomorrow, tomorrow, policy);

  const lessons = await fetchAllRows<ReminderLesson>(() =>
    supabase
      .from("lessons")
      .select(
        "id, starts_at, duration_minutes, reminder_sent_for, attendance!lesson_id ( id ), students ( name, guardians ( id, name, email, secondary_name, secondary_email, email_recipients, portal_token, archived_at ) )"
      )
      .eq("teacher_id", teacherId)
      .eq("lesson_date", tomorrow)
  );

  let sent = 0;
  let failed = 0;
  for (const reminder of groupReminders(lessons)) {
    if (Date.now() >= args.deadline) return { sent, failed, unfinished: true };

    const ids = reminder.lessons.map((l) => l.id);
    const { data: claimed, error } = await supabase.rpc("claim_lesson_reminders", {
      p_lesson_ids: ids,
    });
    if (error) throw new Error(error.message);
    const claimedIds = new Set((claimed ?? []) as string[]);
    const mine = reminder.lessons.filter((l) => claimedIds.has(l.id));
    if (mine.length === 0) continue;

    const { family } = reminder;
    const result = await sendEmail({
      to: familyEmailRecipients(family),
      bcc: familyEmailBcc(policy),
      ...reminderMessage({ family, lessons: mine }, policy, args.now),
      fromName: policy.studio_name ? `${policy.studio_name} (via CogNote)` : undefined,
      replyTo: args.teacherEmail ?? undefined,
      portalUrl: family.portal_token
        ? `${args.origin.replace(/\/$/, "")}/portal/${family.portal_token}`
        : undefined,
    });
    if (result.sent) {
      sent += 1;
      continue;
    }
    failed += 1;
    // Release the claim, so a re-run the same day can try again.
    const { error: releaseError } = await supabase
      .from("lessons")
      .update({ reminder_sent_for: null })
      .in("id", [...claimedIds]);
    if (releaseError) console.error("lesson reminder release:", releaseError.message);
  }
  return { sent, failed, unfinished: false };
}
