import type { ReactNode } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { useI18n, useI18nAreaStatus } from "@/lib/i18n/context";
import type { Area } from "@/lib/i18n";

/**
 * Shows `children` once the areas' texts (TD-201) are downloaded, so no raw key ever flashes. Meanwhile "Loading…"; if
 * the download fails, a message from the main language file and "Try again" (the main file is always there).
 */
export function AreaTexts({ areas, children, quiet = false }: { areas: Area | readonly Area[]; children: ReactNode;
  /** Show nothing while loading (for a small part of a screen). */ quiet?: boolean }) {
  const { t } = useI18n();
  const { status, retry } = useI18nAreaStatus(areas);
  if (status === "ready") return <>{children}</>;
  if (status === "failed") {
    return (
      <div data-testid="area-texts-failed">
        <Alert>
          <p>{t("connection.screenFailed")}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={retry}>{t("common.retry")}</Button>
        </Alert>
      </div>
    );
  }
  return quiet ? null : <p role="status" className="text-muted">{t("common.loading")}</p>;
}
