import { beforeAll, describe, expect, it } from "vitest";
import { errorMessageKey } from "@/lib/errors";
import { loadLocale, translate } from "@/lib/i18n";

beforeAll(() => Promise.all([loadLocale("fr"), loadLocale("en")]));

describe("errorMessageKey", () => {
  it("maps database command codes to translated messages", () => {
    expect(errorMessageKey({ message: "LAST_OWNER" })).toBe("error.LAST_OWNER");
    expect(translate("fr", errorMessageKey({ message: "OWNER_ONLY" }))).toBe("Seul un propriétaire peut faire cela.");
  });

  it("maps sign-in errors", () => {
    expect(errorMessageKey({ message: "Invalid login credentials" })).toBe("auth.invalidCredentials");
  });

  it("maps password errors from Supabase", () => {
    expect(errorMessageKey({ message: "New password should be different from the old password." })).toBe("auth.samePassword");
    expect(errorMessageKey({ message: "For security purposes, you can only request this after 42 seconds." })).toBe("auth.tooManyRequests");
    expect(errorMessageKey({ message: "Password should be at least 8 characters." })).toBe("auth.passwordTooShort");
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
