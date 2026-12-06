import { describe, expect, it } from "vitest";
import { errorMessageKey } from "@/lib/errors";
import { translate } from "@/lib/i18n";

describe("errorMessageKey", () => {
  it("maps database command codes to translated messages", () => {
    expect(errorMessageKey({ message: "LAST_OWNER" })).toBe("error.LAST_OWNER");
    expect(translate("fr", errorMessageKey({ message: "OWNER_ONLY" }))).toBe("Seul un propriétaire peut faire cela.");
  });

  it("maps sign-in errors", () => {
    expect(errorMessageKey({ message: "Invalid login credentials" })).toBe("auth.invalidCredentials");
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
