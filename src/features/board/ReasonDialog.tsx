import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextAreaField } from "@/components/ui/Field";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";

/**
 * A step that needs a reason (03.08d): Back one step, Emergency check-in. The reason is saved with the stage change
 * (who, when, from, to, why). The dialog stays open with the server's message if it is refused.
 */
export function ReasonDialog({ title, help, confirm, testId = "reason-dialog", danger = false, onSubmit, onClose }: {
  title: string; help: string; confirm: string; testId?: string; danger?: boolean;
  onSubmit: (reason: string) => Promise<unknown>; onClose: () => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (reason.trim().length < 3) return setError("error.INVALID_REASON");
    setBusy(true);
    setError(null);
    try {
      await onSubmit(reason.trim());
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <FlowDialog title={title} onClose={onClose} testId={testId}>
      <form onSubmit={(e) => void send(e)} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{help}</p>
        {error && <Alert>{t(error)}</Alert>}
        <TextAreaField label={t("gate.reason")} value={reason} maxLength={300} required rows={2} data-testid="reason-text"
          onChange={(e) => setReason(e.target.value)} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" size="sm" variant={danger ? "danger" : "primary"} disabled={busy} data-testid="reason-confirm">{confirm}</Button>
        </div>
      </form>
    </FlowDialog>
  );
}
