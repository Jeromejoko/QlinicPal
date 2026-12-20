import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { hasHint } from "./roleLabel";

/** Backlog task 23: "Can: … / Can't: …" under a role. Needs the ops texts loaded (they hold the add-on hints too); nothing for a clinic-made role. */
export function RoleSummary({ roleKey, id, ready, className = "" }: { roleKey: string; id?: string; ready: boolean; className?: string }) {
  const { t } = useI18n();
  const can = `roles.can.${roleKey}` as TranslationKey;
  const cannot = `roles.cannot.${roleKey}` as TranslationKey;
  if (!ready) return null;
  if (t(can) === can) return hasHint(roleKey) ? <p id={id} className={className}>{t(`role.${roleKey}.hint`)}</p> : null;
  return (
    <div id={id} className={className}>
      {hasHint(roleKey) && <p>{t(`role.${roleKey}.hint`)}</p>}
      <p>{t("roles.can", { list: t(can) })}</p>
      <p>{t("roles.cannot", { list: t(cannot) })}</p>
    </div>
  );
}
