import type { ReactNode } from "react";
import { useLogoUrl } from "@/features/settings/api";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";

/**
 * UAT-54: the top of every printed document (lab report, prescription, certificate and other clinical documents,
 * receipt): the clinic's logo, name, site, address and phone. Never QlinicPal's. The logo prints in black and white,
 * with more contrast so it stays sharp; without a logo the clinic's name takes its place, larger.
 */
export function Letterhead({ clinicName, site, aside, centered = false, compact = false }: {
  clinicName: string; site: { name: string; address: string | null; phone: string | null };
  aside?: ReactNode; centered?: boolean; compact?: boolean;
}) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const logo = useLogoUrl(clinic?.logoPath);
  const lines = (
    <div className={centered ? "text-center" : undefined}>
      <p className={`font-bold ${logo || compact ? "text-xl" : "text-2xl"} ${compact ? "print:text-base" : ""}`} data-testid="letterhead-name">
        {clinicName}
      </p>
      <p>{site.name}</p>
      {site.address && <p className="text-muted print:text-ink">{site.address}</p>}
      {site.phone && <p className="text-muted print:text-ink">{t("receipt.phone", { phone: site.phone })}</p>}
    </div>
  );
  return (
    <header className={`flex flex-wrap gap-4 ${centered ? "flex-col items-center" : "items-start justify-between border-b-2 border-ink pb-4"}`}
      data-testid="letterhead">
      <div className={`flex gap-4 ${centered ? "flex-col items-center" : "items-center"}`}>
        {logo && (
          <img src={logo} alt={t("settings.logoAlt", { name: clinicName })} data-testid="letterhead-logo"
            className={`${compact ? "max-h-14" : "max-h-20"} w-auto max-w-44 object-contain print:contrast-150 print:grayscale`} />
        )}
        {lines}
      </div>
      {aside}
    </header>
  );
}
