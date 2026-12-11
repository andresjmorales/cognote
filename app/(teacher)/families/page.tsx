import { createClient, getSessionUser } from "@/lib/supabase/server";
import { FamiliesManager } from "@/components/teacher/FamiliesManager";
import { getPolicy } from "@/lib/server/scheduling";
import { intakeInviteState } from "@/lib/intake";
import { loadStudentCapStatus } from "@/lib/server/entitlements";

export const metadata = { title: "Families" };

export default async function FamiliesPage() {
  const supabase = await createClient();
  const user = await getSessionUser(supabase);

  if (!user) return null;

  const [
    { data: guardians },
    { data: students },
    { data: invites },
    policy,
    studentCap,
  ] =
    await Promise.all([
      supabase
        .from("guardians")
        .select(
          "id, name, family_name, email, phone, secondary_name, secondary_email, secondary_phone, email_recipients, portal_token, archived_at, created_at"
        )
        .eq("teacher_id", user.id)
        .order("name"),
      supabase
        .from("students")
        .select("id, name, guardian_id, archived_at")
        .eq("teacher_id", user.id)
        .order("name"),
      supabase
        .from("family_intake_invites")
        .select("id, token, label, expires_at, created_at")
        .eq("teacher_id", user.id)
        .is("completed_at", null)
        .order("created_at", { ascending: false }),
      getPolicy(supabase, user.id),
      loadStudentCapStatus(supabase, user.id),
    ]);

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold">Families</h1>
        <p className="text-muted text-sm mt-1">
          Each family gets a private portal link with practice links, the lesson
          schedule, and your shared notes. No parent accounts needed, and
          siblings share one family. New family? Send them an intake form and
          they&apos;ll fill in their own details. Click a family name for details.
        </p>
      </div>
      <FamiliesManager
        guardians={guardians ?? []}
        students={students ?? []}
        intakeInvites={(invites ?? []).map((i) => ({
          ...i,
          expired: intakeInviteState({ ...i, completed_at: null }) === "expired",
        }))}
        studioName={policy.studio_name || null}
        timezone={policy.timezone}
        studentCap={studentCap}
      />
    </div>
  );
}
