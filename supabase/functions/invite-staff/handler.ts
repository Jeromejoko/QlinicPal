// Invite-staff logic, free of Deno and Supabase imports so it can be unit-tested (tests/unit/invite-staff.test.ts).
// Order matters: permission is checked BEFORE any sign-in account is created.

export interface RpcResult {
  data: unknown;
  error: { message: string } | null;
}

export interface Deps {
  /** The caller's user id from their access token, or null if the token is missing or invalid. */
  callerUserId(): Promise<string | null>;
  /** Call a database command AS THE CALLER, so permissions and audit use their identity. */
  callerRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
  /** Service role only: the account id for an email, or null. */
  lookupUserIdByEmail(email: string): Promise<string | null>;
  /** As the caller (row security applies): the clinic's name, or null if it cannot be read. */
  clinicName(organizationId: string): Promise<string | null>;
  /**
   * Service role only: create the account and have Supabase email the invitation link. `metadata` becomes the
   * account's user metadata, which the email template reads (`{{ .Data.full_name }}`, `{{ .Data.clinic_name }}`).
   */
  inviteByEmail(email: string, metadata: InviteMetadata, redirectTo: string | undefined): Promise<{ userId: string } | { error: string }>;
}

export interface InviteMetadata {
  full_name: string;
  clinic_name?: string;
}

export interface InviteRequest {
  organization_id: string;
  email: string;
  full_name: string;
  role_keys: string[];
  idempotency_key: string;
  job_title?: string | null;
  professional_reg_no?: string | null;
  redirect_to?: string;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

/**
 * TD-183: names typed by people end up in an HTML email. Keep plain text only: no markup or template characters
 * (< > " ` { } \\), no control characters, no web addresses (a name that looks like a link invites phishing), at most
 * 100 characters. Apostrophes and "&" stay: "Clinique de l'Espoir", "N'Diaye", "Mère & Enfant".
 */
export function emailSafe(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f<>"`{}\\]/g, " ")
    .replace(/\b(?:https?:\/\/|www\.)\S*/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100)
    .trim();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STATUS_BY_CODE: Record<string, number> = {
  NOT_AUTHENTICATED: 401,
  PERMISSION_DENIED: 403,
  OWNER_ONLY: 403,
  CANNOT_CHANGE_OWN_ROLES: 403,
  ALREADY_INVITED: 409,
  ALREADY_A_MEMBER: 409,
  IDEMPOTENCY_KEY_REUSED: 409,
  UNKNOWN_ROLE: 400,
  ROLES_REQUIRED: 400,
  USER_NOT_FOUND: 400,
};

/** Database commands raise a stable code as their message; anything else is a generic failure. */
export function errorCode(message: string): string {
  const match = /\b([A-Z][A-Z_]{3,})\b/.exec(message);
  return match && match[1]! in STATUS_BY_CODE ? match[1]! : "INTERNAL";
}

function fail(code: string): Reply {
  return { status: STATUS_BY_CODE[code] ?? 500, body: { error: code } };
}

export function validate(input: unknown): InviteRequest | null {
  if (typeof input !== "object" || input === null) return null;
  const r = input as Record<string, unknown>;
  const text = (v: unknown, min: number, max: number) => typeof v === "string" && v.trim().length >= min && v.trim().length <= max;
  const optional = (v: unknown, max: number) => v === undefined || v === null || (typeof v === "string" && v.length <= max);
  if (typeof r.organization_id !== "string" || !UUID.test(r.organization_id)) return null;
  if (typeof r.email !== "string" || !EMAIL.test(r.email.trim()) || r.email.length > 254) return null;
  if (!text(r.full_name, 2, 200)) return null;
  if (!Array.isArray(r.role_keys) || r.role_keys.length === 0 || r.role_keys.length > 8 || !r.role_keys.every((k) => typeof k === "string" && /^[a-z_]{2,40}$/.test(k))) return null;
  if (!text(r.idempotency_key, 8, 200)) return null;
  if (!optional(r.job_title, 100) || !optional(r.professional_reg_no, 50)) return null;
  if (r.redirect_to !== undefined && (typeof r.redirect_to !== "string" || !/^https?:\/\//.test(r.redirect_to))) return null;
  return {
    organization_id: r.organization_id,
    email: r.email.trim().toLowerCase(),
    full_name: (r.full_name as string).trim(),
    role_keys: r.role_keys as string[],
    idempotency_key: (r.idempotency_key as string).trim(),
    job_title: (r.job_title as string | null | undefined) ?? null,
    professional_reg_no: (r.professional_reg_no as string | null | undefined) ?? null,
    redirect_to: r.redirect_to as string | undefined,
  };
}

export async function handleInvite(input: unknown, deps: Deps): Promise<Reply> {
  if (!(await deps.callerUserId())) return fail("NOT_AUTHENTICATED");
  const request = validate(input);
  if (!request) return { status: 400, body: { error: "INVALID_REQUEST" } };

  // 1. May this person invite with these roles? (No account is created if not.)
  const check = await deps.callerRpc("can_invite_staff", {
    p_organization_id: request.organization_id,
    p_role_keys: request.role_keys,
  });
  if (check.error) return fail(errorCode(check.error.message));

  // 2. Find or create the invited person's sign-in account.
  let userId = await deps.lookupUserIdByEmail(request.email);
  let delivery: "email_sent" | "existing_account" = "existing_account";
  if (!userId) {
    const clinic = emailSafe((await deps.clinicName(request.organization_id)) ?? "");
    const metadata: InviteMetadata = { full_name: emailSafe(request.full_name) };
    if (clinic) metadata.clinic_name = clinic;
    const created = await deps.inviteByEmail(request.email, metadata, request.redirect_to);
    if ("error" in created) return { status: 502, body: { error: "EMAIL_NOT_SENT" } };
    userId = created.userId;
    delivery = "email_sent";
  }

  // 3. Record the invitation (as the caller: permission re-checked, audited, idempotent).
  const result = await deps.callerRpc("invite_staff_member", {
    p_organization_id: request.organization_id,
    p_user_id: userId,
    p_role_keys: request.role_keys,
    p_idempotency_key: request.idempotency_key,
    p_job_title: request.job_title,
    p_professional_reg_no: request.professional_reg_no,
  });
  if (result.error) return fail(errorCode(result.error.message));
  const membershipId = (result.data as { membership_id?: string } | null)?.membership_id;
  return { status: 200, body: { membership_id: membershipId, delivery } };
}
