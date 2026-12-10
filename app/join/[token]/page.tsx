import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { getPolicy } from "@/lib/server/scheduling";
import { loadIntakeInvite } from "@/lib/server/family-intake";
import { intakeInviteState } from "@/lib/intake";
import { Card } from "@/components/ui/card";
import { BrandMark } from "@/components/brand/BrandMark";
import { IntakeForm } from "@/components/intake/IntakeForm";

export const metadata: Metadata = {
  title: "New Family Form",
  // Personal links: keep them out of search engines and link previews' caches.
  robots: { index: false, follow: false },
};

export default async function JoinPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const supabase = createServiceClient();
  const invite = await loadIntakeInvite(supabase, token);
  if (!invite) notFound();

  const [policy, { data: teacher }] = await Promise.all([
    getPolicy(supabase, invite.teacher_id),
    supabase
      .from("teachers")
      .select("display_name")
      .eq("id", invite.teacher_id)
      .single(),
  ]);
  const studio = policy.studio_name?.trim() || "";
  const teacherName = (teacher?.display_name as string | undefined)?.trim() || "";
  const state = intakeInviteState(invite);

  return (
    <div className="min-h-screen bg-background">
      <header className="bg-surface border-b border-border">
        <div className="max-w-2xl mx-auto px-4 h-14 flex items-center gap-2">
          <BrandMark size={28} className="h-7 w-7" />
          <span className="text-lg font-bold text-primary tracking-tight">
            {studio || "CogNote"}
          </span>
          <span className="text-muted text-sm ml-2">New Family</span>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-6">
        {state === "open" ? (
          <>
            <h1 className="text-2xl font-bold">
              {studio ? `Welcome to ${studio}!` : "Welcome!"}
            </h1>
            <p className="text-muted text-sm mt-1 mb-6">
              {teacherName ? `${teacherName} sent you this form. ` : ""}
              Fill in your contact details and your student(s), and you&apos;ll
              go straight to your family portal with the lesson schedule,
              practice links and studio documents.
            </p>
            <IntakeForm token={token} />
          </>
        ) : (
          <Card className="text-center py-10">
            <h1 className="text-xl font-bold mb-2">
              {state === "completed"
                ? "This form has already been submitted"
                : "This link has expired"}
            </h1>
            <p className="text-muted text-sm">
              {state === "completed"
                ? "Thanks! Your family portal link was emailed to you. If you can't find it, contact "
                : "Please ask for a new link from "}
              {teacherName || studio || "your teacher"}.
            </p>
          </Card>
        )}
      </main>
    </div>
  );
}
