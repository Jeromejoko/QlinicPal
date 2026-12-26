import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserOf, fingerprintOf, reportError, scrubMessage, scrubRoute, scrubStack, setErrorSink, type ErrorReport } from "@/lib/error-report";
import { errorMessageKey } from "@/lib/errors";
import { loadLocale } from "@/lib/i18n";

/* TD-016. Synthetic values only. */
beforeAll(() => loadLocale("en"));
afterEach(() => setErrorSink(null));

function collect(): ErrorReport[] {
  const sent: ErrorReport[] = [];
  setErrorSink((r) => sent.push(r));
  return sent;
}

describe("cleaning error reports (TD-016)", () => {
  it("removes emails, quoted values, ids, numbers and everything after the first line", () => {
    expect(scrubMessage('TypeError: "Ngono Marie" aline@example.test 677123456 3f2b8c1e-1d2a-4b3c-8d4e-5f6a7b8c9d0e\nmore'))
      .toBe('TypeError: "…" [email] # :id');
    expect(scrubMessage("value 'Fièvre' is 12 long")).toBe('value "…" is 12 long');
  });

  it("keeps stack frames as function, file, line and column, without queries", () => {
    const stack = "TypeError: boom\n    at save (https://app.test/assets/Patient-abc.js?v=2:1:23456)\n    at 'x' 6771234567:1:2\n  not a frame";
    expect(scrubStack(stack)).toBe('at save (https://app.test/assets/Patient-abc.js:1:23456)\nat "…" #:1:2');
    expect(scrubStack(undefined)).toBeNull();
  });

  it("keeps only the screen's path, with ids and numbers replaced", () => {
    expect(scrubRoute("/patients/3f2b8c1e-1d2a-4b3c-8d4e-5f6a7b8c9d0e/visits/12?q=Ngono#notes")).toBe("/patients/:id/visits/:id");
  });

  it("names the browser and nothing more", () => {
    expect(browserOf("Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36")).toBe("Chrome 131 mobile");
    expect(browserOf("Mozilla/5.0 (Windows NT 10.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox 133");
    expect(browserOf("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15")).toBe("Safari 18");
    expect(browserOf("curl/8")).toBe("Other");
  });

  it("gives the same error the same short fingerprint, accepted by the database", () => {
    const a = fingerprintOf("screen", "TypeError: x", "at f (a.js:1:2)");
    expect(a).toBe(fingerprintOf("screen", "TypeError: x", "at f (a.js:1:2)"));
    expect(a).not.toBe(fingerprintOf("unhandled", "TypeError: x", "at f (a.js:1:2)"));
    expect(a).toMatch(/^[a-z0-9]{1,32}$/);
  });
});

describe("sending error reports (TD-016)", () => {
  it("sends each error once per page, and never a lost connection or a missing screen file", () => {
    const sent = collect();
    // The same error from the same place (same message, same first stack line).
    const crash = () => new TypeError("Cannot read properties of undefined (reading 'name')");
    reportError("screen", crash());
    reportError("screen", crash());
    reportError("unhandled", new TypeError("Failed to fetch"));
    reportError("screen", new TypeError("Failed to fetch dynamically imported module: https://app.test/assets/X.js"));
    // Safari, when a new version replaced the file and the server answered with a page.
    reportError("screen", new TypeError("'text/html' is not a valid JavaScript MIME type."));
    reportError("unhandled", "Script error.");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "screen", message: 'TypeError: Cannot read properties of undefined (reading "…")', appVersion: "dev" });
  });

  it("stops after 20 different errors on one page", () => {
    const sent = collect();
    for (let i = 0; i < 25; i++) reportError("unhandled", new Error(`Error kind ${"x".repeat(i)}`));
    expect(sent).toHaveLength(20);
  });

  it("reports an answer the app cannot explain, but not a known code or a lost connection", () => {
    const sent = collect();
    expect(errorMessageKey({ message: "PERMISSION_DENIED" })).toBe("error.PERMISSION_DENIED");
    expect(errorMessageKey({ message: "TypeError: Failed to fetch" })).toBe("connection.lost");
    expect(sent).toHaveLength(0);
    expect(errorMessageKey({ message: 'duplicate key value violates unique constraint "x_key"' })).toBe("common.error");
    expect(sent.map((r) => [r.kind, r.message])).toEqual([["unexpected_answer", 'duplicate key value violates unique constraint "…"']]);
  });

  it("a failing destination never breaks the app", () => {
    setErrorSink(() => {
      throw new Error("down");
    });
    expect(() => reportError("screen", new Error("boom"))).not.toThrow();
  });
});
