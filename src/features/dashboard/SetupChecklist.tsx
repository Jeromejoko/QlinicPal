import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { Alert } from "@/components/ui/Alert";
import { dismissSetupChecklist, loadSetupProgress, SETUP_TASKS, type SetupProgress } from "./api";

/**
 * 01.02: "Set up your clinic" for owners and clinic admins. Each task is ticked by the server from the clinic's own
 * data. Folded into one small "Finish setting up · 6/7" button until clicked (backlog task 5). Hidden when every task
 * is done or someone hid it. If it cannot load, nothing is shown.
 */
export function SetupChecklist({ organizationId, compact = false }: { organizationId: string; compact?: boolean }) {
  const { t } = useI18n();
  const [progress, setProgress] = useState<SetupProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [hideKey] = useState(newIdempotencyKey);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    loadSetupProgress(organizationId).then((p) => { if (live) setProgress(p); }, () => live && setProgress(null));
    return () => { live = false; };
  }, [organizationId]);

  if (!progress || progress.dismissed) return null;
  const total = SETUP_TASKS.length;
  const done = SETUP_TASKS.filter((s) => progress.done[s.key]).length;
  if (done === total) return null;

  const hide = async () => {
    setBusy(true);
    setError(null);
    try {
      await dismissSetupChecklist(organizationId, hideKey);
      setProgress({ ...progress, dismissed: true });
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  };

  const toggle = (
    <Button variant="secondary" size="sm" aria-expanded={open} aria-controls={open ? "setup-panel" : undefined} onClick={() => setOpen(!open)}>
      {t(open ? "setup.fold" : "setup.finish", { done, total })}
    </Button>
  );
  if (!open) return <div data-testid="setup-checklist">{toggle}</div>;

  return (
    <section id="setup-panel" aria-labelledby="setup-title" data-testid="setup-checklist" className="rounded-[14px] border border-line bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="setup-title" className="text-lg font-bold">{t("setup.title")}</h2>
          <p className="text-muted">{t("setup.intro")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {toggle}
          <Button variant="secondary" size="sm" onClick={hide} disabled={busy}>{t("setup.hide")}</Button>
        </div>
      </div>
      <div className="mt-4 flex items-center gap-3">
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-line-soft" role="progressbar" aria-valuemin={0}
          aria-valuemax={total} aria-valuenow={done} aria-label={t("setup.title")}>
          <div className="h-full rounded-full bg-brand" style={{ width: `${(done / total) * 100}%` }} />
        </div>
        <span className="text-sm font-semibold">{t("setup.progress", { done, total })}</span>
      </div>
      {error && <div className="mt-3"><Alert>{t(error)}</Alert></div>}
      <ol className={`mt-4 grid gap-2 ${compact ? "" : "sm:grid-cols-2"}`}>
        {SETUP_TASKS.map((s) => {
          const label = t(`setup.task.${s.key}`);
          return progress.done[s.key] ? (
            <li key={s.key} className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-muted">
              <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-success-soft text-success">✓</span>
              <span className="line-through">{label}</span>
              <span className="sr-only">{t("setup.done")}</span>
            </li>
          ) : (
            <li key={s.key}>
              <Link to={s.to} className="flex min-h-11 items-center gap-3 rounded-[10px] border-2 border-line px-3 hover:border-brand">
                <span aria-hidden className="size-6 shrink-0 rounded-full border-2 border-line-strong" />
                <span className="font-semibold">{label}</span>
                <span aria-hidden className="ml-auto text-muted">→</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
