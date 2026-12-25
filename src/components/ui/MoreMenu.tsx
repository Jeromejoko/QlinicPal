import { useEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";

export interface MoreMenuItem { key: string; label: string; onClick: () => void; danger?: boolean }

/**
 * The "⋯" menu: actions that are not the next step (moved from the queue card, reused by the lab request, UAT-42).
 * Opens under the button, or above it when there is more room there; scrolls when even that is too short. Closes on
 * Escape or a click outside.
 */
export function MoreMenu({ label, title, items }: { label: string; title: string; items: MoreMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top?: number; bottom?: number; right: number; maxHeight: number }>({ top: 0, right: 0, maxHeight: 0 });
  const box = useRef<HTMLDivElement>(null);

  function toggle() {
    const r = box.current?.getBoundingClientRect();
    if (r) {
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const right = Math.max(8, window.innerWidth - r.right);
      setPlace(below >= Math.min(above, 360)
        ? { top: r.bottom + 4, right, maxHeight: below }
        : { bottom: window.innerHeight - r.top + 4, right, maxHeight: above });
    }
    setOpen(!open);
  }

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);

  if (items.length === 0) return null;
  const itemClass = "flex min-h-11 w-full items-center rounded-[10px] px-3 text-left text-[15px] hover:bg-canvas";
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-expanded={open} aria-haspopup="true" aria-label={label} title={title}
        onClick={toggle} data-testid="card-menu"
        className="flex size-11 items-center justify-center rounded-[10px] text-muted hover:bg-canvas hover:text-ink">
        <MoreHorizontal aria-hidden className="size-5" />
      </button>
      {open && (
        <ul role="menu" style={{ top: place.top, bottom: place.bottom, right: place.right, maxHeight: place.maxHeight }}
          className="fixed z-30 flex min-w-60 flex-col overflow-y-auto rounded-card border-2 border-ink bg-surface p-1.5 shadow-lg">
          {items.map((item) => (
            <li key={item.key}>
              <button type="button" role="menuitem" className={`${itemClass} ${item.danger ? "text-danger" : "text-ink"}`}
                data-testid={`menu-${item.key}`} onClick={() => { setOpen(false); item.onClick(); }}>{item.label}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
