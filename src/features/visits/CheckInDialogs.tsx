import { useNavigate } from "react-router";
import { Button } from "@/components/ui/Button";
import { ReasonDialog } from "@/features/board/ReasonDialog";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { FlowDialog } from "./FlowDialogs";

/** The visit types that can have a price at check-in (Settings → Services and prices → Billed at check-in). */
const LINKED_TYPES = ["consultation", "follow_up", "emergency", "procedure"] as const;

/** "Emergency check-in": why, then to the doctor at once, to pay later. Software never holds an emergency. */
export function EmergencyDialog({ name, onClose, onSubmit }: { name: string; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const { t } = useI18n();
  return (
    <ReasonDialog title={t("stage.emergencyTitle", { name })} help={t("stage.emergencyHelp")} confirm={t("stage.emergencyConfirm")}
      testId="emergency-dialog" danger onClose={onClose} onSubmit={onSubmit} />
  );
}

/**
 * No price is linked to this type of visit: link one (straight to its line in Settings, for whoever may change it; the
 * others are told whom to ask), or check the patient in as an emergency.
 */
export function NoPriceDialog({ name, visitType, has, busy = false, onEmergency, onClose }: {
  name: string; visitType: string; has: (p: string) => boolean; busy?: boolean; onEmergency: () => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const type = LINKED_TYPES.find((x) => x === visitType) ?? "consultation";
  const service = t(`visitType.${type}` as TranslationKey);
  const mayLink = has("service.catalog.manage");
  return (
    <FlowDialog title={t("board.noPriceTitle", { service })} onClose={onClose} testId="no-price-dialog">
      <p className="text-[15px]">{t("board.noPriceHelp", { service, name })}</p>
      <p className="text-sm text-muted">{t(mayLink ? "board.noPriceLink" : "board.noPriceAsk", { service })}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant={mayLink ? "secondary" : "primary"} size="sm" disabled={busy} data-testid="no-price-free" onClick={onEmergency}>
          {t("stage.emergency")}
        </Button>
        {mayLink && (
          <Button size="sm" onClick={() => { void navigate(`/settings/services?link=${type}`); }} data-testid="no-price-set">
            {t("board.setPrice")}
          </Button>
        )}
      </div>
    </FlowDialog>
  );
}
