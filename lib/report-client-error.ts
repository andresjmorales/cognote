import { isWorthReporting } from "@/lib/error-report";

/** One report per message per page load is enough to know about it. */
const reported = new Set<string>();

/** Tell the server about an error the visitor hit. Never throws. */
export function reportClientError(error: unknown): void {
  try {
    const { message, stack, digest } = (error ?? {}) as Error & { digest?: string };
    // A digest marks a server error, which the server has already reported.
    if (digest || !message || !isWorthReporting(message) || reported.has(message)) {
      return;
    }
    reported.add(message);
    void fetch("/api/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        message: message.slice(0, 2000),
        stack: stack?.slice(0, 10_000),
        path: window.location.pathname.slice(0, 500),
      }),
    }).catch(() => {});
  } catch {
    // Nothing more to do.
  }
}
