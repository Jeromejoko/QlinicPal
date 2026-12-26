import { PageHeader } from "@/components/ui/PageHeader";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { MoreMenu } from "@/components/ui/MoreMenu";
import { RecordSection } from "@/components/ui/RecordSection";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { PatientLabResults } from "@/features/lab/PatientLabResults";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { isTranslationKey, type TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import {
  listPatientAccess, loadRegistrationSetup, openPatientRecord,
  type AccessEntry, type PatientRecord, type RegistrationSetup,
} from "./api";
import { patientAge, patientName } from "./format";
import { Attachments } from "./Attachments";
import { EmergencyContactsEditor, InsuranceEditor } from "./RecordEditors";
import { PatientMessagesSection } from "./PatientMessagesSection";
import { RegistrationForm } from "./RegisterPatientPage";
import { CheckInForm } from "@/features/visits/CheckInForm";
import { bookUrl, canSeeAppointments } from "@/features/appointments/api";
import { PatientAppointments } from "@/features/appointments/PatientAppointments";
import { VisitHistory } from "@/features/visits/VisitHistory";
import { canReadClinical, getPatientClinical, type Clinical } from "@/features/clinical/api";
import { ClinicalCard } from "@/features/clinical/ClinicalCard";
import { ageInYears } from "@/lib/age";
import { canViewBilling, newBillPath } from "@/features/billing/billing-api";
import { PatientBillingPanel } from "@/features/billing/PatientBillingPage";
import { PatientPrescriptions } from "@/features/clinical/PatientPrescriptions";
import { canExportRecord } from "./record-export-api";
import { canExportFhir } from "@/features/interop/access";

// 02.12: the paper register block, loaded with the record's overview only.
const RegisterSection = lazy(() => import("./RegisterSection"));

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[13px] font-semibold text-muted">{label}</dt>
      <dd className="text-[15px]">{children ?? "—"}</dd>
    </div>
  );
}

type Editing = null | "details" | "contacts" | "insurance" | "messages" | "checkin";
/** UX restructure PR 7: the parts of the patient file. UAT-37: Overview is medical information and appointments; Details
 * is everything else about the person. */
const TABS = ["overview", "details", "visits", "lab", "prescriptions", "billing"] as const;
type Tab = (typeof TABS)[number];

