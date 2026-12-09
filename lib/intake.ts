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
