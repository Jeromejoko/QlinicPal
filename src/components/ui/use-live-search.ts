import { useCallback, useEffect, useRef, useState } from "react";

/** UAT-52: see Search.tsx. Older answers never replace newer ones. */
/** The answers to a search typed in `query`, `delay` ms after the last key, from `minChars` characters. */
export function useLiveSearch<T>(query: string, run: (text: string) => Promise<T[]>, { minChars = 2, delay = 300 } = {}) {
  const [state, setState] = useState<{ text: string; results: T[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef(0);
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; });
  const text = query.trim();
  const ready = text.length >= minChars;

  const go = useCallback((value: string) => {
    const ask = ++latest.current;
    setBusy(true);
    setError(null);
    runRef.current(value).then((results) => {
      if (ask !== latest.current) return;
      setState({ text: value, results });
      setBusy(false);
    }, (caught: unknown) => {
      if (ask !== latest.current) return;
      setError(caught);
      setBusy(false);
    });
  }, []);

  useEffect(() => {
    if (!ready) {
      latest.current += 1;
      return;
    }
    const timer = window.setTimeout(() => go(text), delay);
    return () => window.clearTimeout(timer);
  }, [text, ready, delay, go]);

  return {
    /** null before the first answer, and while fewer than `minChars` characters are typed. */
    results: ready ? state?.results ?? null : null,
    /** The text the shown results answer. */
    answered: ready ? state?.text ?? null : null,
    busy: ready && busy,
    error: ready ? error : null,
    /** Enter: search now, without waiting. */
    now: () => { if (ready) go(text); },
    /** Search the same text again (after a change). */
    again: () => { if (state) go(state.text); },
  };
}
