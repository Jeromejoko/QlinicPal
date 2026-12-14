import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { patientName } from "@/features/patients/format";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  addInvoiceItem, canViewBilling, getPatientBill, issueInvoice, removeInvoiceItem, startPatientBill, type PatientBill,
} from "./billing-api";
import { listServices, type Service } from "./services-api";
import { useMoney } from "./format";
import { InvoiceCard } from "./VisitBillingPage";

/** Backlog task 9: "New bill" for a patient without an open visit: choose the site (when there are several), then bill. */
export function NewPatientBillPage() {
  const [params] = useSearchParams();
  const patientId = params.get("patient") ?? "";
  const { t } = useI18n();
  const ready = useI18nArea("billing");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const navigate = useNavigate();
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const requestKey = useRef(newIdempotencyKey());
  const allowed = !!clinic?.permissions.has("invoice.create");

  const start = useCallback(async (site: string) => {
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      const invoice = await startPatientBill(organizationId, site, patientId, requestKey.current);
      rememberSite(organizationId, site);
      navigate(`/finance/invoices/bills/${invoice.id}`, { replace: true });
    } catch (caught) {
      setError(errorMessageKey(caught));
      requestKey.current = newIdempotencyKey();
      setBusy(false);
    }
  }, [organizationId, patientId, navigate]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then((list) => {
      setSites(list);
      const remembered = rememberedSite(organizationId, list);
      setSiteId(remembered);
      // One site: nothing to choose, the bill starts at once.
      if (list.length === 1) void start(remembered);
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed, start]);

  if (clinic && !allowed) return <Navigate to={`/patients/${patientId}`} replace />;
  if (!ready) return null;

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <Link to={`/patients/${patientId}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
        ← {t("patientBill.backToFile")}
      </Link>
      <h1 className="text-[26px] font-bold">{t("patientBill.newTitle")}</h1>
      {error && <Alert>{t(error)}</Alert>}
      {!sites && !error && <p className="text-muted">{t("common.loading")}</p>}
      {sites && sites.length > 1 && (
        <Card className="flex flex-col gap-4 p-5">
          <p className="text-muted">{t("patientBill.newIntro")}</p>
          <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          <div>
            <Button disabled={busy || !siteId} onClick={() => void start(siteId)}>{t("patientBill.start")}</Button>
          </div>
        </Card>
      )}
      {sites && sites.length === 1 && busy && <p className="text-muted">{t("common.loading")}</p>}
    </div>
  );
}

/** Backlog task 9: one bill for a patient, not for a visit (a certificate, a copy of the record...): bill, issue and pay. */
export function PatientBillPage() {
  const { invoiceId = "" } = useParams();
  const { t, locale } = useI18n();
  const ready = useI18nArea("billing");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const permissions = clinic?.permissions;
  const money = useMoney();
  const [data, setData] = useState<PatientBill | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setData(await getPatientBill(organizationId, invoiceId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, invoiceId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!organizationId) return;
    listServices(organizationId).then(setServices, () => setServices([]));
  }, [organizationId]);

  if (clinic && !canViewBilling(permissions)) return <Navigate to="/settings/services" replace />;

  /** Runs one change; a conflict reloads the bill and explains why. */
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (caught) {
      const key = errorMessageKey(caught);
      if (key === "error.CONFLICT") setNotice("visitBilling.conflict");
      else setError(key);
    }
    await refresh();
    setBusy(false);
  }

  const dateTime = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short",
    timeZone: data?.timezone ?? "Africa/Douala" });
  const invoice = data?.invoice;

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Link to="/finance/invoices" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">← {t("visitBilling.back")}</Link>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="info">{t(notice)}</Alert>}
      {(!data || !ready) && !error && <p className="text-muted">{t("common.loading")}</p>}
      {data && invoice && ready && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-[26px] font-bold">{patientName(data.patient)}</h1>
              <p className="text-muted">
                <span className="font-mono">{data.patient.patientNumber}</span>
                {" · "}{data.facilityName}
              </p>
            </div>
            <div className="flex flex-col items-end gap-2">
              <Badge tone="neutral">{t("patientBill.notForVisit")}</Badge>
              <Link to={`/finance/invoices/patients/${data.patient.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                {t("history.link")}
              </Link>
            </div>
          </div>
          <InvoiceCard invoice={invoice} services={services} busy={busy}
            canEdit={!!permissions?.has("invoice.create")} canPay={!!permissions?.has("payment.record")} dateTime={dateTime}
            threshold={data.discountThreshold} receipts={data.receipts.map((r) => ({ ...r, invoiceIds: [invoice.id] }))}
            onChanged={() => { setNotice(null); void refresh(); }}
            onAdd={(serviceId, quantity) => act(() => addInvoiceItem(organizationId!, invoice, serviceId, quantity, newIdempotencyKey()))}
            onRemove={(itemId) => act(() => removeInvoiceItem(organizationId!, invoice, itemId, newIdempotencyKey()))}
            onIssue={() => {
              if (window.confirm(t("visitBilling.confirmIssue", { total: money(invoice.totalMinor, invoice.currency) }))) {
                void act(() => issueInvoice(organizationId!, invoice, newIdempotencyKey()));
              }
            }}
            onConflict={() => { setNotice("visitBilling.conflict"); void refresh(); }} />
          {data.receipts.length > 0 && (
            <Card className="flex flex-col gap-2 p-5">
              <h2 className="text-lg font-bold">{t("visitBilling.receipts")}</h2>
              <ul className="flex flex-col">
                {data.receipts.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2 first:border-t-0">
                    <span>
                      <span className="font-mono font-semibold">{r.receiptNumber}</span>
                      <span className="ml-2 text-sm text-muted">{dateTime.format(new Date(r.receivedAt))}</span>
                      {r.reversed && <span className="ml-2"><Badge tone="danger">{t("receipt.reversed")}</Badge></span>}
                    </span>
                    <span className="flex items-center gap-3">
                      <span className="font-semibold tabular-nums">{money(r.totalMinor, invoice.currency)}</span>
                      <Link to={`/finance/invoices/receipts/${r.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                        {t("visitBilling.viewReceipt")}
                      </Link>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
