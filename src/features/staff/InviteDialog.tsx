import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { inviteStaff, ROLE_KEYS, sortRoles, type InviteDelivery } from "./api";
import { roleLabel } from "./roleLabel";
import { RoleSummary } from "./RoleSummary";

interface Props {
  organizationId: string;
  actorIsOwner: boolean;
  onClose: () => void;
  onInvited: (result: { name: string; email: string; delivery: InviteDelivery }) => void;
}

const OWNER_ONLY_ROLES = new Set(["owner", "clinic_admin", "discount_approver", "refund_approver", "lab_payments", "lab_prices", "register_import"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function InviteDialog({ organizationId, actorIsOwner, onClose, onInvited }: Props) {
  const { t } = useI18n();
  const opsReady = useI18nArea("ops");
  const dialog = useRef<HTMLDialogElement>(null);
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [roles, setRoles] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  // One key per filled-in form: a retry after a network failure cannot create a second invitation.
  const [requestKey] = useState(newIdempotencyKey);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  function toggle(key: string) {
    setRoles((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!EMAIL.test(email.trim())) return setError("staff.invite.invalidEmail");
    if (fullName.trim().length < 2) return setError("error.REQUIRED");
    if (roles.size === 0) return setError("error.ROLES_REQUIRED");
    setBusy(true);
    setError(null);
    try {
      const delivery = await inviteStaff(
        organizationId,
        { email, fullName, jobTitle, roleKeys: sortRoles([...roles]) },
        requestKey,
      );
      onInvited({ name: fullName.trim(), email: email.trim(), delivery });
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="invite-title"
      className="m-auto w-[min(92vw,30rem)] rounded-card border-2 border-ink bg-surface p-0 text-ink backdrop:bg-ink/40"
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-4 p-6">
        <div>
          <h2 id="invite-title" className="text-xl font-bold">{t("staff.invite.title")}</h2>
          <p className="mt-1 text-sm text-muted">{t("staff.invite.intro")}</p>
        </div>
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("auth.email")} type="email" autoComplete="off" required value={email}
          onChange={(e) => setEmail(e.target.value)} disabled={busy} />
        <TextField label={t("auth.fullName")} autoComplete="off" required value={fullName}
          onChange={(e) => setFullName(e.target.value)} disabled={busy} />
        <TextField label={t("staff.invite.jobTitle")} hint={t("staff.invite.jobTitleHint")} value={jobTitle}
          maxLength={100} onChange={(e) => setJobTitle(e.target.value)} disabled={busy} />
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-semibold">{t("staff.colRoles")}</legend>
          {ROLE_KEYS.map((key) => {
            const locked = !actorIsOwner && OWNER_ONLY_ROLES.has(key);
            return (
              <div key={key}>
                <label
                  className={`flex min-h-11 items-center gap-3 rounded-lg px-2 text-[15px] ${locked ? "text-muted" : "hover:bg-canvas"}`}>
                  <input type="checkbox" className="size-5 accent-brand"
                    aria-describedby={`hint-${key}`} checked={roles.has(key)}
                    disabled={locked || busy} onChange={() => toggle(key)} />
                  {roleLabel(t, key)}
                </label>
                <RoleSummary roleKey={key} id={`hint-${key}`} ready={opsReady} className="-mt-1 pb-1 pl-10 text-[13px] text-muted" />
              </div>
            );
          })}
        </fieldset>
        <div className="flex flex-wrap justify-end gap-3">
          <Button type="button" variant="secondary" onClick={() => dialog.current?.close()} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? t("common.loading") : t("staff.invite.send")}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
