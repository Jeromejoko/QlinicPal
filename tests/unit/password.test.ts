import { describe, expect, it } from "vitest";
import { linkErrorInUrl } from "@/features/auth/password";

describe("linkErrorInUrl", () => {
  it("spots an expired or used reset link", () => {
    expect(linkErrorInUrl("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid")).toBe(true);
  });
  it("accepts a normal link or no link", () => {
    expect(linkErrorInUrl("#access_token=abc&type=recovery")).toBe(false);
    expect(linkErrorInUrl("")).toBe(false);
  });
});
