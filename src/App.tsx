import { useState } from "react";
import { translate, type Locale } from "@/lib/i18n";

export default function App() {
  const [locale, setLocale] = useState<Locale>("fr");
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);

  return (
    <div lang={locale} className="min-h-screen bg-slate-50 text-slate-900">
      <header className="flex items-center justify-between border-b bg-white px-6 py-4">
        <div>
          <h1 className="text-xl font-semibold">{t("app.name")}</h1>
          <p className="text-sm text-slate-600">{t("app.tagline")}</p>
        </div>
        <label className="text-sm">
          {t("shell.language")}{" "}
          <select
            className="rounded border px-2 py-1"
            value={locale}
            onChange={(event) => setLocale(event.target.value as Locale)}
          >
            <option value="fr">Français</option>
            <option value="en">English</option>
          </select>
        </label>
      </header>
      <main className="p-6">
        <p>{t("shell.foundation")}</p>
      </main>
    </div>
  );
}
