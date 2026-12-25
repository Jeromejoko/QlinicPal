import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { useMoney } from "@/features/billing/format";
import { amountInput, parseAmount } from "@/features/billing/amount";
import { settingsHome } from "@/features/finance/access";
import { SettingsTabs } from "@/features/settings/SettingsTabs";
import {
  getMessaging, listMessageLog, saveMessagingSettings, sendTestMessage, setAutoReminders, type LogRow, type MessageChannel,
  type MessageLogPage, type MessageStatus, type Messaging, type TestResult,
} from "./messaging-api";

const STATUS_TONE: Record<MessageStatus, "success" | "neutral" | "danger" | "brand"> = {
  queued: "neutral", sent: "brand", delivered: "success", read: "success", failed: "danger", undelivered: "danger",
};
const TEST_ERRORS: Record<string, TranslationKey> = {
  MESSAGING_NOT_CONFIGURED: "msgset.notConfigured",
  INVALID_REQUEST: "msgset.badPhone",
};
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/** Backlog task 17: Settings → Messages. Sending settings, a test message and the log of every message sent. */
export function MessagingPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const opsReady = useI18nArea("ops");
  const messagesReady = useI18nArea("messages");
  const ready = opsReady && messagesReady;
  const organizationId = clinic?.organizationId;
  const [data, setData] = useState<Messaging | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [saved, setSaved] = useState(false);
  const [logVersion, setLogVersion] = useState(0);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setData(await getMessaging(organizationId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !clinic.permissions.has("clinic.settings.manage")) {
    return <Navigate to={settingsHome(clinic.permissions) ?? "/today"} replace />;
  }
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader title={t("settings.title")}><SettingsTabs /></PageHeader>
      {!ready || (!data && !error) ? <p className="text-muted">{t("common.loading")}</p> : (
        <>
          {error && <Alert>{t(error)}</Alert>}
          {saved && <Alert tone="info">{t("settings.saved")}</Alert>}
          {data && organizationId && (
            <>
              <AutoSection key={`auto-${data.rowVersion}`} organizationId={organizationId} on={data.autoSend}
                onSaved={(outcome) => { setSaved(outcome === null); setError(outcome); void refresh(); }} />
              <SendingSection key={data.rowVersion} organizationId={organizationId} data={data}
                onSaved={(outcome) => { setSaved(outcome === null); setError(outcome); void refresh(); }} />
              <TestSection organizationId={organizationId} onSent={() => { void refresh(); setLogVersion((v) => v + 1); }} />
            </>
          )}
          {organizationId && <LogSection key={logVersion} organizationId={organizationId} />}
        </>
      )}
    </div>
  );
}

/** Backlog task 18: automatic reminders on or off. Off until the owner turns it on, since messages cost money. */
function AutoSection({ organizationId, on, onSaved }: {
  organizationId: string; on: boolean; onSaved: (outcome: TranslationKey | null) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState(on);
  async function toggle(next: boolean) {
    setBusy(true);
    setValue(next);
    try {
      await setAutoReminders(organizationId, next, newIdempotencyKey());
      onSaved(null);
    } catch (caught) {
      setValue(!next);
      onSaved(errorMessageKey(caught));
      setBusy(false);
    }
  }
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold">{t("auto.title")}</h2>
      <label className="mt-3 flex min-h-11 items-start gap-3">
        <input type="checkbox" className="mt-1 size-5 accent-brand" checked={value} disabled={busy}
          onChange={(e) => void toggle(e.target.checked)} />
        <span>
          <span className="font-semibold">{t("auto.label")}</span>
          <span className="mt-1 block text-sm text-muted">{t("auto.help")}</span>
        </span>
      </label>
      <p className="mt-3 text-sm">
        <Badge tone={value ? "success" : "neutral"}>{value ? t("auto.on") : t("auto.off")}</Badge>{" "}
        <span className="text-muted">{value ? t("auto.onHelp") : t("auto.offHelp")}</span>
      </p>
    </Card>
  );
}

