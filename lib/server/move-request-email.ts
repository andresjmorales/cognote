import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";
import {
  familyEmailBcc,
  familyEmailRecipients,
  familyGreetingNames,
  type FamilyContact,
} from "@/lib/guardians";
import {
  formatLessonDate,
  formatLessonTime,
  oneToOne,
  type StudioPolicy,
} from "@/lib/schedule";

/** Tell the family how their request to move a lesson was answered. */
export async function emailMoveRequestAnswer(args: {
  supabase: SupabaseClient;
  requestId: string;
  teacherId: string;
  teacherEmail?: string | null;
  policy: StudioPolicy;
  origin: string;
}): Promise<{ emailed: boolean; emailError?: string }> {
  const { data } = await args.supabase
    .from("reschedule_requests")
    .select(
      "status, reply, lessons ( starts_at, students ( name ) ), guardians ( name, email, secondary_name, secondary_email, email_recipients, portal_token )"
    )
    .eq("id", args.requestId)
    .eq("teacher_id", args.teacherId)
    .maybeSingle();

  const lesson = oneToOne(
    data?.lessons as unknown as {
      starts_at: string;
      students: { name: string } | null;
    } | null
  );
  const family = oneToOne(
    data?.guardians as unknown as
      | (FamilyContact & { portal_token: string | null })
      | null
  );
  const recipients = family ? familyEmailRecipients(family) : [];
  if (!data || !lesson || !family || recipients.length === 0) {
    return { emailed: false, emailError: "No family email on file" };
  }

  const { policy } = args;
  const student = lesson.students?.name ?? "your student";
  const when = `${formatLessonDate(lesson.starts_at, policy.timezone, "long")} at ${formatLessonTime(lesson.starts_at, policy.timezone)}`;
  const studio = policy.studio_name || "Your teacher";
  const moved = data.status === "moved";
  const reply = data.reply ? `\n\n${data.reply}` : "";
  const signature = policy.studio_name
    ? `— ${policy.studio_name} (sent via CogNote Studio)`
    : "— Sent via CogNote Studio";

  const result = await sendEmail({
    to: recipients,
    bcc: familyEmailBcc(policy),
    subject: moved
      ? `Lesson moved — ${student} · ${when}`
      : `About moving ${student}'s lesson on ${when}`,
    text: moved
      ? `Hi ${familyGreetingNames(family)},\n\n${studio} moved ${student}'s lesson as you asked. It is now on ${when}.\n\n${signature}`
      : `Hi ${familyGreetingNames(family)},\n\n${studio} can't move ${student}'s lesson, so it stays on ${when}.${reply}\n\n${signature}`,
    fromName: policy.studio_name ? `${policy.studio_name} (via CogNote)` : undefined,
    replyTo: args.teacherEmail ?? undefined,
    portalUrl: family.portal_token
      ? `${args.origin.replace(/\/$/, "")}/portal/${family.portal_token}`
      : undefined,
  });
  return { emailed: result.sent, emailError: result.error };
}
