import { useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextAreaField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { previewNews, sendNews, type NewsEstimate, type SegmentFilter } from "./segments-api";

/**
 * Backlog task 22, UAT-32 and UAT-33: write a message, see how many patients get it and what it costs, then send. Only
 * patients who agreed receive it. Used for a filtered list (Patients → More filters) and for one patient (the record).
 */
export function SendMessageForm({ organizationId, filter, filterKey, segmentId, single = false, onSent, onCancel }: {
  organizationId: string; filter: SegmentFilter; filterKey: string; segmentId: string | null;
  /** One patient (from the patient record): the wording says "this patient". */
  single?: boolean; onSent: () => void; onCancel?: () => void;
}) {
  const { t } = useI18n();
  const money = useMoney();
  const [text, setText] = useState("");
  const [estimate, setEstimate] = useState<{ key: string; value: NewsEstimate } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const [done, setDone] = useState(false);
  // One key per message: after a lost connection, "Send" again is the same send, so nobody receives (or pays for) it twice.
  const attempt = useRef<{ message: string; key: string } | null>(null);
  const shown = estimate?.key === filterKey ? estimate.value : null;
  const over = !!shown && shown.budgetLeftMinor !== null && shown.costMinor > shown.budgetLeftMinor;

  async function check() {
    setBusy(true); setProblem(null); setDone(false);
    try { setEstimate({ key: filterKey, value: await previewNews(organizationId, filter) }); }
    catch (caught) { setProblem(errorMessageKey(caught)); }
    finally { setBusy(false); }
  }
  async function send() {
    if (!shown) return;
    setBusy(true); setProblem(null);
    const message = JSON.stringify([filterKey, segmentId, text.trim(), shown.recipients]);
    if (attempt.current?.message !== message) attempt.current = { message, key: newIdempotencyKey() };
    try {
      await sendNews(organizationId, filter, segmentId, text.trim(), shown.recipients, attempt.current.key);
      attempt.current = null;
      setDone(true); setText(""); setEstimate(null); onSent();
    } catch (caught) {
      const message = String((caught as { message?: string })?.message ?? "");
      if (message.includes("BUDGET_EXCEEDED")) setProblem("seg.send.overBudget");
      else if (message.includes("CONFLICT")) {
        setProblem("seg.send.changed");
        setEstimate({ key: filterKey, value: await previewNews(organizationId, filter).catch(() => shown) });
      } else setProblem(errorMessageKey(caught));
    } finally { setBusy(false); }
  }
  return (
    <Card className="flex flex-col gap-3 p-5" aria-labelledby="send-news-title">
      <h2 id="send-news-title" className="text-lg font-bold">{t("seg.send.title")}</h2>
      <p className="text-sm text-muted">{t("seg.send.intro")}</p>
      {/* UAT-33: messages are not private; nothing medical goes in them. */}
      <p className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-[15px] font-semibold" data-testid="send-warning">
        {t("seg.send.warning")}
      </p>
      <TextAreaField label={t("seg.send.text")} value={text} maxLength={500} rows={4} hint={t("seg.send.chars", { n: text.length })}
        onChange={(e) => { setText(e.target.value); setDone(false); }} />
      {done && <p role="status" className="text-sm font-semibold text-success">{t("seg.send.done")}</p>}
      {problem && <Alert>{t(problem)}</Alert>}
      {shown && (
        <div className="flex flex-col gap-1 rounded-lg bg-brand-soft p-3 text-[15px]" data-testid="news-estimate">
          {shown.recipients === 0 ? <p>{t(single ? "seg.send.noOneSingle" : "seg.send.noOne")}</p> : (
            <>
              <p className="font-semibold">{t("seg.send.summary", { n: shown.recipients, wa: shown.whatsapp, sms: shown.sms })}</p>
              <p>{t("seg.send.cost", { amount: money(shown.costMinor, shown.currency) })}</p>
              {shown.budgetLeftMinor !== null && <p>{t("seg.send.budget", { amount: money(shown.budgetLeftMinor, shown.currency) })}</p>}
            </>
          )}
          {!single && shown.matched > shown.recipients && <p className="text-sm text-muted">{t("seg.send.left", { n: shown.matched - shown.recipients })}</p>}
          {over && <p className="font-semibold text-danger">{t("seg.send.overBudget")}</p>}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {onCancel && <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>}
        <Button variant="secondary" disabled={busy || !text.trim()} onClick={() => void check()}>{t("seg.send.check")}</Button>
        {shown && shown.recipients > 0 && !over && (
          <Button disabled={busy || !text.trim()} onClick={() => void send()}>{t("seg.send.go", { n: shown.recipients })}</Button>
        )}
      </div>
    </Card>
  );
}
