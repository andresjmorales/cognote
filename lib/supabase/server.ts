import { createServerClient } from "@supabase/ssr";
import { createClient as createJsClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // setAll is called from a Server Component — ignore
          }
        },
      },
    }
  );
}

/** The fields of the signed-in user that the verified session JWT carries. */
export type SessionUser = {
  id: string;
  email: string | undefined;
  user_metadata: Record<string, unknown>;
};

/**
 * The signed-in user, read from the verified session JWT. With asymmetric
 * signing keys (the hosted project uses ES256) this verifies the signature
 * locally against a JWKS cached for 10 minutes, with no Auth round trip;
 * getUser() costs one per call. With a legacy symmetric secret (some
 * self-hosted stacks) supabase-js falls back to asking Auth, as before.
 *
 * The one thing getUser() adds is noticing a session revoked on the server
 * (signed out elsewhere) before the access token expires, at most an hour.
 * The database never checks that either: PostgREST and RLS accept any
 * validly signed token. Account-level flows (auth, billing, the account
 * page) and the teacher layout on full page loads still call getUser().
 */
export async function getSessionUser(
  supabase: Awaited<ReturnType<typeof createClient>>
): Promise<SessionUser | null> {
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data) return null;
  const { sub, email, user_metadata } = data.claims;
  if (typeof sub !== "string" || !sub) return null;
  return {
    id: sub,
    email: typeof email === "string" && email ? email : undefined,
    user_metadata:
      user_metadata && typeof user_metadata === "object"
        ? (user_metadata as Record<string, unknown>)
        : {},
  };
}

/** The signed-in user's id from the verified session JWT; see getSessionUser. */
export async function getSessionUserId(
  supabase: Awaited<ReturnType<typeof createClient>>
): Promise<string | null> {
  return (await getSessionUser(supabase))?.id ?? null;
}

/**
 * The Auth server's view of the session (getUser), for the few places that
 * should notice a revoked session. Call it after getSessionUser, which has
 * already refreshed the session if needed. It passes the access token
 * explicitly because getUser() without one holds the client's auth lock for
 * the whole network call, and every query started alongside it waits on that
 * lock to read the token, so "in parallel" would really be one after another.
 */
export async function getUserFromAuthServer(
  supabase: Awaited<ReturnType<typeof createClient>>
) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return null;
  const {
    data: { user },
  } = await supabase.auth.getUser(session.access_token);
  return user;
}

export function createServiceClient() {
  return createJsClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}
