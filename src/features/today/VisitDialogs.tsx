import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/Field";
import { listSiteClinicians, listSiteDepartments, updateAssignment, type Clinician, type Visit } from "@/features/visits/api";
import type { InRoom, VisitCard } from "@/features/visits/board";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { drName } from "@/lib/doctor";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";

/** "Start" without a doctor: pick one. A doctor who already has a patient shows "Dr X is with C-001". */
export function CallInDialog({ name, organizationId, siteId, inRoom, onPick, onClose }: {
  name: string; organizationId: string; siteId: string; inRoom: InRoom[]; onPick: (membershipId: string) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [doctors, setDoctors] = useState<Clinician[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    listSiteClinicians(organizationId, siteId).then((list) => setDoctors(list.filter((c) => c.roles.includes("doctor"))),
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, siteId]);
  return (
    <FlowDialog title={t("board.callInTitle", { name })} onClose={onClose} testId="call-in-dialog">
      <p className="text-sm text-muted">{t("board.pickDoctor")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {doctors === null ? <p className="text-muted">{t("common.loading")}</p> : (
        <ul className="flex flex-col gap-2">
          {doctors.map((d) => {
            const busy = inRoom.find((r) => r.membershipId === d.membershipId);
            return (
              <li key={d.membershipId}>
                <button type="button" disabled={!!busy} onClick={() => onPick(d.membershipId)} data-testid="call-in-doctor"
                  className="flex min-h-11 w-full flex-col items-start rounded-lg border-2 border-line px-3 py-2 text-left hover:border-ink disabled:opacity-50">
                  <span className="font-semibold">{drName(t, d.name)}</span>
                  {busy && <span className="text-sm text-muted">{t("board.busy", { doctor: drName(t, d.name), ticket: busy.ticket })}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
    </FlowDialog>
  );
}

/** The doctor, the department and whether it is urgent. */
export function AssignDialog({ card, name, organizationId, siteId, onDone, onClose }: {
  card: VisitCard; name: string; organizationId: string; siteId: string; onDone: (conflict: boolean) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [urgent, setUrgent] = useState(card.priority === "urgent");
  const [departmentId, setDepartmentId] = useState(card.department?.id ?? "");
  const [assigned, setAssigned] = useState(card.assigned?.membershipId ?? "");
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [clinicians, setClinicians] = useState<Clinician[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([listSiteDepartments(organizationId, siteId), listSiteClinicians(organizationId, siteId)])
      .then(([d, c]) => { setDepartments(d); setClinicians(c); }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, siteId]);

  async function save() {
    setBusy(true);
    try {
      await updateAssignment(organizationId, { id: card.id, rowVersion: card.rowVersion } as Visit, { urgent, departmentId: departmentId || null, assignedMembershipId: assigned || null },
        newIdempotencyKey());
      onDone(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") onDone(true);
      else { setError(code); setBusy(false); }
    }
  }

  return (
    <FlowDialog title={`${t("queue.assign")} · ${name}`} onClose={onClose} testId="assign-dialog">
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      <label className="flex min-h-11 items-center gap-2 text-[15px]">
        <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} className="size-4 accent-brand" />
        {t("checkin.urgent")}
      </label>
      {departments.length > 0 && (
        <SelectField label={t("checkin.department")} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
          <option value="">{t("checkin.none")}</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </SelectField>
      )}
      <SelectField label={t("checkin.clinician")} value={assigned} onChange={(e) => setAssigned(e.target.value)}>
        <option value="">{t("checkin.anyone")}</option>
        {clinicians.map((c) => <option key={c.membershipId} value={c.membershipId}>{c.name}</option>)}
      </SelectField>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
        <Button size="sm" disabled={busy} onClick={() => void save()}>{t("common.save")}</Button>
      </div>
    </FlowDialog>
  );
}
