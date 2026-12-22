/**
 * What an error report may contain. Portal, practice and intake links are the
 * only key to a family's page, and messages can quote what someone typed, so
 * both are scrubbed before anything is stored or emailed.
 */

const TOKEN_PATHS =
  /\/(portal|practice|join|feeds)\/(?!\[)[^\s/?#"'`)\]]+/gi;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi;
/** Keys, JWTs and other long opaque strings. */
const LONG_SECRET = /\b(?=[\w.-]*\d)[A-Za-z0-9_-]{24,}(?:\.[A-Za-z0-9_-]+)*/g;
const QUERY = /\?[^\s"'`)]*/g;

export function scrub(text: string, maxLength: number): string {
  return text
    .replace(EMAIL, "[email]")
    .replace(UUID, "[id]")
    .replace(TOKEN_PATHS, "/$1/[token]")
    .replace(QUERY, "")
    .replace(LONG_SECRET, "[secret]")
    .slice(0, maxLength);
}

/** The same bug on another family's page, or with other numbers, is one error. */
export function errorKey(source: string, route: string, message: string): string {
  return [source, route, message.replace(/\d+/g, "#")].join("|");
}

/** Failures of the visitor's connection or browser, not of the app. */
const NOT_OURS =
  /^(aborted|AbortError|The operation was aborted|Failed to fetch|Load failed|NetworkError|ResizeObserver loop|Script error|ECONNRESET)/i;

export function isWorthReporting(message: string): boolean {
  return message.trim() !== "" && !NOT_OURS.test(message.trim());
}
