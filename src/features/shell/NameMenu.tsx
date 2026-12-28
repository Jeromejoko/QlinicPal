import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ChevronDown } from "lucide-react";
import { LanguageSelect } from "@/components/ui/LanguageSelect";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { readOnlyLists } from "./menu";

const row = "flex min-h-11 w-full items-center rounded-[10px] px-3 text-left text-[15px] text-ink hover:bg-line-soft";

/** Under the person's name: their account, the lists they may only read, the language and Sign out (screen standard, phase 5). */
export function NameMenu() {
  const { t } = useI18n();
  const { session, signOut } = useAuth();
  const { clinic } = useClinic();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const fullName = (session?.user.user_metadata?.full_name as string | undefined) || session?.user.email;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    const onClick = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onClick); };
  }, [open]);

  const close = () => setOpen(false);
  return (
    <div ref={box} className="relative">
      <button ref={button} type="button" aria-expanded={open} aria-controls="name-menu" onClick={() => setOpen(!open)} data-testid="name-menu"
        className="flex min-h-11 items-center gap-1.5 rounded-[10px] px-2 text-sm font-semibold text-ink hover:bg-line-soft">
        <span className="max-w-48 truncate">{fullName}</span>
        <ChevronDown aria-hidden className={`size-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id="name-menu" className="absolute right-0 z-30 mt-1 flex w-64 flex-col rounded-[14px] border border-line bg-surface p-1.5 shadow-lg">
          <Link to="/account" onClick={close} className={row}>{t("account.title")}</Link>
          {readOnlyLists(clinic?.permissions).map((l) => <Link key={l.path} to={l.path} onClick={close} className={row}>{t(l.key)}</Link>)}
          <div className="my-1 border-y border-line-soft px-3 py-2"><LanguageSelect /></div>
          <button type="button" onClick={() => void signOut()} className={row}>{t("common.signOut")}</button>
        </div>
      )}
    </div>
  );
}
