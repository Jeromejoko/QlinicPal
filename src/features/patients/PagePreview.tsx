import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/context";

/**
 * TD-241: a register page photo shown inside the patient file, with a zoom. Opened only on a click (the opening is
 * logged by the server before the link is made); Escape or Close shuts it.
 */
export function PagePreview({ title, url, onClose }: { title: string; url: string; onClose: () => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="page-preview-title" data-testid="page-preview"
      className="m-auto h-[92vh] w-[min(96vw,64rem)] rounded-card border-2 border-ink bg-surface p-0 text-ink backdrop:bg-ink/40">
      <div className="flex h-full flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
          <h2 id="page-preview-title" className="font-bold">{title}</h2>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" aria-pressed={zoomed} onClick={() => setZoomed(!zoomed)} data-testid="page-zoom">
              {t(zoomed ? "imp.preview.fit" : "imp.preview.zoom")}
            </Button>
            <Button size="sm" onClick={() => dialog.current?.close()} data-testid="page-close">{t("imp.preview.close")}</Button>
          </div>
        </div>
        <div className="flex-1 overflow-auto bg-canvas p-2">
          <img src={url} alt={title} data-testid="page-preview-image"
            className={zoomed ? "max-w-none" : "mx-auto max-h-full w-full object-contain"} />
        </div>
      </div>
    </dialog>
  );
}
