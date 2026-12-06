import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { ROLE_KEYS, setMemberRoles, sortRoles, type StaffMember } from "./api";
import { roleLabel } from "./roleLabel";

interface Props {
  organizationId: string;
  member: StaffMember;
  actorIsOwner: boolean;
  onClose: () => void;
  onSaved: () => void;
}

/** Only owners may give or take away the owner and clinic admin roles (the database enforces this too). */
const OWNER_ONLY_ROLES = new Set(["owner", "clinic_admin"]);

export function EditRolesDialog({ organizationId, member, actorIsOwner, onClose, onSaved }: Props) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set(member.roleKeys));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  function toggle(key: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function save() {
    if (selected.size === 0) {
      setError("error.ROLES_REQUIRED");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setMemberRoles(organizationId, member.id, sortRoles([...selected]));
      onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="edit-roles-title"
      className="m-auto w-[min(92vw,28rem)] rounded-xl border border-line bg-surface p-0 text-ink backdrop:bg-ink/40"
    >
      <div className="flex flex-col gap-4 p-6">
        <div>
          <h2 id="edit-roles-title" className="text-xl font-bold">
            {t("staff.editRolesTitle", { name: member.fullName })}
          </h2>
          <p className="mt-1 text-sm text-muted">{t("staff.editRolesHint")}</p>
        </div>
        {error && <Alert>{t(error)}</Alert>}
        <fieldset className="flex flex-col gap-1">
          <legend className="sr-only">{t("staff.colRoles")}</legend>
          {ROLE_KEYS.map((key) => {
            const locked = !actorIsOwner && OWNER_ONLY_ROLES.has(key);
            return (
              <label
                key={key}
                className={`flex min-h-11 items-center gap-3 rounded-lg px-2 text-[15px] ${locked ? "text-muted" : "hover:bg-canvas"}`}
              >
                <input
                  type="checkbox"
                  className="size-5 accent-brand"
                  checked={selected.has(key)}
                  disabled={locked || busy}
                  onChange={() => toggle(key)}
                />
                {roleLabel(t, key)}
              </label>
            );
          })}
        </fieldset>
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="secondary" onClick={() => dialog.current?.close()} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? t("common.loading") : t("common.save")}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
