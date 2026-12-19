import { useEffect, useRef, useState } from "react";

/**
 * 03.02 calendar redesign: a popover under its button. Esc or a click outside closes it and puts the focus back on the
 * button; the first field or button inside takes the focus when it opens. No library (docs/05-Design-System.md).
 */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (focus: boolean) => { setOpen(false); if (focus) button.current?.focus(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); close(true); } };
    const click = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", click);
    // The chosen day, else the first field or button.
    const first = panel.current?.querySelector<HTMLElement>("[aria-current='date']")
      ?? panel.current?.querySelector<HTMLElement>("input, button");
    first?.focus();
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("mousedown", click);
    };
  }, [open]);
  return { open, setOpen, button, panel, close: () => { setOpen(false); button.current?.focus(); } };
}
