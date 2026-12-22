import type { NextRequest } from "next/server";

/**
 * The request's JSON object, or an empty one when the body is missing,
 * malformed or not an object. Each route's own checks then answer 400 for the
 * fields it needs, instead of the parse error surfacing as a 500.
 */
// Fields are validated by the caller, as with req.json() itself.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJsonObject(req: Request): Promise<Record<string, any>> {
  const body: unknown = await req.json().catch(() => null);
  return body !== null && typeof body === "object" && !Array.isArray(body) ? body : {};
}

/**
 * Read an env value through an alias so Next's build-time inlining of literal
 * `process.env.NEXT_PUBLIC_*` expressions does not apply: the container sets
 * NEXT_PUBLIC_SITE_URL at RUNTIME, without a rebuild. Same pattern as
 * isPushConfigured() in lib/server/push.
 */
const runtimeEnv: NodeJS.ProcessEnv = process.env;

/** The origin this deployment is published at, when it is configured. */
function configuredOrigin(): string | null {
  const raw = runtimeEnv.NEXT_PUBLIC_SITE_URL?.trim();
  if (!raw) return null;
  try {
    // Parsing doubles as validation, and strips any path or trailing slash.
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/**
 * Absolute origin for links in outbound email and for auth redirects, honoring reverse-proxy
 * headers (Vercel and most self-host setups set x-forwarded-*).
 *
 * NEXT_PUBLIC_SITE_URL wins when set. The request is not always a trustworthy source: a
 * self-hosted stack on plain HTTP carries no scheme, and behind a proxy that does not forward
 * `Host`/`X-Forwarded-Proto` the header walk below falls through to its `https` default — which
 * is how an HTTP deployment ends up issuing https:// redirects.
 */
export function requestOrigin(req: NextRequest): string {
  const configured = configuredOrigin();
  if (configured) return configured;

  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  return host ? `${proto}://${host}` : req.nextUrl.origin;
}
