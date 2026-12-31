import { Link } from "react-router";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { AreaTexts } from "./AreaTexts";

/** A page opened by a number of Home on a part of its list says so, and shows everything again in one tap (ADR 0020). */
export function FilterLine({ text, all }: { text: TranslationKey; /** The page without the filter. */ all: string }) {
  return <AreaTexts areas="home" quiet><Line text={text} all={all} /></AreaTexts>;
}

function Line({ text, all }: { text: TranslationKey; all: string }) {
  const { t } = useI18n();
  return (
    <p className="flex flex-wrap items-center gap-x-3 text-[15px]" data-testid="filter-line">
      <span className="text-muted">{t(text)}</span>
      <Link to={all} className="inline-flex min-h-11 items-center font-semibold text-brand hover:underline" data-testid="filter-line-all">{t("home.showAll")}</Link>
    </p>
  );
}
