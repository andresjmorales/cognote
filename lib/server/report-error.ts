import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";
import { errorKey, isWorthReporting, scrub } from "@/lib/error-report";

/**
 * Count an error in error_reports and, when ERROR_ALERT_EMAIL is set, email
 * the operator the first time it appears (and daily while it goes on). Never
 * throws: reporting a failure must not cause another.
 */
export async function reportError(args: {
  source: "server" | "browser";
  route: string;
  error: unknown;
}): Promise<void> {
  try {
    const err = args.error;
    const rawMessage = err instanceof Error ? err.message : String(err);
    if (!isWorthReporting(rawMessage)) return;

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return;

    const route = scrub(args.route, 300);
    const message = scrub(rawMessage, 500);
    const detail = scrub((err instanceof Error && err.stack) || "", 4000);
    const fingerprint = createHash("sha256")
      .update(errorKey(args.source, route, message))
      .digest("hex");

    const { data: shouldAlert, error } = await createClient(url, key, {
      auth: { persistSession: false },
    }).rpc("record_error", {
      p_fingerprint: fingerprint,
      p_source: args.source,
      p_route: route,
      p_message: message,
      p_detail: detail,
    });
    if (error) {
      console.error("reportError:", error.message);
      return;
    }

    const to = process.env.ERROR_ALERT_EMAIL?.trim();
    if (!shouldAlert || !to) return;
    await sendEmail({
      to,
      subject: `CogNote error: ${message.slice(0, 100)}`,
      text: `${message}\n\nWhere: ${route} (${args.source})\n\n${detail}\n\nYou'll hear about this error again only if it is still happening in a day. Counts are in the error_reports table.`,
    });
  } catch (e) {
    console.error("reportError:", e);
  }
}
