import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { requestOrigin } from "@/lib/server/http";
import { AUTH_REQUEST_TIMEOUT_MS, withTimeout } from "@/lib/auth-errors";
import { resolveSessionGate } from "@/lib/auth-session";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // getClaims refreshes an expiring session (writing the new cookies above)
  // and verifies the access token's signature. With asymmetric signing keys
  // that happens locally against a cached JWKS, so this proxy, which runs in
  // front of every page load, navigation, prefetch and API call, no longer
  // spends an Auth round trip on each. See getSessionUser for what that
  // trades away (noticing server-side revocation before the token expires).
  let hasUser = false;
  let authUnreachable = false;
  try {
    const { data } = await withTimeout(
      supabase.auth.getClaims(),
      AUTH_REQUEST_TIMEOUT_MS,
      "Auth service timed out"
    );
    hasUser = typeof data?.claims?.sub === "string" && data.claims.sub !== "";
  } catch {
    authUnreachable = true;
  }

  const decision = resolveSessionGate({
    pathname: request.nextUrl.pathname,
    hasUser,
    authUnreachable,
  });

  if (decision === "login" || decision === "dashboard") {
    const url = new URL(requestOrigin(request));
    url.pathname = decision === "login" ? "/login" : "/dashboard";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}
