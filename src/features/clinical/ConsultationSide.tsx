import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { getPatientClinical, type Clinical } from "./api";
import { programmeName } from "./chronic-format";
import { ChronicSection, PastDiagnoses } from "./ChronicSection";
import { Allergies, chartTargets, ItemList } from "./ClinicalCard";
import type { VisitNotes } from "./notes-api";
import { SidePart, textLink } from "./parts";
import { TrendCharts } from "./TrendCharts";
import { useVitalTiles, VitalsForm, VitalsSection } from "./VitalsSection";

/**
 * Beside the note: allergies (with current medicines and long-term illnesses under them, decision C), the latest vital signs
 * and the visit before this one. Everything else about the patient opens over the page, so what is being written stays.
 */
export function ConsultationSide({ organizationId, patientId, ageYears, activeVisit, rights, lastVisit, timezone }: {
  organizationId: string; patientId: string; ageYears: number | null; activeVisit: { id: string; ticketNumber: number } | null;
  rights: { write: boolean; vitals: boolean; chronic: boolean }; lastVisit: VisitNotes["lastVisit"]; timezone: string;
}) {
  const { t, locale } = useI18n();
  const [clinical, setClinical] = useState<Clinical | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [open, setOpen] = useState<"allergies" | "record" | "vitals" | "history" | null>(null);
  useEffect(() => {
    getPatientClinical(organizationId, patientId).then(setClinical, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, patientId]);
  const tiles = useVitalTiles(ageYears);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!clinical) return <p className="text-muted">{t("common.loading")}</p>;
  const allergies = clinical.items.filter((i) => i.kind === "allergy");
  const takes = clinical.items.filter((i) => i.kind === "medication" && i.status !== "stopped").map((i) => i.label);
  const illnesses = [...new Set([
    ...clinical.chronic.filter((c) => !c.endedAt).map((c) => programmeName(t, c)),
    ...clinical.items.filter((i) => i.kind === "condition" && i.status !== "past").map((i) => i.label)])];
  const latest = clinical.vitals.find((v) => !v.struckAt) ?? null;
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const link = (label: TranslationKey, which: NonNullable<typeof open>, about: TranslationKey) => (
    <button type="button" className={`${textLink} text-sm`} aria-label={`${t(label)} · ${t(about)}`} onClick={() => setOpen(which)}>{t(label)}</button>
  );
  const close = () => setOpen(null);

  return (
    <aside data-testid="consultation-side" className="flex flex-col gap-6" aria-label={t("clinical.title")}>
      <SidePart title={t("clinical.allergies")} testId="side-allergies"
        action={rights.write ? link("cons.change", "allergies", "clinical.allergies") : null}>
        {allergies.length > 0 ? (
          <p className="flex flex-wrap gap-1.5">{allergies.map((a) => <Badge key={a.id} tone="danger">{a.label}</Badge>)}</p>
        ) : clinical.noKnownAllergies ? <p className="text-[15px]">{t("clinical.nka")}</p>
          : <p className="text-[15px] font-semibold text-danger" data-testid="allergies-not-asked">{t("clinical.notAsked")}</p>}
        {(takes.length > 0 || illnesses.length > 0) && (
          <p className="text-[15px] text-muted" data-testid="side-background">
            {[takes.length ? t("cons.takes", { list: takes.join(", ") }) : null,
              illnesses.length ? t("cons.illnesses", { list: illnesses.join(", ") }) : null].filter(Boolean).join(" · ")}
          </p>
        )}
        <button type="button" className={`${textLink} self-start text-[15px]`} onClick={() => setOpen("history")}>{t("clinical.history")}</button>
      </SidePart>

      <SidePart title={t("cons.vitals")} testId="side-vitals"
        action={rights.vitals && activeVisit ? link("cons.record", "record", "cons.vitals") : null}>
        {latest ? (
          <dl className="flex flex-col gap-1.5 text-[15px]">
            {tiles(latest).map((x) => (
              <div key={x.key} className="flex items-baseline justify-between gap-4" data-testid={`vital-${x.key}`}>
                <dt className="text-muted">{x.label}</dt>
                <dd className="flex items-baseline gap-1.5 font-semibold tabular-nums">
                  {x.mark && <Badge tone="danger">{t(x.mark === "high" ? "vitals.high" : "vitals.low")}</Badge>}
                  <span>{x.value}{x.key !== "bp" && x.unit && ` ${x.unit}`}</span>
                </dd>
              </div>
            ))}
            {activeVisit && latest.visitId !== activeVisit.id && (
              <p className="text-sm text-muted">{t("cons.vitalsFrom", { date: new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: timezone })
                .format(new Date(latest.recordedAt)) })}</p>
            )}
          </dl>
        ) : <p className="text-[15px] text-muted">{t("vitals.none")}</p>}
        {clinical.vitals.length > 0 && (
          <button type="button" className={`${textLink} self-start text-[15px]`} onClick={() => setOpen("vitals")}>{t("cons.allVitals")}</button>
        )}
      </SidePart>

      <SidePart title={t("cons.lastVisit")} testId="side-last-visit">
        <p className="text-[15px] text-muted">
          {!lastVisit ? t("cons.firstVisit") : [
            `${new Intl.DateTimeFormat(fmt, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${lastVisit.date}T12:00:00Z`))}, ${
              t(`visitType.${lastVisit.visitType as "consultation"}`).toLocaleLowerCase(fmt)}.`,
            lastVisit.diagnoses.length ? `${lastVisit.diagnoses.join(", ")}.` : lastVisit.complaint ? `${lastVisit.complaint.replace(/[.\s]+$/, "")}.` : null,
            lastVisit.medicines === null ? null : lastVisit.medicines.length ? `${lastVisit.medicines.join(", ")}.` : t("cons.noNewMedicine"),
          ].filter(Boolean).join(" ")}
        </p>
        <Link to={`/patients/${patientId}?tab=visits`} className={`${textLink} self-start text-[15px]`}>{t("cons.seeVisits")}</Link>
      </SidePart>

      {open === "allergies" && (
        <FlowDialog title={t("clinical.allergies")} onClose={close} testId="allergies-dialog" wide>
          <Allergies organizationId={organizationId} patientId={patientId} clinical={clinical} canWrite={rights.write} onChange={setClinical} />
        </FlowDialog>
      )}
      {open === "record" && activeVisit && (
        <FlowDialog title={t("vitals.record")} onClose={close} testId="vitals-dialog" wide>
          <VitalsForm organizationId={organizationId} visit={activeVisit} onSaved={(c) => { setClinical(c); close(); }} onCancel={close} />
        </FlowDialog>
      )}
      {open === "vitals" && (
        <FlowDialog title={t("cons.vitals")} onClose={close} testId="all-vitals-dialog" wide>
          <VitalsSection organizationId={organizationId} clinical={clinical} ageYears={ageYears} activeVisit={null} canRecord={false}
            startOpen={false} onChange={setClinical} />
          <TrendCharts vitals={clinical.vitals} targets={chartTargets(clinical)} />
        </FlowDialog>
      )}
      {open === "history" && (
        <FlowDialog title={t("clinical.history")} onClose={close} testId="history-side" wide>
          <ItemList organizationId={organizationId} patientId={patientId} kinds={["medication"]} title="clinical.medications"
            empty="clinical.noMedications" clinical={clinical} canWrite={rights.write} onChange={setClinical} />
          <ItemList organizationId={organizationId} patientId={patientId} kinds={["condition", "surgery", "family"]} title="clinical.history"
            empty="clinical.noHistory" clinical={clinical} canWrite={rights.write} onChange={setClinical} />
          <ChronicSection organizationId={organizationId} patientId={patientId} clinical={clinical} canManage={rights.chronic} onChange={setClinical} />
          <PastDiagnoses clinical={clinical} />
        </FlowDialog>
      )}
    </aside>
  );
}
