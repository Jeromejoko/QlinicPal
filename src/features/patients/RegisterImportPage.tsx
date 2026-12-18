import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { SelectField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { loadRegistrationSetup, type RegistrationSetup } from "./api";
import RegisterImportForm from "./RegisterImportForm";

/** 02.12: "Add from register", beside "Register a patient". After saving, the new or chosen record opens. */
export function RegisterImportPage() {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const { clinic } = useClinic();
  const navigate = useNavigate();
  const [setup, setSetup] = useState<RegistrationSetup | null>(null);
  const [facilityId, setFacilityId] = useState("");
  const [loadError, setLoadError] = useState<TranslationKey | null>(null);
  const organizationId = clinic?.organizationId;

  useEffect(() => {
    if (!organizationId) return;
    loadRegistrationSetup(organizationId).then((s) => { setSetup(s); setFacilityId(s.sites[0]?.id ?? ""); },
      (caught: unknown) => setLoadError(errorMessageKey(caught)));
  }, [organizationId]);

  if (clinic && !(clinic.permissions.has("patient.create") && clinic.permissions.has("patient.read"))) {
    return <Navigate to="/patients" replace />;
  }
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <Link to="/patients" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:text-brand-hover">← {t("patients.title")}</Link>
        {ready && <h1 className="text-2xl font-bold">{t("imp.pageTitle")}</h1>}
      </div>
      {loadError && <Alert>{t(loadError)}</Alert>}
      {setup && setup.sites.length > 1 && (
        <div className="max-w-sm">
          <SelectField label={t("register.site")} hint={t("register.siteHint")} value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
            {setup.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
          </SelectField>
        </div>
      )}
      {organizationId && setup && facilityId && (
        <RegisterImportForm key={facilityId} organizationId={organizationId} facilityId={facilityId} knownCountry={setup.countryCode}
          onDone={(p) => navigate(`/patients/${p.id}`, { state: { imported: p.patientNumber } })}
          onCancel={() => navigate("/patients")} />
      )}
    </div>
  );
}
