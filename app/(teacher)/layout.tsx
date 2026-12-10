import { cookies } from "next/headers";
import { THEME_COOKIE, themeColorFor, themeModeFromCookie } from "@/lib/pwa";
import { redirect } from "next/navigation";
import {
  createClient,
  createServiceClient,
  getSessionUser,
  getUserFromAuthServer,
} from "@/lib/supabase/server";
import { requiresBetaCode } from "@/lib/entitlements";
import { stringFromUserMetadata } from "@/lib/onboarding";
import { ensureTeacherForAuthUser } from "@/lib/server/ensure-teacher";
import { OnboardingTour } from "@/components/teacher/OnboardingTour";
import { PushOwnership } from "@/components/teacher/PushOwnership";
import { TeacherNav } from "@/components/teacher/TeacherNav";
import { TeacherThemeProvider } from "@/components/teacher/TeacherThemeProvider";

/** The installed app's title bar follows the teacher theme. Reading the cookie
 *  here is free: this segment is dynamic already, because the Supabase client
 *  below reads cookies for auth. */
export async function generateViewport() {
  const cookieStore = await cookies();
  return {
    themeColor: themeColorFor(themeModeFromCookie(cookieStore.get(THEME_COOKIE)?.value)),
  };
}

export default async function TeacherLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const sessionUser = await getSessionUser(supabase);
  if (!sessionUser) {
    redirect("/login");
  }

  // The layout renders on full page loads and refreshes, not on navigation
  // between teacher pages. It keeps one server-side session check (getUser,
  // which notices a revoked session) but runs it alongside the teacher row
  // instead of in front of it; the row is keyed by the verified token's user.
  const [user, teacherRes] = await Promise.all([
    getUserFromAuthServer(supabase),
    supabase
      .from("teachers")
      .select("display_name, avatar_url, onboarding_tour_completed_at")
      .eq("id", sessionUser.id)
      .maybeSingle(),
  ]);

  if (!user || user.id !== sessionUser.id) {
    redirect("/login");
  }

  let teacher = teacherRes.data;

  if (!teacher && user.email && !requiresBetaCode()) {
    const serviceClient = createServiceClient();
    await ensureTeacherForAuthUser(serviceClient, {
      userId: user.id,
      email: user.email,
      displayName: stringFromUserMetadata(user.user_metadata, "display_name"),
      timezone: stringFromUserMetadata(user.user_metadata, "timezone"),
    });
    const retry = await supabase
      .from("teachers")
      .select("display_name, avatar_url, onboarding_tour_completed_at")
      .eq("id", user.id)
      .maybeSingle();
    teacher = retry.data;
  }

  const showTour = teacher != null && teacher.onboarding_tour_completed_at == null;

  return (
    <TeacherThemeProvider>
      <PushOwnership />
      <TeacherNav
        teacherName={teacher?.display_name ?? user.email ?? "Teacher"}
        avatarUrl={teacher?.avatar_url ?? null}
      />
      <OnboardingTour initialShow={showTour} />
      <main className="max-w-6xl mx-auto px-4 py-6 min-w-0">{children}</main>
    </TeacherThemeProvider>
  );
}
