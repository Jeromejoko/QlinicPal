import type { Page, Route } from "@playwright/test";

/** Simulated Supabase for browser tests. Synthetic data only. */
export const USER = { id: "11111111-1111-4111-8111-111111111111", email: "aline@example.test", fullName: "Aline Mbarga" };
export const ORG_ID = "22222222-2222-4222-8222-222222222222";

function fakeJwt(): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: USER.id, role: "authenticated", aud: "authenticated", exp: now + 3600, iat: now, email: USER.email })}.signature`;
}

export interface MockState {
  hasClinic: boolean;
  rpcCalls: { name: string; body: Record<string, unknown> }[];
  /** Error code the next set_member_roles call should fail with, if any. */
  failNextRoleChange?: string;
  members: { id: string; user_id: string; status: string; job_title: string | null; full_name: string; roles: string[] }[];
  /** Clinics that have invited the signed-in person. */
  invitations: { id: string; clinic: string; roles: string[] }[];
  /** The signed-in person was suspended from their only clinic. */
  suspended?: boolean;
  /** Error code the next invite-staff call should fail with, if any. */
  failNextInvite?: string;
  functionCalls: { name: string; body: Record<string, unknown>; authorization: string | null }[];
  passwordSet?: string;
  resetRequestedFor?: string;
  resetRedirect?: string | null;
}

export async function mockSupabase(page: Page, state: MockState): Promise<void> {
  const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(body) });

  await page.route("http://supabase.test/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (path === "/auth/v1/token") {
      const body = request.postDataJSON() as { password?: string };
      if (body.password !== "correct-horse") {
        return json(route, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }, 400);
      }
      const now = Math.floor(Date.now() / 1000);
      return json(route, {
        access_token: fakeJwt(),
        token_type: "bearer",
        expires_in: 3600,
        expires_at: now + 3600,
        refresh_token: "refresh-token",
        user: {
          id: USER.id, aud: "authenticated", role: "authenticated", email: USER.email,
          user_metadata: { full_name: USER.fullName }, app_metadata: {}, created_at: new Date().toISOString(),
        },
      });
    }
    if (path === "/auth/v1/logout") return route.fulfill({ status: 204 });
    if (path === "/auth/v1/recover") {
      state.resetRequestedFor = (request.postDataJSON() as { email: string }).email;
      state.resetRedirect = url.searchParams.get("redirect_to");
      return json(route, {});
    }
    if (path === "/auth/v1/user" && request.method() === "PUT") {
      state.passwordSet = (request.postDataJSON() as { password: string }).password;
      return json(route, { id: USER.id, aud: "authenticated", email: USER.email, user_metadata: { full_name: USER.fullName }, app_metadata: {} });
    }

    if (path === "/rest/v1/memberships" && url.searchParams.has("user_id")) {
      const rows: unknown[] = [];
      if (state.hasClinic) rows.push({
        id: "m-owner", organization_id: ORG_ID, status: "active",
        organizations: { name: "Clinique Espoir", slug: "clinique-espoir" },
        membership_roles: [{ roles: { key: "owner", role_permissions: [{ permission_key: "staff.manage" }, { permission_key: "audit.read" }] } }],
      });
      if (state.suspended) rows.push({
        id: "m-suspended", organization_id: "org-old", status: "suspended",
        organizations: { name: "Clinique Ancienne", slug: "ancienne" }, membership_roles: [],
      });
      for (const invitation of state.invitations) rows.push({
        id: invitation.id, organization_id: `org-${invitation.id}`, status: "invited",
        organizations: { name: invitation.clinic, slug: invitation.id },
        membership_roles: invitation.roles.map((key) => ({ roles: { key, role_permissions: [] } })),
      });
      return json(route, rows);
    }
    if (path === "/rest/v1/memberships") {
      return json(route, state.members.filter((m) => m.status !== "removed").map((m) => ({
        id: m.id, user_id: m.user_id, status: m.status, job_title: m.job_title,
        profiles: { full_name: m.full_name },
        membership_roles: m.roles.map((key) => ({ roles: { key } })),
      })));
    }
    if (path === "/rest/v1/facilities") {
      return json(route, [{ id: "f-1" }]);
    }
    if (path === "/functions/v1/invite-staff") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.functionCalls.push({ name: "invite-staff", body, authorization: request.headers()["authorization"] ?? null });
      if (state.failNextInvite) {
        const code = state.failNextInvite;
        state.failNextInvite = undefined;
        return json(route, { error: code }, 409);
      }
      const id = `m-invited-${state.members.length}`;
      state.members.push({ id, user_id: `u-${id}`, status: "invited", job_title: (body.job_title as string | null) ?? null,
        full_name: body.full_name as string, roles: body.role_keys as string[] });
      return json(route, { membership_id: id, delivery: "email_sent" });
    }
    if (path.startsWith("/rest/v1/rpc/")) {
      const name = path.replace("/rest/v1/rpc/", "");
      const body = request.postDataJSON() as Record<string, unknown>;
      state.rpcCalls.push({ name, body });
      if (name === "create_organization") {
        state.hasClinic = true;
        return json(route, { organization_id: ORG_ID, facility_id: "f-1", membership_id: "m-owner" });
      }
      if (name === "set_member_roles") {
        if (state.failNextRoleChange) {
          const code = state.failNextRoleChange;
          state.failNextRoleChange = undefined;
          return json(route, { code: "P0001", message: code, details: null, hint: null }, 400);
        }
        const member = state.members.find((m) => m.id === body.p_membership_id);
        if (member) member.roles = body.p_role_keys as string[];
        return json(route, { membership_id: body.p_membership_id });
      }
      if (name === "set_member_status") {
        const member = state.members.find((m) => m.id === body.p_membership_id);
        if (member) member.status = body.p_status as string;
        return json(route, { membership_id: body.p_membership_id });
      }
      if (name === "respond_to_invitation") {
        state.invitations = state.invitations.filter((i) => i.id !== body.p_membership_id);
        if (body.p_accept) state.hasClinic = true;
        return json(route, { membership_id: body.p_membership_id, status: body.p_accept ? "active" : "removed" });
      }
    }
    return json(route, { message: `Unexpected request in test: ${request.method()} ${path}` }, 500);
  });
}

export function freshState(): MockState {
  return {
    hasClinic: false,
    rpcCalls: [],
    functionCalls: [],
    invitations: [],
    members: [
      { id: "m-owner", user_id: USER.id, status: "active", job_title: null, full_name: USER.fullName, roles: ["owner"] },
      { id: "m-grace", user_id: "33333333-3333-4333-8333-333333333333", status: "active", job_title: "Accueil", full_name: "Grâce Fotso", roles: ["receptionist"] },
    ],
  };
}
