import { NextRequest, NextResponse } from "next/server";
import { createClient as createJsClient } from "@supabase/supabase-js";
import {
  createClient,
  createServiceClient,
  getUserFromAuthServer,
} from "@/lib/supabase/server";
import { deleteAccount } from "@/lib/server/delete-account";
import { reportError } from "@/lib/server/report-error";
import { readJsonObject } from "@/lib/server/http";

export const maxDuration = 60;

/** Permanently delete the signed-in teacher's account. Needs the password. */
export async function DELETE(req: NextRequest) {
  const supabase = await createClient();
  const user = await getUserFromAuthServer(supabase);
  if (!user?.email) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { password } = await readJsonObject(req);
  if (typeof password !== "string" || !password) {
    return NextResponse.json({ error: "Enter your password" }, { status: 400 });
  }

  // A throwaway client, so checking the password doesn't touch the session.
  const checker = createJsClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
  const { error: passwordError } = await checker.auth.signInWithPassword({
    email: user.email,
    password,
  });
  if (passwordError) {
    return NextResponse.json({ error: "That password is incorrect" }, { status: 403 });
  }

  try {
    await deleteAccount(createServiceClient(), user.id);
  } catch (e) {
    console.error("delete account:", user.id, e);
    await reportError({ source: "server", route: "/api/account", error: e });
    return NextResponse.json(
      {
        error:
          "Your account could not be fully deleted. Please try again, or contact support if it keeps happening.",
      },
      { status: 500 }
    );
  }

  await supabase.auth.signOut({ scope: "local" });
  return NextResponse.json({ ok: true });
}
