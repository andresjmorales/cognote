import type { Instrumentation } from "next";

/** Next calls this for every uncaught error in a page, route or action. */
export const onRequestError: Instrumentation.onRequestError = async (
  error,
  _request,
  context
) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportError } = await import("@/lib/server/report-error");
  // routePath is the pattern ("/portal/[token]"), so it carries no token.
  await reportError({ source: "server", route: context.routePath, error });
};
