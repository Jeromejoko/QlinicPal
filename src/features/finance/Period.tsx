import type { FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { useI18n } from "@/lib/i18n/context";
import type { usePeriod } from "./helpers";

export function PeriodForm({ period, busy, onSubmit, hideSubmit = false }: {
  period: ReturnType<typeof usePeriod>; busy: boolean; onSubmit: (event: FormEvent) => void; hideSubmit?: boolean;
}) {
  const { t } = useI18n();
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3" aria-label={t("labRevenue.period")}>
      <div className="w-44"><TextField type="date" label={t("labRevenue.from")} value={period.from}
        onChange={(e) => period.setFrom(e.target.value)} /></div>
      <div className="w-44"><TextField type="date" label={t("labRevenue.to")} value={period.to}
        onChange={(e) => period.setTo(e.target.value)} /></div>
      {period.sites.length > 1 && (
        <div className="w-64">
          <SelectField label={t("checkin.site")} value={period.siteId} onChange={(e) => period.setSiteId(e.target.value)}>
            <option value="">{t("labRevenue.allSites")}</option>
            {period.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        </div>
      )}
      {!hideSubmit && <Button type="submit" disabled={busy}>{t("labRevenue.show")}</Button>}
    </form>
  );
}
