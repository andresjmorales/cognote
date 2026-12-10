/**
 * Family intake links: a single-use link a teacher sends to a new family so
 * the parent can enter their own details. Pure helpers shared by the teacher
 * UI, the public form and the API routes.
 */

/** How long an unused intake link stays valid. */
export const INTAKE_LINK_DAYS = 30;

export type IntakeInviteState = "open" | "completed" | "expired";

export interface IntakeInviteLike {
  expires_at: string;
  completed_at: string | null;
}

export function intakeInviteState(
  invite: IntakeInviteLike,
  now: Date = new Date()
): IntakeInviteState {
  if (invite.completed_at) return "completed";
  if (new Date(invite.expires_at).getTime() <= now.getTime()) return "expired";
  return "open";
}

export function intakeExpiryFrom(now: Date = new Date()): string {
  return new Date(now.getTime() + INTAKE_LINK_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

/** App-relative path of the public intake form. */
export function intakePath(token: string): string {
  return `/join/${token}`;
}

/** Text that goes with the link in the iPhone share sheet / a text message. */
export function intakeShareText(studioName: string | null | undefined): string {
  const studio = studioName?.trim();
  return studio
    ? `Welcome to ${studio}! Please fill out this short form to get set up:`
    : "Welcome! Please fill out this short form to get set up for lessons:";
}

/**
 * How many of an intake form's students can be added as active.
 *
 * A family is never turned away by the hosted free student cap: students fill
 * the studio's free slots in the order the parent listed them, and the rest
 * are added archived (archived students don't count toward the cap). The
 * teacher is told, and can make room or upgrade.
 *
 * `limit` is null when the studio has no student cap (self-hosted or a paid
 * plan); `activeCount` is the studio's current number of active students.
 */
export function intakeActiveStudentCount(
  requested: number,
  limit: number | null,
  activeCount: number
): number {
  if (limit == null) return requested;
  return Math.max(0, Math.min(requested, limit - activeCount));
}

/** Teacher notification body for a completed intake form. */
export function intakeNotificationBody(
  activeNames: string[],
  archivedNames: string[],
  limit: number | null
): string {
  if (archivedNames.length === 0) return `Students: ${activeNames.join(", ")}`;
  const archived = archivedNames.join(", ");
  const verb = archivedNames.length === 1 ? "was" : "were";
  const lead = activeNames.length ? `Students: ${activeNames.join(", ")}. ` : "";
  return `${lead}${archived} ${verb} added as archived because you're at your ${limit}-student limit. Archive another student or upgrade to make them active.`;
}
