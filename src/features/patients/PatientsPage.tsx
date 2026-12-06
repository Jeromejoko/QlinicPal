import { useCallback, useEffect, useState } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { loadRecentPatients, type PatientSummary } from "./api";
import { patientAge, patientName } from "./format";

/** Patients: most recent registrations, and the way in to registering a new patient. */
export function PatientsPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const canRead = clinic?.permissions.has("patient.read") ?? false;
  const canCreate = clinic?.permissions.has("patient.create") ?? false;
  const [patients, setPatients] = useState<PatientSummary[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId || !canRead) return;
    try {
      setPatients(await loadRecentPatients(organizationId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, canRead]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !canRead && !canCreate) return <Navigate to="/staff" replace />;
  const dateFormat = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium" });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[26px] font-bold">{t("patients.title")}</h1>
        {canCreate && (
          <Link to="/patients/new"
            className="inline-flex min-h-11 items-center rounded-lg bg-brand px-4.5 text-[15px] font-semibold text-white hover:bg-brand-hover">
            {t("patients.register")}
          </Link>
        )}
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {canRead && (
        <Card className="overflow-x-auto">
          <h2 className="px-5 pt-4 text-sm font-semibold text-muted">{t("patients.recent")}</h2>
          <table className="mt-2 w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="text-left text-[13px] text-muted">
                <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colNumber")}</th>
                <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colName")}</th>
                <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colSexAge")}</th>
                <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colPhone")}</th>
                <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colRegistered")}</th>
              </tr>
            </thead>
            <tbody>
              {!patients && (
                <tr><td colSpan={5} className="px-5 py-6 text-muted">{t("common.loading")}</td></tr>
              )}
              {patients?.length === 0 && (
                <tr><td colSpan={5} className="px-5 py-6 text-muted">{t("patients.empty")}</td></tr>
              )}
              {patients?.map((p) => (
                <tr key={p.id}>
                  <td className="border-b border-line-soft px-5 py-3 font-mono text-[13px]">{p.patientNumber}</td>
                  <td className="border-b border-line-soft px-5 py-3 font-semibold">{patientName(p)}</td>
                  <td className="border-b border-line-soft px-5 py-3">{t(`patients.sex.${p.sex}`)} · {patientAge(t, p)}</td>
                  <td className="border-b border-line-soft px-5 py-3">{formatPhone(p.phone)}</td>
                  <td className="border-b border-line-soft px-5 py-3 text-muted">{dateFormat.format(new Date(p.createdAt))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {!canRead && canCreate && <p className="text-muted">{t("patients.registerOnly")}</p>}
    </div>
  );
}