function SendingSection({ organizationId, data, onSaved }: {
  organizationId: string; data: Messaging; onSaved: (outcome: TranslationKey | null) => void;
}) {
  const { t } = useI18n();
  const formatMoney = useMoney();
  const [name, setName] = useState(data.smsSenderName ?? "");
  const [whatsapp, setWhatsapp] = useState(data.whatsappSender ?? "");
  const [budget, setBudget] = useState(data.monthlyBudgetMinor === null ? "" : amountInput(data.monthlyBudgetMinor, "XAF"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [key] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const amount = budget.trim() === "" ? null : parseAmount(budget, "XAF");
    if (budget.trim() !== "" && amount === null) { setError("msgset.badBudget"); return; }
    setBusy(true);
    setError(null);
    try {
      await saveMessagingSettings(organizationId, data.rowVersion, { smsSenderName: name, whatsappSender: whatsapp, monthlyBudgetMinor: amount }, key);
      onSaved(null);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") onSaved(code);
      else setError(code);
      setBusy(false);
    }
  }

  const { month } = data;
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold">{t("msgset.title")}</h2>
      <p className="mt-1 text-sm text-muted">{t("msgset.intro")}</p>
      <dl className="mt-4 grid gap-3 sm:grid-cols-3" data-testid="messaging-month">
        <div className="rounded-lg border border-line p-3">
          <dt className="text-[13px] font-semibold text-muted">{t("msgset.spent")}</dt>
          <dd className="mt-0.5 text-[22px] font-semibold">{formatMoney(month.spentMinor, "XAF")}</dd>
          <dd className="text-[13px] text-muted">{t("msgset.count", { count: month.count })}</dd>
        </div>
        <div className="rounded-lg border border-line p-3">
          <dt className="text-[13px] font-semibold text-muted">{t("msgset.left")}</dt>
          <dd className="mt-0.5 text-[22px] font-semibold">{month.leftMinor === null ? t("msgset.noLimit") : formatMoney(month.leftMinor, "XAF")}</dd>
        </div>
        <div className="rounded-lg border border-line p-3">
          <dt className="text-[13px] font-semibold text-muted">{t("msgset.prices")}</dt>
          <dd className="mt-0.5 text-[15px] font-semibold">
            {t("msgset.priceLine", { sms: formatMoney(data.prices.sms, "XAF"), whatsapp: formatMoney(data.prices.whatsapp, "XAF") })}
          </dd>
          <dd className="text-[13px] text-muted">{t("msgset.priceHint")}</dd>
        </div>
      </dl>
      <form className="mt-5 flex flex-col gap-4" onSubmit={(e) => void submit(e)} aria-label={t("msgset.title")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t("msgset.smsName")} hint={t("msgset.smsNameHint")} value={name} maxLength={11}
            onChange={(e) => setName(e.target.value)} />
          <TextField label={t("msgset.whatsapp")} hint={t("msgset.whatsappHint")} value={whatsapp} inputMode="tel"
            placeholder="+237 6XX XX XX XX" onChange={(e) => setWhatsapp(e.target.value)} />
          <TextField label={t("msgset.budget")} hint={t("msgset.budgetHint")} value={budget} inputMode="numeric"
            onChange={(e) => setBudget(e.target.value)} />
        </div>
        <p className="text-[13px] text-muted">{t("msgset.senderNote")}</p>
        {error && <Alert>{t(error)}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("msgset.save")}</Button></div>
      </form>
    </Card>
  );
}

function TestSection({ organizationId, onSent }: { organizationId: string; onSent: () => void }) {
  const { t } = useI18n();
  const [channel, setChannel] = useState<MessageChannel>("whatsapp");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await sendTestMessage(organizationId, channel, phone.replace(/[\s.-]/g, ""), newIdempotencyKey()));
      onSent();
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : "";
      setError(TEST_ERRORS[code] ?? errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold">{t("msgset.testTitle")}</h2>
      <p className="mt-1 text-sm text-muted">{t("msgset.testIntro")}</p>
      <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(e) => void submit(e)} aria-label={t("msgset.testTitle")}>
        <div className="w-40">
          <SelectField label={t("msgset.channel")} value={channel} onChange={(e) => setChannel(e.target.value as MessageChannel)}>
            <option value="whatsapp">WhatsApp</option>
            <option value="sms">SMS</option>
          </SelectField>
        </div>
        <div className="w-56">
          <TextField label={t("msgset.testPhone")} value={phone} inputMode="tel" required placeholder="+237 6XX XX XX XX"
            onChange={(e) => setPhone(e.target.value)} />
        </div>
        <Button type="submit" disabled={busy || phone.trim() === ""}>{t("msgset.testSend")}</Button>
      </form>
      {error && <div className="mt-3"><Alert>{t(error)}</Alert></div>}
      {result && (
        <div className="mt-3">
          <Alert tone={result.status === "failed" ? "danger" : "info"}>
            {result.status === "failed"
              ? (result.errorCode === "BUDGET_EXCEEDED" ? t("msgset.overBudget") : t("msgset.testFailed", { code: result.errorCode ?? "?" }))
              : t("msgset.testSent")}
          </Alert>
        </div>
      )}
    </Card>
  );
}

