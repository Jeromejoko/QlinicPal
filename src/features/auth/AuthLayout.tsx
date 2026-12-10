import type { ReactNode } from "react";
import { Card } from "@/components/ui/Card";
import { useI18n } from "@/lib/i18n/context";
import type { Locale } from "@/lib/i18n";

const LANGUAGES: { locale: Locale; short: string; name: string }[] = [
  { locale: "en", short: "EN", name: "English" },
  { locale: "fr", short: "FR", name: "Français" },
];

/** EN / FR switch for the pages before sign-in (ADR 0005, from the approved prototype). */
function LanguageSwitch() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div role="group" aria-label={t("shell.language")} className="flex items-center gap-1 text-sm font-semibold">
      {LANGUAGES.map((l, i) => (
        <span key={l.locale} className="flex items-center gap-1">
          {i > 0 && <span aria-hidden="true" className="text-muted">/</span>}
          <button type="button" lang={l.locale} aria-label={l.name} aria-pressed={locale === l.locale} onClick={() => setLocale(l.locale)}
            className={`min-h-11 min-w-11 rounded-[10px] px-2 ${locale === l.locale ? "text-ink underline decoration-2 underline-offset-4" : "text-muted hover:text-ink"}`}>
            {l.short}
          </button>
        </span>
      ))}
    </div>
  );
}

/** The pages before the app (sign-in, sign-up, password, invitations, first clinic): one card, the brand and the language on top. */
export function AuthLayout({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col px-4 py-8 sm:py-14">
      <Card className="p-6 sm:p-9">
        <div className="flex items-center justify-between gap-3 border-b border-line pb-4">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-lg bg-brand text-base font-bold text-white">Q</span>
            <span className="text-lg font-extrabold tracking-tight text-ink">QlinicPal</span>
          </div>
          <LanguageSwitch />
        </div>
        <h1 className="mt-7 text-[28px] leading-tight font-extrabold sm:text-[32px]">{title}</h1>
        {intro && <p className="mt-2.5 text-[15px] text-muted">{intro}</p>}
        <div className="mt-7">{children}</div>
      </Card>
    </main>
  );
}
