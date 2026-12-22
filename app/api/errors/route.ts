import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  checkRateLimit,
  clientIpFromRequest,
  hitRateLimit,
} from "@/lib/rateLimit";
import { readJsonObject } from "@/lib/server/http";
import { reportError } from "@/lib/server/report-error";

const LIMIT = 20;
const WINDOW_MS = 15 * 60 * 1000;

const reportSchema = z.object({
  message: z.string().min(1).max(2000),
  stack: z.string().max(10_000).optional(),
  path: z.string().max(500),
});

/** Errors from the browser. Public, so it is limited, trimmed and scrubbed. */
export async function POST(req: NextRequest) {
  const key = `error-report:${clientIpFromRequest(req)}`;
  if (!checkRateLimit(key, LIMIT, WINDOW_MS).ok) {
    return new NextResponse(null, { status: 429 });
  }
  hitRateLimit(key, WINDOW_MS);

  const parsed = reportSchema.safeParse(await readJsonObject(req));
  if (!parsed.success) return new NextResponse(null, { status: 400 });

  const error = new Error(parsed.data.message);
  error.stack = parsed.data.stack ?? "";
  await reportError({ source: "browser", route: parsed.data.path, error });
  return new NextResponse(null, { status: 204 });
}
