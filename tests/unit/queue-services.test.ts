import { describe, expect, it } from "vitest";
import { DEFAULT_SERVICES, mayCheckIn, mayFinish, servicesValid, toServices } from "@/features/visits/services";

const perms = (...p: string[]) => (x: string) => p.includes(x);

describe("queue services", () => {
  it("reads the clinic's list, defaults when missing, and a service left out is off", () => {
    expect(toServices(null)).toEqual(DEFAULT_SERVICES);
    expect(DEFAULT_SERVICES.map((s) => s.prefix).join("")).toBe("CLPI");
    expect(DEFAULT_SERVICES.filter((s) => s.enabled).map((s) => s.service)).toEqual(["consultation", "lab"]);
    const list = toServices([{ service: "consultation", prefix: "C", enabled: true }, { service: "lab", prefix: "LB", enabled: true }]);
    expect(list.map((s) => [s.service, s.prefix, s.enabled])).toEqual([
      ["consultation", "C", true], ["lab", "LB", true], ["pharmacy", "P", false], ["imaging", "I", false]]);
  });

  it("letters are 1 to 3 capitals and all different", () => {
    expect(servicesValid(DEFAULT_SERVICES)).toBe(true);
    expect(servicesValid(DEFAULT_SERVICES.map((s) => (s.service === "lab" ? { ...s, prefix: "lb" } : s)))).toBe(true);
    expect(servicesValid(DEFAULT_SERVICES.map((s) => (s.service === "lab" ? { ...s, prefix: "P" } : s)))).toBe(false);
    expect(servicesValid(DEFAULT_SERVICES.map((s) => (s.service === "lab" ? { ...s, prefix: "LABO" } : s)))).toBe(false);
    expect(servicesValid(DEFAULT_SERVICES.map((s) => (s.service === "lab" ? { ...s, prefix: "L1" } : s)))).toBe(false);
  });

  it("the desk checks in for every service but Pharmacy (a counter sale); lab staff for the lab only", () => {
    const desk = perms("visit.checkin");
    expect(["consultation", "lab", "pharmacy", "imaging"].map((s) => mayCheckIn(s as never, desk))).toEqual([true, true, false, true]);
    expect(mayCheckIn("lab", perms("lab.walk_in"))).toBe(true);
    expect(mayCheckIn("pharmacy", perms("lab.walk_in"))).toBe(false);
    expect(mayCheckIn("pharmacy", perms("pharmacy.dispense"))).toBe(false);
    expect(mayCheckIn("imaging", perms("pharmacy.dispense"))).toBe(false);
  });

  it("Done is for Pharmacy and Imaging only; the lab finishes on its worklist", () => {
    expect(mayFinish("pharmacy", perms("pharmacy.dispense"))).toBe(true);
    expect(mayFinish("imaging", perms("pharmacy.dispense"))).toBe(false);
    expect(mayFinish("imaging", perms("triage.record"))).toBe(true);
    expect(mayFinish("lab", perms("visit.checkin", "lab.walk_in"))).toBe(false);
  });
});