/** A patient's record (02.05), with editing (02.06), emergency contacts (02.07) and insurance (02.08). */
export function PatientProfilePage() {
  const { t, locale } = useI18n();
  const opsText = useI18nArea("ops");
  const { clinic } = useClinic();
  const { patientId = "" } = useParams();
  const location = useLocation();
  const organizationId = clinic?.organizationId;
  const canRead = clinic?.permissions.has("patient.read") ?? false;
  const canUpdate = clinic?.permissions.has("patient.update") ?? false;
  const canSeeAccess = clinic?.permissions.has("audit.read") ?? false;
  const canCheckIn = clinic?.permissions.has("visit.checkin") ?? false;
  const canReadFiles = clinic?.permissions.has("patient.documents.read") ?? false;
  const canUploadFiles = clinic?.permissions.has("patient.documents.upload") ?? false;
  const canMerge = clinic?.permissions.has("patient.merge") ?? false;
  const [params, setParams] = useSearchParams();
  const [record, setRecord] = useState<PatientRecord | null>(null);
  const [access, setAccess] = useState<AccessEntry[] | null>(null);
  // UAT-36: the access history opens from the ⋯ menu, not at the bottom of the page.
  const [showAccess, setShowAccess] = useState(false);
  // UAT-35: the medical information, loaded once for the allergies shown on every tab.
  const [clinical, setClinical] = useState<{ id: string; clinical: Clinical | null; error: TranslationKey | null } | null>(null);
  const navigate = useNavigate();
  const [error, setError] = useState<TranslationKey | null>(null);
  // "?checkin=1" (from the registration confirmation) opens the check-in form straight away.
  // "?edit=details" (reception flow A: "Complete the record") opens the details form.
  const [editing, setEditing] = useState<Editing>(
    params.get("checkin") === "1" ? "checkin" : params.get("edit") === "details" && canUpdate ? "details" : null);
  const [setup, setSetup] = useState<RegistrationSetup | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  // Open each record once per visit, so the log shows real openings, not screen refreshes.
  const opened = useRef<string | null>(null);

  async function load(id: string) {
    if (!organizationId) return;
    const r = await openPatientRecord(organizationId, id);
    if (opened.current !== id) return; // another patient was opened meanwhile
    setRecord(r);
    // UAT-35: the medical information once (an audited opening), for the allergies on every tab and the Overview.
    if (canReadClinical(clinic?.permissions)) {
      getPatientClinical(organizationId, id).then((c) => { if (opened.current === id) setClinical({ id, clinical: c, error: null }); },
        (caught: unknown) => { if (opened.current === id) setClinical({ id, clinical: null, error: errorMessageKey(caught) }); });
    }
  }

  useEffect(() => {
    if (!organizationId || !canRead || opened.current === patientId) return;
    opened.current = patientId;
    load(patientId).catch((caught: unknown) => setError(errorMessageKey(caught)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load is recreated each render; the ids are what matter
  }, [organizationId, canRead, patientId]);


  // The details form needs the clinic's registration settings (allowed documents, birth date rule).
  useEffect(() => {
    if (editing !== "details" || setup || !organizationId) return;
    loadRegistrationSetup(organizationId).then(setSetup, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [editing, setup, organizationId]);

  if (clinic && !canRead) return <Navigate to="/patients" replace />;
  const back = `/patients${(location.state as { search?: string } | null)?.search ?? ""}`;
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const timeZone = record?.registeredSite?.timezone ?? "Africa/Douala";
  const date = new Intl.DateTimeFormat(fmt, { dateStyle: "long", timeZone: "UTC" });
  // Times in the clinic site's timezone, whatever the device's setting.
  const dateTime = new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short", timeZone });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date()); // yyyy-mm-dd at the clinic
  const editable = canUpdate && record?.status !== "merged";

  function saved(r: PatientRecord) {
    setRecord(r);
    setEditing(null);
    setNotice("edit.saved");
    if (showAccess && organizationId) void listPatientAccess(organizationId, r.id).then(setAccess, () => undefined);
  }

  // Someone else saved first: show their version and say so. Nothing of ours was saved.
  function conflict() {
    setEditing(null);
    setNotice("edit.conflict");
    load(patientId).catch((caught: unknown) => setError(errorMessageKey(caught)));
  }

  const refreshAccess = () => {
    if (showAccess && organizationId) void listPatientAccess(organizationId, patientId).then(setAccess, () => undefined);
  };
  function openAccess() {
    setShowAccess(true);
    if (organizationId) listPatientAccess(organizationId, patientId).then(setAccess, (caught: unknown) => setError(errorMessageKey(caught)));
  }

  const p = clinic?.permissions;
  const tabs = TABS.filter((x) => x === "overview" || x === "visits" || (x === "details" && !!opsText)
    || (x === "lab" && !!p?.has("lab.result.read") && canReadClinical(p))
    || (x === "prescriptions" && canReadClinical(p))
    || (x === "billing" && canViewBilling(p)));
  const asked = params.get("tab") as Tab | null;
  const tab: Tab = editing === "details" && tabs.includes("details") ? "details" : asked && tabs.includes(asked) ? asked : "overview";
  const visit = record?.activeVisit ?? null;
  // Decision 4: lab test, prescription and bill belong to a visit; without an open one, the button asks for a check-in.
  // Backlog task 9: "New bill" goes on the open visit; without one it starts a bill for the patient (certificate, copy...).
  const actions: { label: TranslationKey; to: string | null }[] = record ? [
    ...(p?.has("appointment.manage") ? [{ label: "book.button" as const,
      to: bookUrl({ id: record.id, name: patientName(record), patientNumber: record.patientNumber }) }] : []),
    ...(p?.has("lab.request") ? [{ label: "file.action.lab" as const, to: visit ? `/visits/${visit.id}/notes` : null }] : []),
    ...(p?.has("prescription.create") ? [{ label: "file.action.prescribe" as const, to: visit ? `/visits/${visit.id}/notes` : null }] : []),
    ...(p?.has("invoice.create") ? [{ label: "file.action.bill" as const,
      to: newBillPath(record.id, visit?.id ?? null) }] : []),
  ] : [];
  function needVisit() {
    setNotice("file.needVisit");
    if (canCheckIn && record?.status !== "merged") setEditing("checkin");
  }

  const editButton = (section: Exclude<Editing, null>) =>
    editable && editing === null ? (
      <Button variant="secondary" size="sm" onClick={() => { setNotice(null); setEditing(section); }}>
        {t("edit.edit")}
      </Button>
    ) : null;
  // UAT-35: allergies on file, in red at the top of every tab, for nurses and doctors.
  const allergies = clinical?.id === patientId ? (clinical.clinical?.items ?? []).filter((i) => i.kind === "allergy") : [];
  // UAT-36: the rarer actions, in ⋯.
  const menu = record && opsText ? [
    ...(record.status !== "merged" && canExportRecord(clinic?.permissions)
      ? [{ key: "print", label: t("rp.button"), onClick: () => navigate(`/patients/${record.id}/print`) }] : []),
    ...(record.status !== "merged" && canExportFhir(clinic?.permissions)
      ? [{ key: "fhir", label: t("fhir.link"), onClick: () => navigate(`/patients/${record.id}/fhir`) }] : []),
    ...(canSeeAccess ? [{ key: "access", label: t("profile.access"), onClick: openAccess }] : []),
    ...(canMerge && record.status !== "merged"
      ? [{ key: "merge", label: t("merge.fromProfile"), onClick: () => navigate(`/patients/merge?a=${record.id}`) }] : []),
  ] : [];

  const fieldLabel = (field: string) => {
    const key = `edit.field.${field}`;
    return isTranslationKey(key) ? t(key) : field;
  };
  const categoryLabel = (category: string | null) => {
    const key = `attachments.category.${category}`;
    return isTranslationKey(key) ? t(key) : "";
  };
  const describe = (a: AccessEntry) => {
    if (a.action === "patient.open") return t("profile.action.open");
    if (a.action === "patient.billing_open") return t("profile.action.billingOpen");
    if (a.action === "patient.clinical_open") return t("profile.action.clinicalOpen");
    if (a.action === "patient.vitals_record") return t("profile.action.vitalsRecord");
    if (a.action === "patient.vitals_strike") return t("profile.action.vitalsStrike");
    if (a.action === "patient.notes_open") return t("profile.action.notesOpen");
    if (a.action === "patient.note_start") return t("profile.action.noteStart");
    if (a.action === "patient.note_sign") return t("profile.action.noteSign");
    if (a.action === "patient.note_amend") return t("profile.action.noteAmend");
    if (a.action === "patient.prescription_print") return t("profile.action.prescriptionPrint");
    if (a.action === "patient.document_print") return t("profile.action.documentPrint");
    if (a.action === "patient.chronic_enrol") return t("profile.action.chronicEnrol");
    if (a.action === "patient.chronic_update") return t("profile.action.chronicUpdate");
    if (a.action === "patient.chronic_end") return t("profile.action.chronicEnd");
    if (a.action === "patient.lab_order") return t("profile.action.labOrder");
    if (a.action === "patient.lab_cancel") return t("profile.action.labCancel");
    if (a.action === "patient.lab_open") return t("profile.action.labOpen");
    if (a.action === "patient.lab_collect") return t("profile.action.labCollect");
    if (a.action === "patient.lab_reject") return t("profile.action.labReject");
    if (a.action === "patient.lab_result") return t("profile.action.labResult");
    if (a.action === "patient.lab_validate") return t("profile.action.labValidate");
    if (a.action === "patient.lab_report") return t("profile.action.labReport");
    if (a.action === "patient.lab_results_open") return t("profile.action.labResultsOpen");
    if (a.action === "patient.prescriptions_open") return t("profile.action.prescriptionsOpen");
    if (a.action === "patient.record_export") return t("profile.action.recordExport");
    if (a.action === "patient.fhir_export") return t("profile.action.fhirExport");
    if (a.action === "fhir.read") return t("profile.action.fhirRead");
    if (a.action === "patient.no_known_allergies") return t("profile.action.noKnownAllergies");
    if (a.action.startsWith("patient.background_") && isTranslationKey(`clinicalKind.${a.section}`)) {
      return t(`profile.action.${a.action.slice("patient.background_".length)}Background` as TranslationKey,
        { kind: t(`clinicalKind.${a.section}` as TranslationKey) });
    }
    if (a.action === "patient.register") return t("profile.action.register");
    if (a.action === "patient.document_add") return t("profile.action.documentAdd", { category: categoryLabel(a.section) });
    if (a.action === "patient.document_open") return t("profile.action.documentOpen", { category: categoryLabel(a.section) });
    if (a.action === "patient.document_remove") return t("profile.action.documentRemove");
    if (a.action === "patient.merged_into") return t("profile.action.mergedInto");
    if (a.section === "merge") return t("profile.action.merge");
    if (a.section === "emergency_contacts") return t("profile.action.contacts");
    if (a.section === "insurance") return t("profile.action.insurance");
    if (a.section === "messages") return t("profile.action.messages");
    if (a.fields.length) return t("profile.action.fields", { fields: a.fields.filter((f) => f !== "dob_is_estimated").map(fieldLabel).join(", ") });
    return t("profile.action.other");
  };

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Link to={back} className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline">← {t("profile.back")}</Link>
      {error && <Alert>{t(error === "error.NOT_FOUND" ? "profile.notFound" : error)}</Alert>}
      {!record && !error && <p className="text-muted">{t("common.loading")}</p>}
      {record && (
        <>
          <PageHeader title={patientName(record)}
            badges={(record.status !== "active" || record.registeredAtLab || (opsText && record.status === "active" && !record.addressText?.trim())) && (
              <>
                {record.status !== "active" && <Badge tone="danger">{t(`profile.status.${record.status}`)}</Badge>}
                {record.registeredAtLab && <Badge tone="neutral">{t("profile.registeredAtLab")}</Badge>}
                {/* Reception flow A: no address = "Incomplete". */}
                {opsText && record.status === "active" && !record.addressText?.trim() && (
                  <span title={t("incomplete.why")}><Badge tone="warning" data-testid="profile-incomplete">{t("incomplete.badge")}</Badge></span>
                )}
              </>
            )}
            action={<MoreMenu label={t("rec.more")} title={t("rec.more")} items={menu} />}>
            <p className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-muted">
              <span className="font-mono text-[15px] font-semibold text-ink" data-testid="profile-number">{record.patientNumber}</span>
              <span>{t(`patients.sex.${record.sex}`)}</span>
              <span>{patientAge(t, record)}</span>
              {record.phone && <span>{formatPhone(record.phone)}</span>}
            </p>
            {/* UX restructure PR 7: the actions on this patient. Lab test, Prescribe and Bill open the current visit. */}
            {record.status === "active" && actions.length > 0 && (
              <div className="flex flex-wrap gap-3 pt-1" data-testid="patient-actions">
                {actions.map((a, i) => (a.to ? (
                  <Link key={a.label} to={a.to} className={buttonClass(i === 0 ? "primary" : "secondary")}>{t(a.label)}</Link>
                ) : (
                  <Button key={a.label} variant={i === 0 ? "primary" : "secondary"} onClick={needVisit}>{t(a.label)}</Button>
                )))}
              </div>
            )}
          </PageHeader>

          {showAccess && (
            <RecordSection title={t("profile.access")} data-testid="access-history"
              action={<Button variant="secondary" size="sm" onClick={() => setShowAccess(false)}>{t("imp.preview.close")}</Button>}>
              <p className="text-sm text-muted">{t("profile.accessHint")}</p>
              {!access && <p className="text-muted">{t("common.loading")}</p>}
              {access && (
                <ul className="flex flex-col divide-y divide-line-soft">
                  {access.map((a, i) => (
                    <li key={i} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                      <span><span className="font-semibold">{a.actorName}</span> · {describe(a)}</span>
                      <span className="text-muted">{dateTime.format(new Date(a.occurredAt))}</span>
                    </li>
                  ))}
                </ul>
              )}
            </RecordSection>
          )}

          {notice && (
            <div role="status" className={`rounded-lg px-4 py-3 text-[15px] ${notice === "edit.conflict" || notice === "file.needVisit" ? "bg-danger-soft text-danger" : "bg-success-soft text-success"}`}>
              {t(notice)}
            </div>
          )}
          {record.activeVisit ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand/30 bg-brand-soft px-4 py-3" data-testid="active-visit">
              <span className="text-[15px]">
                <span className="font-semibold">{t("visit.ticket", { n: record.activeVisit.ticketNumber })}</span>
                {" · "}{t(record.activeVisit.status === "in_care" ? "visit.inCare" : record.activeVisit.waitingFor === "doctor" ? "visit.waitingDoctor" : record.activeVisit.waitingFor === "lab" ? "visit.waitingLab" : "visit.waitingNurse")}
                {" · "}{record.activeVisit.facilityName}
                {" · "}{t("visit.since", { time: dateTime.format(new Date(record.activeVisit.checkedInAt)) })}
                {record.activeVisit.priority === "urgent" && <> {" "}<Badge tone="danger">{t("queue.urgent")}</Badge></>}
              </span>
              <Link to="/visits" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">{t("visit.openQueue")}</Link>
            </div>
          ) : editing === "checkin" && organizationId ? (
            <Card className="flex flex-col gap-4 p-5">
              <h2 className="text-lg font-bold">{t("checkin.title")}</h2>
              <CheckInForm organizationId={organizationId} patientId={record.id}
                onDone={(v, siteName) => {
                  setRecord({ ...record, activeVisit: { ...v, facilityName: siteName } });
                  setEditing(null);
                  setNotice("checkin.done");
                  setParams({}, { replace: true });
                }}
                onCancel={() => { setEditing(null); setParams({}, { replace: true }); }} />
            </Card>
          ) : canCheckIn && record.status !== "merged" && editing === null ? (
            <div>
              <Button onClick={() => { setNotice(null); setEditing("checkin"); }}>{t("checkin.button")}</Button>
            </div>
          ) : null}

          {record.status === "merged" && record.mergedIntoNumber && (
            <Alert>{t("profile.mergedInto", { number: record.mergedIntoNumber })}</Alert>
          )}

          {/* UAT-35: just above the tabs, so it heads every tab. */}
          {opsText && allergies.length > 0 && (
            <p role="note" className="rounded-lg border-2 border-danger bg-danger-soft px-4 py-2.5 text-[15px] font-semibold text-danger"
              data-testid="allergy-banner">
              {t("rec.allergies", { list: allergies.map((a) => a.severity === "severe" ? `${a.label} (${t("severity.severe")})` : a.label).join(", ") })}
            </p>
          )}

          {/* Never silent: no banner must mean no allergy on file, not a failed download. */}
          {opsText && clinical?.id === patientId && clinical.error && (
            <div data-testid="allergies-unknown"><Alert>{t("rec.allergiesUnknown")}</Alert></div>
          )}

          {tabs.length > 1 && editing === null && (
            <nav aria-label={t("file.tabs")} className="flex gap-1 overflow-x-auto border-b border-line print:hidden">
              {tabs.map((x) => (
                <Link key={x} to={x === "overview" ? "?" : `?tab=${x}`} replace state={location.state}
                  aria-current={x === tab ? "page" : undefined}
                  className={`-mb-px flex min-h-11 shrink-0 items-center border-b-2 px-3 text-[15px] ${
                    x === tab ? "border-brand font-semibold text-brand-hover" : "border-transparent text-muted hover:text-ink"}`}>
                  {x === "details" ? t("rec.tabDetails") : t(`file.tab.${x}`)}
                </Link>
              ))}
            </nav>
          )}

          {tab === "overview" && (
            <>
            {organizationId && canReadClinical(clinic?.permissions) && editing === null && (
              <ClinicalCard key={record.id} organizationId={organizationId} patientId={record.id}
                ageYears={record.dateOfBirth ? ageInYears(record.dateOfBirth) : null}
                activeVisit={record.status !== "merged" && record.activeVisit
                  ? { id: record.activeVisit.id, ticketNumber: record.activeVisit.ticketNumber } : null}
                canWrite={record.status !== "merged" && (clinic?.permissions.has("clinical.write") ?? false)}
                canRecordVitals={clinic?.permissions.has("triage.record") ?? false}
                canManageChronic={record.status !== "merged" && (clinic?.permissions.has("clinical.write") ?? false)
                  && (clinic?.permissions.has("visit.close_clinical") ?? false)}
                startOnVitals={location.hash === "#vitals"}
                loaded={clinical?.id === record.id ? clinical : { clinical: null, error: null }}
                onLoaded={(c) => setClinical({ id: record.id, clinical: c, error: null })} />
            )}

            {record.status !== "merged" && organizationId && canSeeAppointments(clinic?.permissions) && editing === null && (
              <PatientAppointments organizationId={organizationId} canBook={clinic?.permissions.has("appointment.manage") ?? false}
                patient={{ id: record.id, name: patientName(record), patientNumber: record.patientNumber,
                  familyName: record.familyName, givenNames: record.givenNames, phone: record.phone ?? null }} />
            )}
            </>
          )}

          {tab === "details" && (
            <>
            {editing === "details" ? (
              <Card className="flex flex-col gap-4 p-5">
                <h2 className="text-lg font-bold">{t("edit.title")}</h2>
                {!setup && <p className="text-muted">{t("common.loading")}</p>}
                {setup && organizationId && (
                  <RegistrationForm organizationId={organizationId} setup={setup} canSearch={false} editing={record}
                    onSaved={saved} onConflict={conflict}
                    cancel={<Button variant="secondary" onClick={() => setEditing(null)}>{t("common.cancel")}</Button>} />
                )}
              </Card>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                <RecordSection title={t("profile.identity")} action={editButton("details")}>
                  <dl className="grid gap-4 sm:grid-cols-2">
                    <Detail label={t("register.familyName")}>{record.familyName}</Detail>
                    <Detail label={t("register.givenNames")}>{record.givenNames}</Detail>
                    <Detail label={t("register.sex")}>{t(`patients.sex.${record.sex}`)}</Detail>
                    <Detail label={t("register.dateOfBirth")}>
                      {record.dateOfBirth
                        ? record.dobIsEstimated
                          ? t("profile.estimatedFrom", { age: patientAge(t, record) })
                          : date.format(new Date(`${record.dateOfBirth}T00:00:00Z`))
                        : null}
                    </Detail>
                    <Detail label={t("register.occupation")}>{record.occupation}</Detail>
                    <Detail label={t("register.language")}>
                      {record.preferredLanguage ? t(record.preferredLanguage === "fr" ? "profile.langFr" : "profile.langEn") : null}
                    </Detail>
                  </dl>
                </RecordSection>

                <RecordSection title={t("profile.contact")} action={editButton("details")}>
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
                </RecordSection>

                <RecordSection title={t("profile.documents")} action={editButton("details")}
                  status={record.identifiers.length === 0 ? <span className="text-muted">{t("profile.noDocuments")}</span> : null}>
                  {record.identifiers.length === 0 ? null : (
                    <dl className="grid gap-4 sm:grid-cols-2">
                      {record.identifiers.map((d) => (
                        <Detail key={d.id} label={t(`identifier.${d.type}`)}><span className="font-mono">{d.value}</span></Detail>
                      ))}
                    </dl>
                  )}
                </RecordSection>

                <RecordSection title={t("profile.registration")}>
                  <dl className="grid gap-4 sm:grid-cols-2">
                    <Detail label={t("profile.registeredOn")}>{dateTime.format(new Date(record.createdAt))}</Detail>
                    <Detail label={t("profile.registeredAt")}>{record.registeredSite?.name}</Detail>
                    <Detail label={t("profile.registeredBy")}>{record.registeredBy}</Detail>
                    {record.rowVersion > 1 && (
                      <Detail label={t("profile.lastChange")}>
                        {dateTime.format(new Date(record.updatedAt))}{record.updatedBy ? ` · ${record.updatedBy}` : ""}
                      </Detail>
                    )}
                  </dl>
                </RecordSection>
              </div>
            )}

            <RecordSection title={t("contacts.title")} action={editButton("contacts")}
              status={record.emergencyContacts.length === 0 && editing !== "contacts" ? <span className="text-muted">{t("contacts.none")}</span> : null}>
              {editing === "contacts" && organizationId ? (
                <EmergencyContactsEditor organizationId={organizationId} record={record} onSaved={saved}
                  onConflict={conflict} onCancel={() => setEditing(null)} />
              ) : record.emergencyContacts.length === 0 ? null : (
                <ol className="flex flex-col divide-y divide-line-soft">
                  {record.emergencyContacts.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                      <span><span className="font-semibold">{c.fullName}</span> · {t(`relationship.${c.relationship}`)}</span>
                      <a className="underline" href={`tel:${c.phone}`}>{formatPhone(c.phone)}</a>
                    </li>
                  ))}
                </ol>
              )}
            </RecordSection>

            {organizationId && (
              <PatientMessagesSection organizationId={organizationId} record={record} canUpdate={canUpdate} timeZone={timeZone}
                onSaved={saved} onConflict={conflict} />
            )}

            <RecordSection title={t("insurance.title")} action={editButton("insurance")}
              status={record.insurance.length === 0 && editing !== "insurance" ? <span className="text-muted">{t("insurance.none")}</span> : null}>
              {editing === "insurance" && organizationId ? (
                <InsuranceEditor organizationId={organizationId} record={record} onSaved={saved}
                  onConflict={conflict} onCancel={() => setEditing(null)} />
              ) : record.insurance.length === 0 ? null : (
                <ul className="flex flex-col gap-3">
                  {record.insurance.map((n, index) => {
                    const expired = n.validUntil !== null && n.validUntil < today;
                    return (
                      <li key={n.id} className="rounded-lg border border-line p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">{n.insurerName}</span>
                          {index === 0 && record.insurance.length > 1 && <Badge tone="neutral">{t("insurance.mainBadge")}</Badge>}
                          {expired && <Badge tone="danger">{t("insurance.expired")}</Badge>}
                        </div>
                        <dl className="mt-3 grid gap-3 sm:grid-cols-4">
                          <Detail label={t("insurance.policyNumber")}><span className="font-mono">{n.policyNumber}</span></Detail>
                          <Detail label={t("insurance.holder")}>{n.policyHolder ?? t("insurance.holderSelf")}</Detail>
                          <Detail label={t("insurance.coverage")}>{n.coveragePercent === null ? null : `${n.coveragePercent} %`}</Detail>
                          <Detail label={t("insurance.validUntil")}>
                            {n.validUntil ? date.format(new Date(`${n.validUntil}T00:00:00Z`)) : t("insurance.noEnd")}
                          </Detail>
                        </dl>
                      </li>
                    );
                  })}
                </ul>
              )}
            </RecordSection>

            {organizationId && (canRead || canUploadFiles) && (
              <Suspense fallback={null}>
                <RegisterSection organizationId={organizationId} patientId={record.id} canUpdate={canUpdate} canReadFiles={canReadFiles}
                  canUploadFiles={canUploadFiles} closed={record.status === "merged"} dateTime={dateTime} onChange={refreshAccess} />
              </Suspense>
            )}

            {organizationId && (
              <Attachments organizationId={organizationId} patientId={record.id} canRead={canReadFiles} canUpload={canUploadFiles}
                closed={record.status === "merged"} dateTime={dateTime} onChange={refreshAccess} />
            )}
            </>
          )}

          {tab === "visits" && organizationId && editing === null && <VisitHistory organizationId={organizationId} patientId={record.id} />}

          {tab === "lab" && organizationId && editing === null && (
            <PatientLabResults organizationId={organizationId} patientId={record.id} onOpened={refreshAccess} />
          )}

          {tab === "prescriptions" && organizationId && editing === null && (
            <PatientPrescriptions organizationId={organizationId} patientId={record.id} onOpened={refreshAccess} />
          )}

          {tab === "billing" && organizationId && editing === null && (
            <PatientBillingPanel organizationId={organizationId} patientId={record.id} onOpened={refreshAccess} />
          )}
        </>
      )}
    </div>
  );
}
