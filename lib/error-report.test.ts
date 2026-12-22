import { describe, expect, it } from "vitest";
import { errorKey, isWorthReporting, scrub } from "./error-report";

describe("scrub", () => {
  it("removes the tokens that open a family's pages", () => {
    expect(scrub("GET https://x.test/portal/ab12Cd/calendar failed", 200)).toBe(
      "GET https://x.test/portal/[token]/calendar failed"
    );
    expect(scrub("/api/practice/dev-token-emma/session", 200)).toBe(
      "/api/practice/[token]/session"
    );
    expect(scrub("/api/feeds/abc123/calendar", 200)).toBe("/api/feeds/[token]/calendar");
  });

  it("removes emails, ids, keys and query strings", () => {
    expect(
      scrub(
        `jordan@example.com 50000000-0000-0000-0000-000000000001 key_${"a1b2".repeat(8)} /login?code=abc`,
        500
      )
    ).toBe("[email] [id] [secret] /login");
  });

  it("leaves route patterns and ordinary words readable", () => {
    const text = "Cannot read properties of undefined (reading 'name') at /portal/[token]";
    expect(scrub(text, 200)).toBe(text);
  });
});

describe("errorKey", () => {
  it("treats messages that differ only in numbers as one error", () => {
    expect(errorKey("server", "/a", "row 12 missing")).toBe(
      errorKey("server", "/a", "row 9 missing")
    );
    expect(errorKey("server", "/a", "x")).not.toBe(errorKey("server", "/b", "x"));
  });
});

describe("isWorthReporting", () => {
  it("ignores lost connections and empty messages", () => {
    expect(isWorthReporting("Failed to fetch")).toBe(false);
    expect(isWorthReporting(" ")).toBe(false);
    expect(isWorthReporting("x is not a function")).toBe(true);
  });
});
