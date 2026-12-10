import { useI18n } from "@/lib/i18n/context";
import type { Locale } from "@/lib/i18n";

export function LanguageSelect() {
  const { locale, setLocale, t } = useI18n();
  return (
    <label className="flex items-center gap-2 text-sm text-muted">
      {t("shell.language")}
      <select
        value={locale}
        onChange={(event) => setLocale(event.target.value as Locale)}
        className="min-h-10 rounded-[10px] border-2 border-line-strong bg-surface px-2.5 text-ink"
      >
        <option value="fr">Français</option>
        <option value="en">English</option>
      </select>
    </label>
  );
}
