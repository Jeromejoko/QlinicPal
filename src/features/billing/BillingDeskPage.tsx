import { PageHeader } from "@/components/ui/PageHeader";
import { useRefresh } from "@/lib/use-refresh";
import { buttonClass } from "@/components/ui/styles";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { patientName } from "@/features/patients/format";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canViewBilling, listBillingVisits, type DeskVisit } from "./billing-api";
import { ApprovalsList } from "./ApprovalsList";
import { UnbilledVisits } from "./UnbilledVisits";
import { UnpaidList } from "./UnpaidList";
import { CounterBillsList } from "./CounterBillsList";
import { FinanceTabs } from "@/features/finance/FinanceTabs";
import { STATE_TONE, useMoney } from "./format";

/** UAT-13: the day's visits are read again every 5 seconds, and when the tab comes back. */
const REFRESH_MS = 5_000;

/** A date as YYYY-MM-DD in a timezone. */
const dayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

/** 04.03 / 04.09: the billing desk: a day's visits at the site and what they owe, or every invoice still owed. */
export function BillingDeskPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canViewBilling(clinic?.permissions);
  const money = useMoney();
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [visits, setVisits] = useState<DeskVisit[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [onlyDue, setOnlyDue] = useState(false);
  const [params, setParams] = useSearchParams();
  const view = (["unpaid", "approvals", "counter"] as const).find((v) => v === params.get("view")) ?? "day";
  const date = params.get("date") ?? "";
  const latest = useRef(0);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then((list) => {
      setSites(list);
      setSiteId(rememberedSite(organizationId, list));
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId || view !== "day") return;
    const request = ++latest.current;
    try {
      const list = await listBillingVisits(organizationId, siteId, date || undefined);
      if (request === latest.current) {
        setVisits(list);
        setError(null);
      }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId, view, date]);

  const read = useCallback(() => void refresh(), [refresh]);
  useRefresh(read, REFRESH_MS);

  // People without the desk (e.g. prices only) go to the price list, now in Settings.
  if (clinic && !allowed) return <Navigate to="/settings/services" replace />;
  const timeZone = sites?.find((s) => s.id === siteId)?.timezone ?? "Africa/Douala";
  const today = dayIn(timeZone);
  const setParam = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
    setVisits(null);
  };
  const tabClass = (active: boolean) =>
    `min-h-10 rounded-lg px-4 text-[15px] font-semibold ${active ? "bg-brand-soft text-brand-hover" : "text-muted hover:bg-canvas"}`;
  const time = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { timeStyle: "short", timeZone });
  const shown = (visits ?? []).filter((v) => !onlyDue || v.billingState !== "paid");
  const due = (visits ?? []).reduce((sum, v) => sum + v.dueMinor, 0);

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t("desk.views")}>
        <button type="button" className={tabClass(view === "day")} aria-pressed={view === "day"} onClick={() => setParam("view", "")}>
          {t("desk.viewDay")}
        </button>
        <button type="button" className={tabClass(view === "unpaid")} aria-pressed={view === "unpaid"} onClick={() => setParam("view", "unpaid")}>
          {t("desk.viewUnpaid")}
        </button>
        <button type="button" className={tabClass(view === "counter")} aria-pressed={view === "counter"} onClick={() => setParam("view", "counter")}>
          {t("desk.viewCounter")}
        </button>
        <button type="button" className={tabClass(view === "approvals")} aria-pressed={view === "approvals"}
          onClick={() => setParam("view", "approvals")}>
          {t("desk.viewApprovals")}
        </button>
      </div>
      {view === "unpaid" && organizationId && (<>
        <UnbilledVisits organizationId={organizationId} />
        <UnpaidList organizationId={organizationId} />
      </>)}
      {view === "approvals" && organizationId && <ApprovalsList organizationId={organizationId} />}
      {view === "counter" && organizationId && siteId && <CounterBillsList organizationId={organizationId} siteId={siteId} />}
      {view === "day" && (<>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">{date && date !== today ? t("desk.titleDay") : t("desk.title")}</h2>
          <p className="text-muted">{t("desk.intro")}</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
        <div className="w-44">
          <TextField label={t("desk.date")} type="date" max={today} value={date || today}
            onChange={(e) => setParam("date", e.target.value && e.target.value !== today ? e.target.value : "")} />
        </div>
        {sites && sites.length > 1 && (
          <div className="w-56">
            <SelectField label={t("checkin.site")} value={siteId}
              onChange={(e) => { setSiteId(e.target.value); setVisits(null); if (organizationId) rememberSite(organizationId, e.target.value); }}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
        </div>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {!visits && !error && <p className="text-muted">{t("common.loading")}</p>}
      {visits && (
        <Card className="flex flex-col gap-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[15px]" data-testid="desk-summary">
              {t(date && date !== today ? "desk.summaryDay" : "desk.summary", { count: visits.length, due: money(due, visits[0]?.currency) })}
            </p>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={onlyDue} onChange={(e) => setOnlyDue(e.target.checked)} className="size-4 accent-brand" />
              {t("desk.onlyDue")}
            </label>
          </div>
          {shown.length === 0 ? (
            <p className="text-muted">{t(visits.length > 0 ? "desk.allPaid" : date && date !== today ? "desk.emptyDay" : "desk.empty")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left">
                <thead>
                  <tr className="text-[13px] text-muted">
                    <th className="py-2 pr-3 font-semibold">{t("desk.colTicket")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("patients.colName")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("desk.colArrived")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("desk.colState")}</th>
                    <th className="py-2 pr-3 text-right font-semibold">{t("desk.colDue")}</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((v) => (
                    <tr key={v.visitId} className="border-t border-line-soft" data-testid="desk-visit">
                      <td className="py-2.5 pr-3 font-mono text-lg font-bold">{v.ticketNumber}</td>
                      <td className="py-2.5 pr-3">
                        <span className="font-semibold">{patientName(v.patient)}</span>
                        <span className="block font-mono text-[13px] text-muted">{v.patient.patientNumber}</span>
                      </td>
                      <td className="py-2.5 pr-3 text-sm text-muted">
                        {time.format(new Date(v.checkedInAt))}
                        {v.visitStatus === "cancelled" && <span className="block">{t("desk.cancelled")}</span>}
                        {v.priority === "urgent" && <span className="block"><Badge tone="danger">{t("queue.urgent")}</Badge></span>}
                      </td>
                      <td className="py-2.5 pr-3"><Badge tone={STATE_TONE[v.billingState]}>{t(`billingState.${v.billingState}`)}</Badge></td>
                      <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">{v.dueMinor > 0 ? money(v.dueMinor, v.currency) : "—"}</td>
                      <td className="py-2.5 text-right">
                        <Link to={`/finance/invoices/visits/${v.visitId}`}
                          className={buttonClass("secondary", "sm")}
                          aria-label={`${t("desk.open")} ${patientName(v.patient)}`}>
                          {t("desk.open")}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
      </>)}
    </div>
  );
}
