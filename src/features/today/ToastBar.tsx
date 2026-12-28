import type { Toast } from "./use-today";

/** A short message at the bottom of the page. */
export function ToastBar({ toast }: { toast: Toast | null }) {
  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 p-4">
      <div key={toast.at} role="status" data-testid="board-toast"
        className={`mx-auto max-w-md rounded-[10px] border px-4 py-3 text-[15px] shadow-lg ${
          toast.tone === "warn" ? "border-danger bg-danger-soft text-danger" : "border-line-strong bg-surface text-ink"}`}>
        {toast.text}
      </div>
    </div>
  );
}
