import { useCallback, useEffect, useState } from "react";
import type { Toast } from "./use-today";

const TOAST_MS = 3_000;
/** Undo stays longer, and as long as the pointer or the keyboard is on it. */
const UNDO_MS = 10_000;

/** One short message at a time, gone by itself. */
export function useToast() {
  const [toast, setToast] = useState<Toast | null>(null);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!toast || held) return;
    const timer = setTimeout(() => setToast(null), toast.undo ? UNDO_MS : TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast, held]);
  const say = useCallback((text: string, tone: Toast["tone"] = "ok", undo?: () => void) => {
    setHeld(false);
    setToast({ text, tone, at: Date.now(), undo });
  }, []);
  const clear = useCallback(() => { setHeld(false); setToast(null); }, []);
  return { toast, say, hold: setHeld, clear };
}
