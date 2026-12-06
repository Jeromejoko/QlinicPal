import { describe, expect, it } from "vitest";
import { CURRENCIES, TIMEZONES, timezoneLabel } from "@/features/settings/options";
import { CURRENCY_EXPONENTS } from "@/lib/money";

describe("settings options", () => {
  it("labels time zones with the city and offset", () => {
    expect(timezoneLabel("Africa/Douala")).toBe("Douala (UTC+01:00)");
    expect(timezoneLabel("Africa/Dar_es_Salaam")).toBe("Dar es Salaam (UTC+03:00)");
    expect(timezoneLabel("Africa/Abidjan")).toBe("Abidjan (UTC+00:00)");
  });
  it("offers only time zones the browser knows and currencies the money library supports", () => {
    for (const zone of TIMEZONES) expect(() => new Intl.DateTimeFormat("en", { timeZone: zone })).not.toThrow();
    for (const code of CURRENCIES) expect(CURRENCY_EXPONENTS[code]).toBeDefined();
  });
});
