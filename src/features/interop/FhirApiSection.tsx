import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { fhirBaseUrl, getFhirApi, setFhirApi, type FhirApiSetting } from "./fhir-api";

/**
 * 11.13: the clinic's read-only FHIR API, off by default. Admins see it; only the owner can switch it (the server checks).
 */
export function FhirApiSection({ organizationId, timezone }: { organizationId: string; timezone: string }) {
  const { t, locale } = useI18n();
  const ready = useI18nArea("fhir");
  const { clinic } = useClinic();
  const owner = clinic?.roleKeys.includes("owner") ?? false;
  const [setting, setSetting] = useState<FhirApiSetting | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    getFhirApi(organizationId).then((s) => { if (live) setSetting(s); }, (e) => { if (live) setError(errorMessageKey(e)); });
    return () => { live = false; };
  }, [organizationId]);

  if (!ready) return null;

  async function toggle() {
    if (!setting) return;
    setBusy(true);
    setError(null);
    try {
      setSetting(await setFhirApi(organizationId, !setting.enabled, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  const when = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: timezone })
    .format(new Date(iso));

  return (
    <Card className="p-5 sm:p-6" data-testid="fhir-api-section">
      <h2 className="text-lg font-bold">{t("fhir.api.title")}</h2>
      <p className="mt-1 text-sm text-muted">{t("fhir.api.intro")}</p>
      <div className="mt-5 flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        {!setting && !error && <p className="text-muted">{t("common.loading")}</p>}
        {setting && (
          <>
            <p className="font-semibold" data-testid="fhir-api-state">
              {setting.enabled
                ? t("fhir.api.on", { date: setting.enabledAt ? when(setting.enabledAt) : "", name: setting.enabledBy ?? "" })
                : t("fhir.api.off")}
            </p>
            {setting.enabled && (
              <div>
                <p className="text-sm font-semibold">{t("fhir.api.address")}</p>
                <code className="mt-1 block break-all rounded bg-line-soft px-3 py-2 text-sm" data-testid="fhir-api-address">
                  {fhirBaseUrl(organizationId)}
                </code>
              </div>
            )}
            {owner ? (
              <div className="flex justify-end">
                <Button variant={setting.enabled ? "secondary" : "primary"} onClick={() => void toggle()} disabled={busy}
                  data-testid="fhir-api-toggle">
                  {busy ? t("common.loading") : setting.enabled ? t("fhir.api.turnOff") : t("fhir.api.turnOn")}
                </Button>
              </div>
            ) : <p className="text-sm text-muted">{t("fhir.api.ownerOnly")}</p>}
          </>
        )}
      </div>
    </Card>
  );
}
