import { beforeAll, describe, expect, it } from "vitest";
import { errorMessageKey, KNOWN_CODES } from "@/lib/errors";
import { loadArea, loadLocale, translate } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";
import { errorsEn } from "@/lib/i18n/errors.en";
import { billingEn } from "@/lib/i18n/billing.en";
import { queueEn } from "@/lib/i18n/queue.en";
import { importsEn } from "@/lib/i18n/imports.en";
import { dhis2En } from "@/lib/i18n/dhis2.en";

beforeAll(() => Promise.all([loadLocale("fr"), loadLocale("en")]));

describe("errorMessageKey", () => {
  it("maps database command codes to translated messages", async () => {
    expect(errorMessageKey({ message: "LAST_OWNER" })).toBe("error.LAST_OWNER");
    // TD-201: before the error texts arrive, the generic message; then the code's own text.
    expect(translate("fr", errorMessageKey({ message: "OWNER_ONLY" }))).toBe(translate("fr", "common.error"));
    await loadArea("errors", "fr");
    expect(translate("fr", errorMessageKey({ message: "OWNER_ONLY" }))).toBe("Seul un propriétaire peut faire cela.");
  });

  it("has a text for every known code (TD-201: errorMessageKey no longer checks)", () => {
    const files: Record<string, string>[] = [en, errorsEn, billingEn, queueEn, importsEn, dhis2En];
    for (const code of KNOWN_CODES) expect(files.some((f) => Object.hasOwn(f, `error.${code}`)), code).toBe(true);
    expect(Object.keys(en).filter((k) => k.startsWith("error."))).toEqual([]);
  });

  it("maps sign-in errors", () => {
    expect(errorMessageKey({ message: "Invalid login credentials" })).toBe("auth.invalidCredentials");
  });

  it("maps password errors from Supabase", () => {
    expect(errorMessageKey({ message: "New password should be different from the old password." })).toBe("auth.samePassword");
    expect(errorMessageKey({ message: "For security purposes, you can only request this after 42 seconds." })).toBe("auth.tooManyRequests");
    expect(errorMessageKey({ message: "Password should be at least 8 characters." })).toBe("auth.passwordTooShort");
  });

  it("says the connection was lost when no answer came back (10.06)", () => {
    expect(errorMessageKey(new TypeError("Failed to fetch"))).toBe("connection.lost");
    expect(errorMessageKey({ message: "TypeError: NetworkError when attempting to fetch resource." })).toBe("connection.lost");
    expect(errorMessageKey(new TypeError("Load failed"))).toBe("connection.lost");
  });

  it("falls back to a generic message", () => {
    expect(errorMessageKey(new Error("socket hang up"))).toBe("common.error");
    expect(errorMessageKey(null)).toBe("common.error");
  });
});

describe("translate", () => {
  it("fills placeholders", () => {
    expect(translate("en", "staff.editRolesTitle", { name: "Paul" })).toBe("Roles of Paul");
  });
});
