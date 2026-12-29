import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  CHECK_IN_VISIT_TYPES, listCheckInServices, setCheckInService, type CheckInServices, type CheckInVisitType, type Service,
} from "./services-api";

/**
 * Backlog task 8: which service of the price list each type of visit bills at check-in. People who manage the price list
 * choose; everyone else who sees prices reads it. Each choice is saved at once. `?link=<visit type>` (the "No price" message of
 * check-in) shows that line, ready to choose.
 */
export function CheckInBilling({ organizationId, services, canManage, price }: {
  organizationId: string; services: Service[]; canManage: boolean;
  price: (s: { amountMinor: number | null; currency: CurrencyCode | null }) => string;
}) {
  const { t } = useI18n();
  const ready = useI18nArea("billing");
  const [chosen, setChosen] = useState<CheckInServices | null>(null);
  const [busy, setBusy] = useState<CheckInVisitType | null>(null);
  const [saved, setSaved] = useState<CheckInVisitType | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let live = true;
    listCheckInServices(organizationId).then((c) => live && setChosen(c), (caught: unknown) => live && setError(errorMessageKey(caught)));
    return () => { live = false; };
  }, [organizationId]);

  const [params] = useSearchParams();
  const link = params.get("link");
  const section = useRef<HTMLElement>(null);
  const shown = ready && !!chosen;
  useEffect(() => {
    if (link && shown) section.current?.scrollIntoView?.({ block: "center" });
  }, [link, shown]);

  if (!ready) return null;
  const active = services.filter((s) => !s.archived);
  const label = (s: Service) => `${s.name} · ${s.amountMinor === null ? t("checkInBilling.noPrice") : price(s)}`;

  async function choose(type: CheckInVisitType, serviceId: string) {
    setBusy(type);
    setSaved(null);
    setError(null);
    try {
      setChosen(await setCheckInService(organizationId, type, serviceId || null, newIdempotencyKey()));
      setSaved(type);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="flex flex-col gap-4 p-5">
      <section ref={section} aria-labelledby="check-in-billing" className="flex flex-col gap-4" data-testid="check-in-billing">
        <div>
          <h2 id="check-in-billing" className="text-lg font-bold">{t("checkInBilling.title")}</h2>
          <p className="text-muted">{t("checkInBilling.intro")}</p>
        </div>
        {error && <Alert>{t(error)}</Alert>}
        {!chosen && !error && <p className="text-muted">{t("common.loading")}</p>}
        {chosen && (
          <div className="grid gap-4 sm:grid-cols-2">
            {CHECK_IN_VISIT_TYPES.map((type) => {
              const current = chosen[type] ?? "";
              const service = services.find((s) => s.id === current);
              return canManage ? (
                <div key={type} className="flex flex-col gap-1">
                  <SelectField label={t(`visitType.${type}`)} value={current} disabled={busy !== null} autoFocus={link === type}
                    onChange={(e) => void choose(type, e.target.value)}>
                    <option value="">{t("checkInBilling.none")}</option>
                    {/* A service archived since it was chosen stays visible, so the choice is not lost silently. */}
                    {service?.archived && <option value={service.id}>{label(service)}</option>}
                    {active.map((s) => <option key={s.id} value={s.id}>{label(s)}</option>)}
                  </SelectField>
                  {saved === type && <span role="status" className="text-sm text-success">{t("checkInBilling.saved")}</span>}
                </div>
              ) : (
                <p key={type} className="flex flex-col">
                  <span className="text-sm text-muted">{t(`visitType.${type}`)}</span>
                  <span className="font-semibold">{service ? label(service) : t("checkInBilling.none")}</span>
                </p>
              );
            })}
          </div>
        )}
        <p className="text-sm text-muted">{t("checkInBilling.labOnly")}</p>
      </section>
    </Card>
  );
}
