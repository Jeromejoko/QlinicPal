import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/Field";
import { loadMainRole, setMainRole } from "@/features/home/main-role";
import { homeRoles } from "@/features/home/roles";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { ROLE_KEYS, setMemberRoles, setMemberSpecialties, sortRoles, type Specialty, type StaffMember } from "./api";
import { hasHint, roleLabel } from "./roleLabel";
import { RoleSummary } from "./RoleSummary";

interface Props {
  organizationId: string;
  member: StaffMember;
  actorIsOwner: boolean;
  /** The clinic's specialties (archived ones are offered only to people who already have them). */
  specialties: Specialty[];
  onClose: () => void;
  onSaved: () => void;
}

/** Only owners may give or take away the owner, clinic admin and approver roles (the database enforces this too). */
const OWNER_ONLY_ROLES = new Set(["owner", "clinic_admin", "discount_approver", "refund_approver", "lab_payments", "lab_prices", "register_import"]);

export function EditRolesDialog({ organizationId, member, actorIsOwner, specialties, onClose, onSaved }: Props) {
  const { t } = useI18n();
  const opsReady = useI18nArea("ops");
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set(member.roleKeys));
  const [chosenSpecialties, setChosenSpecialties] = useState<Set<string>>(new Set(member.specialtyIds));
  const offeredSpecialties = specialties.filter((s) => !s.archived || member.specialtyIds.includes(s.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  /** The main role as it is kept; undefined: not known (yet), so not offered. */
  const [savedMain, setSavedMain] = useState<string | null | undefined>(undefined);
  const [chosenMain, setChosenMain] = useState("");
  // A role added to a job is never the main one.
  const jobs = homeRoles([...selected]).filter((r) => !hasHint(r));
  const main = jobs.length > 1 ? (jobs.find((r) => r === chosenMain) ?? "") : "";

  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    let live = true;
    loadMainRole(organizationId, member.id).then((key) => { if (live) { setSavedMain(key); setChosenMain(key ?? ""); } }, () => undefined);
    return () => { live = false; };
  }, [organizationId, member.id]);

  function toggle(key: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSpecialty(id: string) {
    setChosenSpecialties((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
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
      const rolesChanged = sortRoles([...selected]).join() !== member.roleKeys.join();
      const specialtyIds = [...chosenSpecialties].sort();
      const specialtiesChanged = specialtyIds.join() !== [...member.specialtyIds].sort().join();
      if (rolesChanged) await setMemberRoles(organizationId, member.id, sortRoles([...selected]));
      if (savedMain !== undefined && (savedMain ?? "") !== main) await setMainRole(organizationId, member.id, main || null);
      if (specialtiesChanged) await setMemberSpecialties(organizationId, member.id, specialtyIds);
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
      className="m-auto w-[min(92vw,28rem)] rounded-card border border-line bg-surface p-0 text-ink backdrop:bg-ink/40"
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
              <div key={key}>
                <label
                  className={`flex min-h-11 items-center gap-3 rounded-lg px-2 text-[15px] ${locked ? "text-muted" : "hover:bg-canvas"}`}
                >
                  <input
                    type="checkbox"
                    className="size-5 accent-brand"
                    aria-describedby={`hint-${key}`}
                    checked={selected.has(key)}
                    disabled={locked || busy}
                    onChange={() => toggle(key)}
                  />
                  {roleLabel(t, key)}
                </label>
                <RoleSummary roleKey={key} id={`hint-${key}`} ready={opsReady} className="-mt-1 pb-1 pl-10 text-[13px] text-muted" />
              </div>
            );
          })}
        </fieldset>
        {savedMain !== undefined && jobs.length > 1 && opsReady && (
          <div className="flex flex-col gap-1.5 border-t border-line-soft pt-4">
            <SelectField label={t("staffp.mainRole")} value={main} disabled={busy} onChange={(e) => setChosenMain(e.target.value)} aria-describedby="main-role-hint">
              <option value="">{t("staffp.mainRoleAuto", { role: roleLabel(t, jobs[0]!) })}</option>
              {jobs.map((key) => <option key={key} value={key}>{roleLabel(t, key)}</option>)}
            </SelectField>
            <p id="main-role-hint" className="text-[13px] text-muted">{t("staffp.mainRoleHint")}</p>
          </div>
        )}
        {offeredSpecialties.length > 0 && (
          <fieldset className="flex flex-col gap-1 border-t border-line-soft pt-3">
            <legend className="mb-1 pt-3 text-sm font-semibold">{t("spec.title")}</legend>
            {offeredSpecialties.map((specialty) => (
              <label key={specialty.id} className="flex min-h-11 items-center gap-3 rounded-lg px-2 text-[15px] hover:bg-canvas">
                <input type="checkbox" className="size-5 accent-brand" checked={chosenSpecialties.has(specialty.id)}
                  disabled={busy} onChange={() => toggleSpecialty(specialty.id)} />
                {specialty.name}
                {specialty.archived && <span className="text-[13px] text-muted">{t("spec.archivedTag")}</span>}
              </label>
            ))}
          </fieldset>
        )}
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
