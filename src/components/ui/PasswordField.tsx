import { useId, useState, type InputHTMLAttributes } from "react";
import { useI18n } from "@/lib/i18n/context";

/** A password box with a Show / Hide button, so people can check what they typed (on a phone especially). */
export function PasswordField({ label, hint, error, ...props }:
  { label: string; hint?: string; error?: string | null } & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const { t } = useI18n();
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-ink">{label}</label>
      <div className="relative">
        <input
          id={id}
          type={visible ? "text" : "password"}
          aria-invalid={error ? true : undefined}
          aria-describedby={hint || error ? `${id}-help` : undefined}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={`min-h-11 w-full rounded-[10px] border-2 bg-surface py-0 pr-24 pl-4 text-[15px] text-ink focus:border-ink focus:outline-2 focus:outline-offset-1 focus:outline-brand ${error ? "border-danger" : "border-line-strong"}`}
          {...props}
        />
        <button type="button" onClick={() => setVisible((v) => !v)} aria-pressed={visible} aria-controls={id}
          className="absolute inset-y-1 right-1 min-w-20 rounded-md px-3 text-sm font-semibold text-brand hover:bg-brand-soft focus:outline-2 focus:outline-brand">
          {visible ? t("password.hide") : t("password.show")}
        </button>
      </div>
      {(error || hint) && (
        <p id={`${id}-help`} className={`text-[13px] ${error ? "text-danger" : "text-muted"}`}>{error ?? hint}</p>
      )}
    </div>
  );
}
