import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  RELATIONSHIPS, setEmergencyContacts, setInsurance,
  type EmergencyContact, type InsurancePolicy, type PatientRecord, type Relationship,
} from "./api";

interface EditorProps {
  organizationId: string;
  record: PatientRecord;
  onSaved: (record: PatientRecord) => void;
  onConflict: () => void;
  onCancel: () => void;
}

/** Shared save logic: one idempotency key per opened editor, conflicts handed to the page. */
function useSave(onConflict: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey] = useState(newIdempotencyKey);
  async function run(save: (key: string) => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await save(requestKey);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") onConflict();
      else setError(code);
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

function EditorButtons({ busy, onCancel, addLabel, onAdd }: { busy: boolean; onCancel: () => void; addLabel?: string; onAdd?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>{onAdd && addLabel && <Button variant="secondary" onClick={onAdd}>+ {addLabel}</Button>}</div>
      <div className="flex gap-3">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 02.07 Emergency contacts
// ---------------------------------------------------------------------------
type ContactRow = { fullName: string; relationship: Relationship | ""; phone: string };

export function EmergencyContactsEditor({ organizationId, record, onSaved, onConflict, onCancel }: EditorProps) {
  const { t } = useI18n();
  const [rows, setRows] = useState<ContactRow[]>(
    record.emergencyContacts.length
      ? record.emergencyContacts.map((c) => ({ fullName: c.fullName, relationship: c.relationship, phone: formatPhone(c.phone) }))
      : [{ fullName: "", relationship: "", phone: "" }]);
  const [rowErrors, setRowErrors] = useState<Record<number, TranslationKey>>({});
  const { busy, error, setError, run } = useSave(onConflict);
  const change = (index: number, patch: Partial<ContactRow>) => setRows((list) => list.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<number, TranslationKey> = {};
    const contacts: EmergencyContact[] = [];
    rows.forEach((r, i) => {
      if (!r.fullName.trim() && !r.phone.trim() && !r.relationship) return; // an empty row is ignored
      const phone = normalizePhone(r.phone);
      if (r.fullName.trim().length < 2) found[i] = "error.INVALID_NAME";
      else if (!r.relationship) found[i] = "error.INVALID_RELATIONSHIP";
      else if (!phone) found[i] = "error.INVALID_PHONE";
      else contacts.push({ fullName: r.fullName.trim(), relationship: r.relationship, phone });
    });
    setRowErrors(found);
    if (Object.keys(found).length) {
      setError("register.fixErrors");
      return;
    }
    void run(async (key) => onSaved(await setEmergencyContacts(organizationId, record, contacts, key)));
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      {error && <Alert>{t(error)}</Alert>}
      <p className="text-sm text-muted">{t("contacts.intro")}</p>
      {rows.map((row, index) => (
        <fieldset key={index} className="flex flex-col gap-3 rounded-lg border border-line p-4">
          <legend className="px-1 text-sm font-semibold">{t("contacts.person", { n: index + 1 })}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t("contacts.name")} value={row.fullName} maxLength={150} autoComplete="off"
              onChange={(e) => change(index, { fullName: e.target.value })} />
            <SelectField label={t("contacts.relationship")} value={row.relationship}
              onChange={(e) => change(index, { relationship: e.target.value as Relationship | "" })}>
              <option value="">—</option>
              {RELATIONSHIPS.map((r) => <option key={r} value={r}>{t(`relationship.${r}`)}</option>)}
            </SelectField>
            <TextField label={t("contacts.phone")} type="tel" inputMode="tel" autoComplete="off" value={row.phone}
              hint={t("register.phoneHint")} onChange={(e) => change(index, { phone: e.target.value })} />
          </div>
          {rowErrors[index] && <p className="text-[13px] text-danger">{t(rowErrors[index])}</p>}
          <div>
            <Button variant="secondary" size="sm" onClick={() => setRows((list) => list.filter((_, i) => i !== index))}>
              {t("common.remove")}
            </Button>
          </div>
        </fieldset>
      ))}
      <EditorButtons busy={busy} onCancel={onCancel} addLabel={rows.length < 3 ? t("contacts.add") : undefined}
        onAdd={() => setRows((list) => [...list, { fullName: "", relationship: "", phone: "" }])} />
    </form>
  );
}

// ---------------------------------------------------------------------------
// 02.08 Insurance (information only; claims come with billing)
// ---------------------------------------------------------------------------
type PolicyRow = { insurerName: string; policyNumber: string; policyHolder: string; coverage: string; validUntil: string };
const emptyPolicy: PolicyRow = { insurerName: "", policyNumber: "", policyHolder: "", coverage: "", validUntil: "" };

export function InsuranceEditor({ organizationId, record, onSaved, onConflict, onCancel }: EditorProps) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<PolicyRow[]>(
    record.insurance.length
      ? record.insurance.map((n) => ({
        insurerName: n.insurerName, policyNumber: n.policyNumber, policyHolder: n.policyHolder ?? "",
        coverage: n.coveragePercent === null ? "" : String(n.coveragePercent), validUntil: n.validUntil ?? "",
      }))
      : [{ ...emptyPolicy }]);
  const [rowErrors, setRowErrors] = useState<Record<number, TranslationKey>>({});
  const { busy, error, setError, run } = useSave(onConflict);
  const change = (index: number, patch: Partial<PolicyRow>) => setRows((list) => list.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<number, TranslationKey> = {};
    const policies: InsurancePolicy[] = [];
    rows.forEach((r, i) => {
      if (Object.values(r).every((v) => !v.trim())) return; // an empty block is ignored
      const coverage = r.coverage.trim() === "" ? null : Number(r.coverage);
      if (r.insurerName.trim().length < 2) found[i] = "error.INVALID_INSURER";
      else if (!r.policyNumber.trim()) found[i] = "error.INVALID_POLICY_NUMBER";
      else if (coverage !== null && (!Number.isInteger(coverage) || coverage < 0 || coverage > 100)) found[i] = "error.INVALID_COVERAGE";
      else policies.push({
        insurerName: r.insurerName.trim(), policyNumber: r.policyNumber.trim(), policyHolder: r.policyHolder.trim() || null,
        coveragePercent: coverage, validUntil: r.validUntil || null,
      });
    });
    setRowErrors(found);
    if (Object.keys(found).length) {
      setError("register.fixErrors");
      return;
    }
    void run(async (key) => onSaved(await setInsurance(organizationId, record, policies, key)));
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      {error && <Alert>{t(error)}</Alert>}
      <p className="text-sm text-muted">{t("insurance.intro")}</p>
      {rows.map((row, index) => (
        <fieldset key={index} className="flex flex-col gap-3 rounded-lg border border-line p-4">
          <legend className="px-1 text-sm font-semibold">{t(index === 0 ? "insurance.main" : "insurance.other", { n: index + 1 })}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t("insurance.insurer")} value={row.insurerName} maxLength={150} autoComplete="off"
              onChange={(e) => change(index, { insurerName: e.target.value })} />
            <TextField label={t("insurance.policyNumber")} value={row.policyNumber} maxLength={60} autoComplete="off"
              onChange={(e) => change(index, { policyNumber: e.target.value })} />
            <TextField label={t("insurance.holder")} hint={t("insurance.holderHint")} value={row.policyHolder} maxLength={150}
              autoComplete="off" onChange={(e) => change(index, { policyHolder: e.target.value })} />
            <TextField label={t("insurance.coverage")} hint={t("insurance.coverageHint")} type="number" inputMode="numeric"
              min={0} max={100} value={row.coverage} onChange={(e) => change(index, { coverage: e.target.value })} />
            <TextField label={t("insurance.validUntil")} type="date" lang={locale} value={row.validUntil}
              onChange={(e) => change(index, { validUntil: e.target.value })} />
          </div>
          {rowErrors[index] && <p className="text-[13px] text-danger">{t(rowErrors[index])}</p>}
          <div>
            <Button variant="secondary" size="sm" onClick={() => setRows((list) => list.filter((_, i) => i !== index))}>
              {t("common.remove")}
            </Button>
          </div>
        </fieldset>
      ))}
      <EditorButtons busy={busy} onCancel={onCancel} addLabel={rows.length < 3 ? t("insurance.add") : undefined}
        onAdd={() => setRows((list) => [...list, { ...emptyPolicy }])} />
    </form>
  );
}
