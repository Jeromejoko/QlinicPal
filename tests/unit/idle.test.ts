import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forgetIdleSession, IDLE_LIMIT_MS, noteActivity, SIGNED_OUT_IDLE_KEY } from "@/lib/idle";

// A plain object keeps its entries as keys, as the browser's Storage does.
function storage(): Storage {
  const s: Record<string, string> = {};
  Object.defineProperties(s, {
    getItem: { value: (k: string) => s[k] ?? null },
    setItem: { value: (k: string, v: string) => { s[k] = v; } },
    removeItem: { value: (k: string) => { delete s[k]; } },
  });
  return s as unknown as Storage;
}
const TOKEN = "sb-test-auth-token";

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 30, 9) });
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  localStorage.setItem(TOKEN, "{}");
  localStorage.setItem("qlinicpal.locale", "en");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("a saved session is forgotten from exactly 15 minutes after the last activity, and nothing else is", () => {
  noteActivity();
  vi.advanceTimersByTime(IDLE_LIMIT_MS - 1);
  forgetIdleSession();
  expect(localStorage.getItem(TOKEN)).toBe("{}");
  vi.advanceTimersByTime(1);
  forgetIdleSession();
  expect(localStorage.getItem(TOKEN)).toBeNull();
  expect(localStorage.getItem("qlinicpal.locale")).toBe("en");
  expect(sessionStorage.getItem(SIGNED_OUT_IDLE_KEY)).toBe("1");
});

test("a saved session whose last activity is unknown is forgotten", () => {
  forgetIdleSession();
  expect(localStorage.getItem(TOKEN)).toBeNull();
});

test("someone already signed out is not told they were signed out for inactivity", () => {
  localStorage.removeItem(TOKEN);
  forgetIdleSession();
  expect(sessionStorage.getItem(SIGNED_OUT_IDLE_KEY)).toBeNull();
});
