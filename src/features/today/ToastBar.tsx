import { useI18n } from "@/lib/i18n/context";
import type { Toast } from "./use-today";

/** A short message at the bottom of the page, with Undo when the step can be taken back. */
export function ToastBar({ toast, onHold, onClear }: { toast: Toast | null; onHold?: (held: boolean) => void; onClear?: () => void }) {
  const { t } = useI18n();
  if (!toast) return null;
  const { undo } = toast;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 p-4">
      <div key={toast.at} role="status" data-testid="board-toast"
        className={`mx-auto flex max-w-md items-center gap-3 rounded-[10px] border px-4 shadow-lg ${undo ? "py-1" : "py-3"} text-[15px] ${
          toast.tone === "warn" ? "border-danger bg-danger-soft text-danger" : "border-line-strong bg-surface text-ink"}`}>
        <span className="min-w-0 flex-1">{toast.text}</span>
        {undo && (
          <button type="button" data-testid="toast-undo" onClick={() => { onClear?.(); undo(); }}
            onFocus={() => onHold?.(true)} onBlur={() => onHold?.(false)} onMouseEnter={() => onHold?.(true)} onMouseLeave={() => onHold?.(false)}
            className="pointer-events-auto min-h-11 shrink-0 px-2 font-semibold text-brand hover:underline focus-visible:outline-2 focus-visible:outline-brand">
            {t("checkIn.undo")}
          </button>
        )}
      </div>
    </div>
  );
}
