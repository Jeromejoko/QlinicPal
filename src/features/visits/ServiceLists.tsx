import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { patientAge, patientName } from "@/features/patients/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { minutesSince } from "./journey";
import { finishServiceVisit, loadServiceQueue, mayFinish, type OtherService, type ServiceVisit } from "./services";

const REFRESH_MS = 5_000;

/**
 * Queue services (queue-services.md): today's Lab, Pharmacy and Imaging walk-ins at a site, each with its number
 * (L-001, P-001, I-001). Pharmacy and Imaging have Done; the lab's patients are worked on the lab's worklist. Read again
 * every 5 seconds, or when `refreshKey` changes (after a check-in).
 */
export function ServiceLists({ organizationId, siteId, has, only, hideEmpty = false, refreshKey = 0 }: {
  organizationId: string; siteId: string; has: (p: string) => boolean; only?: OtherService[]; refreshKey?: number;
  /** Nothing at all when the list is empty. */
  hideEmpty?: boolean;
}) {
  const { t } = useI18n();
  useI18nArea("queue"); // its error messages (03.08), downloaded in the background
  const ops = useI18nArea("ops");
  const [rows, setRows] = useState<ServiceVisit[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(() => {
    loadServiceQueue(organizationId, siteId).then((r) => { setRows(r); setNow(Date.now()); },
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, siteId]);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load, refreshKey]);

  async function done(v: ServiceVisit) {
    setBusy(v.visitId);
    setError(null);
    try {
      await finishServiceVisit(organizationId, v, newIdempotencyKey());
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code !== "error.CONFLICT" && code !== "error.INVALID_TRANSITION") setError(code);
    }
    setBusy(null);
    load();
  }

  const shown = (rows ?? []).filter((r) => !only || only.includes(r.service));
  // On a service's own page (only) the list shows even when empty; on the board only busy lists show.
  const services = (!hideEmpty && only) || (["lab", "pharmacy", "imaging"] as const).filter((s) => shown.some((r) => r.service === s));
  if (!ops || (services.length === 0 && !error)) return null;
  return (
    <section aria-label={t("svc.listsTitle")} className={`grid gap-3 ${only ? "" : "md:grid-cols-3"}`} data-testid="service-lists">
      {error && <p role="alert" className="text-[13px] text-danger md:col-span-3">{t(error)}</p>}
      {services.map((s) => {
        const list = shown.filter((r) => r.service === s);
        return (
          <Card key={s} className="flex flex-col gap-2 p-4" data-testid={`service-list-${s}`}>
            <h2 className="flex items-center justify-between font-bold">
              {t(`svc.name.${s}`)}
              <span className="rounded-full bg-line-soft px-2 text-sm text-muted">{list.length}</span>
            </h2>
            {list.length === 0 && <p className="text-sm text-muted">{t("svc.empty")}</p>}
            <ul className="flex flex-col gap-2">
              {list.map((v) => {
                const name = patientName(v.patient);
                return (
                  <li key={v.visitId} className="flex flex-wrap items-center gap-2 rounded-lg bg-canvas px-3 py-2" data-testid="service-row">
                    <span className="font-mono text-lg font-bold" data-testid="service-number">{v.label}</span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="font-semibold break-words">{name}</span>
                      <span className="text-sm text-muted">
                        {patientAge(t, v.patient)} · {t("queue.waitMin", { n: minutesSince(v.checkedInAt, now) })}
                      </span>
                    </span>
                    {v.urgent && <Badge tone="danger">{t("queue.urgent")}</Badge>}
                    {s === "lab" && (v.hasTests
                      ? <Badge tone="success">{t("svc.testsAsked")}</Badge>
                      : has("lab.worklist.read") || has("lab.walk_in")
                        ? <Link to="/lab" className="text-sm font-semibold text-brand-hover underline">{t("svc.addTests")}</Link>
                        : <Badge tone="warning">{t("svc.waitingTests")}</Badge>)}
                    {s !== "lab" && mayFinish(s, has) && (
                      <Button size="sm" disabled={busy === v.visitId} onClick={() => void done(v)} data-testid="service-done"
                        aria-label={t("svc.doneFor", { number: v.label, name })}>{t("svc.done")}</Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        );
      })}
    </section>
  );
}
