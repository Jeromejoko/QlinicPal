import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { listPatientAccess, openPatientRecord, type AccessEntry, type PatientRecord } from "./api";
import { patientAge, patientName } from "./format";

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[13px] font-semibold text-muted">{label}</dt>
      <dd className="text-[15px]">{children ?? "—"}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="flex flex-col gap-4 p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </Card>
  );
}

/** A patient's record (02.05). Opening it is logged on the server. */
export function PatientProfilePage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const { patientId = "" } = useParams();
  const location = useLocation();
  const organizationId = clinic?.organizationId;
  const canRead = clinic?.permissions.has("patient.read") ?? false;
  const canSeeAccess = clinic?.permissions.has("audit.read") ?? false;
  const [record, setRecord] = useState<PatientRecord | null>(null);
  const [access, setAccess] = useState<AccessEntry[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  // Open each record once per visit, so the log shows real openings, not screen refreshes.
  const opened = useRef<string | null>(null);

  useEffect(() => {
    if (!organizationId || !canRead || opened.current === patientId) return;
    opened.current = patientId;
    openPatientRecord(organizationId, patientId)
      .then(async (r) => {
        if (opened.current !== patientId) return; // another patient was opened meanwhile
        setRecord(r);
        if (canSeeAccess) setAccess(await listPatientAccess(organizationId, patientId));
      })
      .catch((caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, canRead, canSeeAccess, patientId]);

  if (clinic && !canRead) return <Navigate to="/patients" replace />;
  const back = `/patients${(location.state as { search?: string } | null)?.search ?? ""}`;
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const date = new Intl.DateTimeFormat(fmt, { dateStyle: "long" });
  // Times in the clinic site's timezone, whatever the device's setting.
  const dateTime = new Intl.DateTimeFormat(fmt, {
    dateStyle: "medium", timeStyle: "short", timeZone: record?.registeredSite?.timezone ?? "Africa/Douala",
  });

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Link to={back} className="self-start text-sm font-semibold text-brand-hover underline">← {t("profile.back")}</Link>
      {error && <Alert>{t(error === "error.NOT_FOUND" ? "profile.notFound" : error)}</Alert>}
      {!record && !error && <p className="text-muted">{t("common.loading")}</p>}
      {record && (
        <>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-[26px] font-bold">{patientName(record)}</h1>
              {record.status !== "active" && <Badge tone="danger">{t(`profile.status.${record.status}`)}</Badge>}
            </div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
              <span className="font-mono text-[15px] font-semibold text-ink" data-testid="profile-number">{record.patientNumber}</span>
              <span>{t(`patients.sex.${record.sex}`)}</span>
              <span>{patientAge(t, record)}</span>
              {record.phone && <span>{formatPhone(record.phone)}</span>}
            </p>
          </div>

          {record.status === "merged" && record.mergedIntoNumber && (
            <Alert>{t("profile.mergedInto", { number: record.mergedIntoNumber })}</Alert>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Section title={t("profile.identity")}>
              <dl className="grid gap-4 sm:grid-cols-2">
                <Detail label={t("register.familyName")}>{record.familyName}</Detail>
                <Detail label={t("register.givenNames")}>{record.givenNames}</Detail>
                <Detail label={t("register.sex")}>{t(`patients.sex.${record.sex}`)}</Detail>
                <Detail label={t("register.dateOfBirth")}>
                  {record.dateOfBirth
                    ? record.dobIsEstimated
                      ? t("profile.estimatedFrom", { age: patientAge(t, record) })
                      : date.format(new Date(`${record.dateOfBirth}T12:00:00`))
                    : null}
                </Detail>
                <Detail label={t("register.occupation")}>{record.occupation}</Detail>
                <Detail label={t("register.language")}>
                  {record.preferredLanguage ? t(record.preferredLanguage === "fr" ? "profile.langFr" : "profile.langEn") : null}
                </Detail>
              </dl>
            </Section>

            <Section title={t("profile.contact")}>
              <dl className="grid gap-4 sm:grid-cols-2">
                <Detail label={t("register.phonePrimary")}>
                  {record.phone && <a className="underline" href={`tel:${record.phone}`}>{formatPhone(record.phone)}</a>}
                </Detail>
                <Detail label={t("register.phoneSecondary")}>
                  {record.phoneSecondary && <a className="underline" href={`tel:${record.phoneSecondary}`}>{formatPhone(record.phoneSecondary)}</a>}
                </Detail>
                <Detail label={t("settings.address")}>{record.addressText}</Detail>
                <Detail label={t("register.city")}>{record.city}</Detail>
              </dl>
            </Section>

            <Section title={t("profile.documents")}>
              {record.identifiers.length === 0 ? (
                <p className="text-muted">{t("profile.noDocuments")}</p>
              ) : (
                <dl className="grid gap-4 sm:grid-cols-2">
                  {record.identifiers.map((d) => (
                    <Detail key={d.id} label={t(`identifier.${d.type}`)}><span className="font-mono">{d.value}</span></Detail>
                  ))}
                </dl>
              )}
            </Section>

            <Section title={t("profile.registration")}>
              <dl className="grid gap-4 sm:grid-cols-2">
                <Detail label={t("profile.registeredOn")}>{dateTime.format(new Date(record.createdAt))}</Detail>
                <Detail label={t("profile.registeredAt")}>{record.registeredSite?.name}</Detail>
                <Detail label={t("profile.registeredBy")}>{record.registeredBy}</Detail>
              </dl>
            </Section>
          </div>

          <Section title={t("profile.visits")}>
            <p className="text-muted">{t("profile.visitsSoon")}</p>
          </Section>

          {access && (
            <Section title={t("profile.access")}>
              <p className="text-sm text-muted">{t("profile.accessHint")}</p>
              <ul className="flex flex-col divide-y divide-line-soft">
                {access.map((a, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                    <span><span className="font-semibold">{a.actorName}</span> · {t(a.action === "patient.open" ? "profile.action.open" : a.action === "patient.register" ? "profile.action.register" : "profile.action.other")}</span>
                    <span className="text-muted">{dateTime.format(new Date(a.occurredAt))}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