function LogSection({ organizationId }: { organizationId: string }) {
  const { t, locale } = useI18n();
  const formatMoney = useMoney();
  const today = new Date();
  const [from, setFrom] = useState(isoDate(new Date(today.getTime() - 30 * 86_400_000)));
  const [to, setTo] = useState(isoDate(today));
  const [channel, setChannel] = useState<MessageChannel | "">("");
  const [page, setPage] = useState<MessageLogPage | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let live = true;
    listMessageLog(organizationId, from, to, channel || null).then(
      (p) => { if (live) { setPage(p); setError(null); } },
      (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId, from, to, channel]);

  const when = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const templateLabel = (r: LogRow) => (r.template === "test" ? t("msgset.template.test")
    : r.template === "doctor_day_summary" ? t("msgset.template.daySummary") : t(`msg.type.${r.template}`));
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold">{t("msgset.logTitle")}</h2>
      <p className="mt-1 text-sm text-muted">{t("msgset.logIntro")}</p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="w-44"><TextField label={t("msgset.from")} type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></div>
        <div className="w-44"><TextField label={t("msgset.to")} type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></div>
        <div className="w-40">
          <SelectField label={t("msgset.channel")} value={channel} onChange={(e) => setChannel(e.target.value as MessageChannel | "")}>
            <option value="">{t("msgset.allChannels")}</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="sms">SMS</option>
          </SelectField>
        </div>
      </div>
      {error && <div className="mt-3"><Alert>{t(error)}</Alert></div>}
      {page && (
        <>
          <p className="mt-4 text-[15px]" data-testid="message-log-total">
            {t("msgset.total", { count: page.total.count, sent: page.total.sent, delivered: page.total.delivered,
              failed: page.total.failed, cost: formatMoney(page.total.costMinor, "XAF") })}
          </p>
          {page.rows.length === 0 ? <p className="mt-3 text-muted">{t("msgset.empty")}</p> : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[14px]" data-testid="message-log">
                <thead className="border-b border-line text-[13px] text-muted">
                  <tr>
                    <th className="py-2 pr-3 font-semibold">{t("msgset.col.when")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("msgset.col.patient")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("msgset.channel")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("msgset.col.template")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("msgset.col.status")}</th>
                    <th className="py-2 text-right font-semibold">{t("msgset.col.cost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {page.rows.map((r) => (
                    <tr key={r.id} className="border-b border-line-soft align-top">
                      <td className="py-2 pr-3 whitespace-nowrap">{when.format(new Date(r.createdAt))}</td>
                      <td className="py-2 pr-3">
                        {r.patientId
                          ? (r.patientName
                            ? <Link to={`/patients/${r.patientId}`} className="font-semibold underline">{r.patientName}</Link>
                            : <span className="font-semibold">{r.patientNumber}</span>)
                          : <span className="text-muted">{r.sentBy ? t("msgset.sentBy", { name: r.sentBy }) : "—"}</span>}
                        <span className="block text-[13px] text-muted tabular-nums">{r.to}</span>
                      </td>
                      <td className="py-2 pr-3">{r.channel === "sms" ? "SMS" : "WhatsApp"}</td>
                      <td className="py-2 pr-3">{templateLabel(r)}</td>
                      <td className="py-2 pr-3">
                        <Badge tone={STATUS_TONE[r.status]}>{t(`msgset.status.${r.status}`)}</Badge>
                        {r.errorCode && <span className="block text-[13px] text-muted">{r.errorCode === "BUDGET_EXCEEDED" ? t("msgset.overBudgetShort") : r.errorCode}</span>}
                      </td>
                      <td className="py-2 text-right tabular-nums">{formatMoney(r.costMinor, "XAF")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
