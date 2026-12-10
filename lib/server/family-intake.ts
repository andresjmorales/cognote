import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";
import { intakeActiveStudentCount, intakeNotificationBody } from "@/lib/intake";
import { familyEmailBcc } from "@/lib/guardians";
import type { StudioPolicy } from "@/lib/schedule";
import type { IntakeSubmission } from "@/lib/server/api-schemas";
import { insertGuardian } from "@/lib/server/families";
import { createTeacherNotification } from "@/lib/server/notifications";
import { getPolicy } from "@/lib/server/scheduling";

export interface IntakeInviteRow {
  id: string;
  teacher_id: string;
  label: string;
  expires_at: string;
  completed_at: string | null;
}

export async function loadIntakeInvite(
  supabase: SupabaseClient,
  token: string
): Promise<IntakeInviteRow | null> {
  const { data } = await supabase
    .from("family_intake_invites")
    .select("id, teacher_id, label, expires_at, completed_at")
    .eq("token", token)
    .maybeSingle();
  return (data as IntakeInviteRow | null) ?? null;
}

export type CompleteIntakeResult =
  | { ok: true; guardianId: string; portalToken: string; emailed: boolean }
  | { ok: false; status: number; error: string; code?: string };

/**
 * Turn a submitted intake form into a family and its students.
 *
 * The invite is claimed first with a conditional update, so two submits of
 * the same link (double tap, two parents at once) can never create two
 * families. If anything after the claim fails, the claim is released and
 * the family can try again.
 */
export async function completeFamilyIntake(args: {
  /** Service-role client: the parent is not signed in. */
  supabase: SupabaseClient;
  invite: IntakeInviteRow;
  submission: IntakeSubmission;
  origin: string;
}): Promise<CompleteIntakeResult> {
  const { supabase, invite, submission } = args;
  const teacherId = invite.teacher_id;
  const nowIso = new Date().toISOString();

  const { data: claimed } = await supabase
    .from("family_intake_invites")
    .update({ completed_at: nowIso })
    .eq("id", invite.id)
    .is("completed_at", null)
    .gt("expires_at", nowIso)
    .select("id")
    .maybeSingle();

  if (!claimed) {
    return {
      ok: false,
      status: 410,
      error: "This link has already been used or has expired. Please ask your teacher for a new one.",
    };
  }

  const release = () =>
    supabase
      .from("family_intake_invites")
      .update({ completed_at: null })
      .eq("id", invite.id);

  const { assertWithinHostedLimit } = await import("@/lib/server/entitlements");
  const limitCheck = await assertWithinHostedLimit(
    supabase,
    teacherId,
    "students",
    submission.students.length
  );
  // Never turn a family away over the hosted free cap: students beyond the
  // free slots are added archived and the teacher is told (see below).
  const activeSlots = limitCheck.allowed
    ? submission.students.length
    : intakeActiveStudentCount(
        submission.students.length,
        limitCheck.limit,
        limitCheck.currentCount
      );
  const archivedAt = new Date().toISOString();

  const hasSecondary = Boolean(
    submission.secondaryName || submission.secondaryEmail || submission.secondaryPhone
  );
  const { data: guardian, error: gErr } = await insertGuardian(supabase, teacherId, {
    name: submission.name,
    email: submission.email,
    phone: submission.phone || null,
    secondaryName: hasSecondary
      ? submission.secondaryName || "Second guardian"
      : null,
    secondaryEmail: submission.secondaryEmail || null,
    secondaryPhone: submission.secondaryPhone || null,
    emailRecipients: submission.secondaryEmail ? "both" : "primary",
  });

  if (gErr || !guardian) {
    console.error("family intake: guardian insert failed:", gErr?.message);
    await release();
    return { ok: false, status: 500, error: "Something went wrong. Please try again." };
  }

  const { error: sErr } = await supabase.from("students").insert(
    submission.students.map((s, i) => ({
      teacher_id: teacherId,
      guardian_id: guardian.id,
      name: s.name,
      birthdate: s.birthdate || null,
      teacher_notes: s.notes ? `From the intake form:\n${s.notes}` : "",
      archived_at: i < activeSlots ? null : archivedAt,
    }))
  );

  if (sErr) {
    console.error("family intake: student insert failed:", sErr.message);
    await supabase.from("guardians").delete().eq("id", guardian.id);
    await release();
    return { ok: false, status: 500, error: "Something went wrong. Please try again." };
  }

  await supabase
    .from("family_intake_invites")
    .update({ guardian_id: guardian.id })
    .eq("id", invite.id);

  const policy = await getPolicy(supabase, teacherId);
  const studentNames = submission.students.map((s) => s.name).join(", ");

  await createTeacherNotification(supabase, {
    teacherId,
    type: "family_intake",
    title: `${submission.name} filled out the intake form`,
    body: intakeNotificationBody(
      submission.students.slice(0, activeSlots).map((s) => s.name),
      submission.students.slice(activeSlots).map((s) => s.name),
      limitCheck.limit
    ),
    href: `/families/${guardian.id}`,
    origin: args.origin,
    policy,
  });

  const portalUrl = `${args.origin.replace(/\/$/, "")}/portal/${guardian.portal_token}`;
  const emailed = await sendIntakeWelcomeEmail({
    supabase,
    teacherId,
    policy,
    to: [submission.email, submission.secondaryEmail].filter(
      (e): e is string => Boolean(e)
    ),
    greeting: [submission.name, hasSecondary ? submission.secondaryName : null]
      .filter(Boolean)
      .join(" and "),
    studentNames,
    portalUrl,
  });

  return {
    ok: true,
    guardianId: guardian.id,
    portalToken: guardian.portal_token,
    emailed,
  };
}

async function sendIntakeWelcomeEmail(args: {
  supabase: SupabaseClient;
  teacherId: string;
  policy: StudioPolicy;
  to: string[];
  greeting: string;
  studentNames: string;
  portalUrl: string;
}): Promise<boolean> {
  const { data: teacher } = await args.supabase
    .from("teachers")
    .select("email")
    .eq("id", args.teacherId)
    .single();

  const studio = args.policy.studio_name?.trim();
  const signature = studio
    ? `— ${studio} (sent via CogNote Studio)`
    : "— Sent via CogNote Studio";

  const text = [
    `Hi ${args.greeting},`,
    "",
    `Thanks for signing up${studio ? ` with ${studio}` : ""}! ${args.studentNames} ${
      args.studentNames.includes(",") ? "are" : "is"
    } all set.`,
    "",
    "Your family portal is your home base: lesson schedule, practice links, lesson notes, invoices and studio documents. No login needed. Bookmark it and keep the link private:",
    args.portalUrl,
    "",
    "Just reply to this email if you have any questions.",
    "",
    signature,
  ].join("\n");

  const result = await sendEmail({
    to: args.to,
    bcc: familyEmailBcc(args.policy),
    subject: studio ? `Welcome to ${studio}!` : "Welcome! Your family portal",
    text,
    fromName: studio ? `${studio} (via CogNote)` : undefined,
    replyTo: teacher?.email ?? undefined,
    portalUrl: args.portalUrl,
  });
  if (!result.sent && result.error) {
    console.warn("family intake: welcome email not sent:", result.error);
  }
  return result.sent;
}
