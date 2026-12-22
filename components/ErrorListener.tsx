"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-client-error";

/** Errors from browser extensions reach these listeners too; skip them. */
function isFromThisApp(error: unknown): boolean {
  return (
    error instanceof Error &&
    Boolean(error.stack?.includes(`${window.location.origin}/_next/`))
  );
}

/** Reports errors no page caught, such as one thrown by a button's handler. */
export function ErrorListener() {
  useEffect(() => {
    const onError = (e: ErrorEvent) => {
      if (isFromThisApp(e.error)) reportClientError(e.error);
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      if (isFromThisApp(e.reason)) reportClientError(e.reason);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
