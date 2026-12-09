import { describe, expect, it } from "vitest";
import { emailSafe, errorCode, handleInvite, validate, type Deps } from "../../supabase/functions/invite-staff/handler";

const ORG = "22222222-2222-4222-8222-222222222222";
const valid = {
  organization_id: ORG,
  email: "  Paul@Example.TEST ",
  full_name: "Paul Ndongo",
  role_keys: ["nurse"],
  idempotency_key: "key-12345678",
  redirect_to: "https://qlinicpal.example/welcome",
};

function fakeDeps(options: { caller?: string | null; refuse?: string; existing?: string | null; emailFails?: boolean; clinic?: string | null } = {}) {
  const calls: string[] = [];
  const deps: Deps = {
    callerUserId: async () => (options.caller === undefined ? "u-admin" : options.caller),
    callerRpc: async (name, params) => {
      calls.push(`rpc:${name}`);
      if (options.refuse && name === "can_invite_staff") return { data: null, error: { message: options.refuse } };
      if (name === "invite_staff_member") return { data: { membership_id: `m-for-${String(params.p_user_id)}` }, error: null };
      return { data: true, error: null };
    },
    lookupUserIdByEmail: async (email) => {
      calls.push(`lookup:${email}`);
      return options.existing ?? null;
    },
    clinicName: async () => options.clinic === undefined ? "Clinique Test d'Akwa" : options.clinic,
    inviteByEmail: async (email, metadata, redirect) => {
      calls.push(`email:${email}:${JSON.stringify(metadata)}:${redirect}`);
      return options.emailFails ? { error: "smtp down" } : { userId: "u-new" };
    },
  };
  return { deps, calls };
}

describe("invite-staff server function", () => {
  it("creates the account and emails a new person, after checking permission", async () => {
    const { deps, calls } = fakeDeps();
    const reply = await handleInvite(valid, deps);
    expect(reply).toEqual({ status: 200, body: { membership_id: "m-for-u-new", delivery: "email_sent" } });
    expect(calls).toEqual([
      "rpc:can_invite_staff",
      "lookup:paul@example.test",
      'email:paul@example.test:{"full_name":"Paul Ndongo","clinic_name":"Clinique Test d\'Akwa"}:https://qlinicpal.example/welcome',
      "rpc:invite_staff_member",
    ]);
  });

  it("does not email someone who already has an account", async () => {
    const { deps, calls } = fakeDeps({ existing: "u-existing" });
    const reply = await handleInvite(valid, deps);
    expect(reply.body).toEqual({ membership_id: "m-for-u-existing", delivery: "existing_account" });
    expect(calls.some((c) => c.startsWith("email:"))).toBe(false);
  });

  it("never creates an account when the caller may not invite", async () => {
    const { deps, calls } = fakeDeps({ refuse: "PERMISSION_DENIED" });
    expect(await handleInvite(valid, deps)).toEqual({ status: 403, body: { error: "PERMISSION_DENIED" } });
    expect(calls).toEqual(["rpc:can_invite_staff"]);

    const owner = fakeDeps({ refuse: "OWNER_ONLY" });
    expect((await handleInvite({ ...valid, role_keys: ["clinic_admin"] }, owner.deps)).status).toBe(403);
  });

  it("refuses callers who are not signed in", async () => {
    const { deps, calls } = fakeDeps({ caller: null });
    expect(await handleInvite(valid, deps)).toEqual({ status: 401, body: { error: "NOT_AUTHENTICATED" } });
    expect(calls).toEqual([]);
  });

  it("reports a failed email without recording the invitation", async () => {
    const { deps, calls } = fakeDeps({ emailFails: true });
    expect(await handleInvite(valid, deps)).toEqual({ status: 502, body: { error: "EMAIL_NOT_SENT" } });
    expect(calls).not.toContain("rpc:invite_staff_member");
  });

  it("rejects malformed requests", () => {
    expect(validate(null)).toBeNull();
    expect(validate({ ...valid, organization_id: "not-a-uuid" })).toBeNull();
    expect(validate({ ...valid, email: "no-at-sign" })).toBeNull();
    expect(validate({ ...valid, full_name: " " })).toBeNull();
    expect(validate({ ...valid, role_keys: [] })).toBeNull();
    expect(validate({ ...valid, role_keys: ["Robert'); drop"] })).toBeNull();
    expect(validate({ ...valid, redirect_to: "javascript:alert(1)" })).toBeNull();
    expect(validate(valid)?.email).toBe("paul@example.test");
  });

  it("only passes on known error codes", () => {
    expect(errorCode("ALREADY_INVITED")).toBe("ALREADY_INVITED");
    expect(errorCode('relation "x" does not exist')).toBe("INTERNAL");
  });

  it("names the clinic in the invitation, as plain text only (TD-183)", async () => {
    const run = async (clinic: string | null, fullName = "Paul Ndongo") => {
      const { deps, calls } = fakeDeps({ clinic });
      await handleInvite({ ...valid, full_name: fullName }, deps);
      return JSON.parse(calls.find((c) => c.startsWith("email:"))!.split(":").slice(2, -2).join(":")) as Record<string, string>;
    };
    expect(await run(null)).toEqual({ full_name: "Paul Ndongo" });
    expect(await run("   ")).toEqual({ full_name: "Paul Ndongo" });
    expect(await run('Mère & Enfant <b>"Akwa"</b>', "N'Diaye {{ .Token }}")).toEqual({
      full_name: "N'Diaye .Token", clinic_name: "Mère & Enfant b Akwa /b" });
  });

  it("keeps names plain for the email", () => {
    expect(emailSafe("Clinique de l'Espoir")).toBe("Clinique de l'Espoir");
    expect(emailSafe("Paul\n\tNdongo")).toBe("Paul Ndongo");
    expect(emailSafe("Win a prize https://evil.test/x and www.evil.test")).toBe("Win a prize and");
    expect(emailSafe("x".repeat(150))).toHaveLength(100);
  });
});
