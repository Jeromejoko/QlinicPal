import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { saveMyDaySummary, getMyDaySummary, type DaySummary } from "@/features/messages/notices-api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";

/** Backlog task 19: a doctor or nurse chooses to get a short WhatsApp summary of their day each morning. */
export function DaySummarySection() {
  const { clinic } = useClinic();
  const takesAppointments = clinic?.roleKeys.some((r) => r === "doctor" || r === "nurse") ?? false;
  if (!clinic || !takesAppointments) return null;
  return <DaySummaryForm organizationId={clinic.organizationId} />;
}

function DaySummaryForm({ organizationId }: { organizationId: string }) {
  const { t } = useI18n();
  const opsReady = useI18nArea("ops");
  const [data, setData] = useState<DaySummary | null>(null);
  const [on, setOn] = useState(false);
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; key: TranslationKey } | null>(null);

  useEffect(() => {
    let live = true;
    getMyDaySummary(organizationId).then((d) => {
      if (!live || !d) return;
      setData(d);
      setOn(d.morningSummary);
      setPhone(formatPhone(d.whatsappPhone));
    }, () => undefined);
    return () => { live = false; };
  }, [organizationId]);

  if (!data || !opsReady) return null;

  async function save(event: FormEvent) {
    event.preventDefault();
    const normalized = phone.trim() ? normalizePhone(phone) : null;
    if ((on && !normalized) || (phone.trim() && !normalized)) { setOutcome({ ok: false, key: "daysum.badPhone" }); return; }
    setBusy(true);
    setOutcome(null);
    try {
      await saveMyDaySummary(organizationId, on, normalized, newIdempotencyKey());
      setOutcome({ ok: true, key: on ? "daysum.savedOn" : "daysum.savedOff" });
    } catch (caught) {
      setOutcome({ ok: false, key: errorMessageKey(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-card border-2 border-ink bg-surface p-5" aria-labelledby="daysum-title">
      <h2 id="daysum-title" className="text-[18px] font-bold">{t("daysum.title")}</h2>
      <p className="text-sm text-muted">{t("daysum.intro")}</p>
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3">
        <label className="flex min-h-11 items-start gap-3">
          <input type="checkbox" className="mt-1 size-5 accent-brand" checked={on} onChange={(e) => setOn(e.target.checked)} />
          <span className="font-semibold">{t("daysum.label")}</span>
        </label>
        <div className="max-w-xs">
          <TextField label={t("daysum.phone")} hint={t("daysum.phoneHint")} inputMode="tel" autoComplete="tel"
            value={phone} onChange={(e) => setPhone(e.target.value)} />
        </div>
        {on && !data.autoSend && <Alert tone="info">{t("daysum.clinicOff")}</Alert>}
        {outcome && <Alert tone={outcome.ok ? "info" : "danger"}>{t(outcome.key)}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("daysum.save")}</Button></div>
      </form>
    </section>
  );
}
