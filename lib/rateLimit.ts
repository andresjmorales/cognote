/**
 * Best-effort fixed-window rate limit (in-memory per server instance).
 * Fine for slowing beta-code guessing on Vercel; not a global distributed lock.
 */

export const BETA_GUESS_LIMIT = 10;
export const BETA_GUESS_WINDOW_MS = 15 * 60 * 1000;

/**
 * Public token-lookup routes (practice + portal): failed lookups count
 * toward the window, successful traffic is unlimited. Generous enough for a
 * family behind one NAT, far too slow for token brute-forcing.
 */
export const TOKEN_LOOKUP_FAIL_LIMIT = 30;
export const TOKEN_LOOKUP_FAIL_WINDOW_MS = 15 * 60 * 1000;

/** Public waitlist signups per IP (every attempt counts). */
export const WAITLIST_LIMIT = 10;
export const WAITLIST_WINDOW_MS = 60 * 60 * 1000;

type Bucket = {
  count: number;
  windowStartMs: number;
  windowMs: number;
};

const buckets = new Map<string, Bucket>();

/**
 * Keys are per client IP, so a long-lived instance would otherwise keep one
 * bucket per address it ever saw. Past this size, expired buckets are swept.
 */
const SWEEP_THRESHOLD = 10_000;

function setBucket(key: string, bucket: Bucket): void {
  if (buckets.size >= SWEEP_THRESHOLD && !buckets.has(key)) {
    for (const [k, b] of buckets) {
      if (bucket.windowStartMs - b.windowStartMs >= b.windowMs) buckets.delete(k);
    }
  }
  buckets.set(key, bucket);
}

export type RateLimitResult =
  | { ok: true; remaining: number }
  | { ok: false; retryAfterSec: number };

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  nowMs: number = Date.now()
): RateLimitResult {
  const bucket = buckets.get(key);
  if (!bucket || nowMs - bucket.windowStartMs >= windowMs) {
    // Nothing to remember until a hit is recorded.
    if (bucket) buckets.delete(key);
    return { ok: true, remaining: limit };
  }
  if (bucket.count >= limit) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((bucket.windowStartMs + windowMs - nowMs) / 1000)
    );
    return { ok: false, retryAfterSec };
  }
  return { ok: true, remaining: limit - bucket.count };
}

/** Count one hit toward the window (call after a failed attempt). */
export function hitRateLimit(
  key: string,
  windowMs: number,
  nowMs: number = Date.now()
): void {
  const bucket = buckets.get(key);
  if (!bucket || nowMs - bucket.windowStartMs >= windowMs) {
    setBucket(key, { count: 1, windowStartMs: nowMs, windowMs });
    return;
  }
  bucket.count += 1;
}

/** Test helper — clears all buckets. */
export function resetRateLimitBuckets(): void {
  buckets.clear();
}

export function clientIpFromRequest(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}
