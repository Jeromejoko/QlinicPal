import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessageKey } from "@/lib/errors";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { saveNoteDraft, type ClinicalNote, type NoteContent } from "./notes-api";

/** Some codes are shared with other screens whose messages do not fit notes. */
const NOTE_ERRORS: Partial<Record<TranslationKey, TranslationKey>> = {
  "error.NOTE_TOO_LONG": "notes.error.tooLong", "error.NOTHING_TO_CHANGE": "notes.error.nothingChanged",
  "error.REASON_REQUIRED": "notes.error.reason", "error.INVALID_REASON": "notes.error.reason",
  "error.VISIT_CANCELLED": "notes.error.cancelled", "error.INVALID_TRANSITION": "notes.error.state",
};
export const noteErrorKey = (caught: unknown): TranslationKey => {
  const key = errorMessageKey(caught);
  return NOTE_ERRORS[key] ?? key;
};

/** The database answered with a refusal; otherwise the answer was lost and the same request may be sent again. */
export const wasRefused = (caught: unknown) => /^(P0001|PGRST|[0-9A-Z]{5}$)/.test(String((caught as { code?: unknown } | null)?.code ?? ""));

/** A referral being filled in is not saved until it has who and why: the server refuses half of one. */
export const referralHalfFilled = (c: NoteContent) => !!c.referral && (!c.referral.to.trim() || !c.referral.reason.trim());
const savable = (c: NoteContent): NoteContent => (referralHalfFilled(c) ? { ...c, referral: null } : c);

const SAVE_AFTER_MS = 1200;
const RETRY_AFTER_MS = 10_000;

export type SaveState = "idle" | "saving" | "saved" | "failed";

/**
 * The text of a note, saved by itself shortly after each change (TD-077), when the page is hidden and when it closes. One
 * request at a time. A lost answer is asked again with the same key, so nothing is saved twice. The text is never kept
 * in the browser's storage.
 */
export function useNoteDraft(organizationId: string, note: ClinicalNote, initial: NoteContent) {
  const [content, setContent] = useState(initial);
  const [state, setState] = useState<SaveState>("idle");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [retrying, setRetrying] = useState(false);
  const latest = useRef(initial);
  const version = useRef(note);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const running = useRef<Promise<void> | null>(null);
  const lost = useRef<{ content: NoteContent; key: string } | null>(null);

  const save = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    if (running.current) return running.current;
    if (!dirty.current) return Promise.resolve();
    async function loop() {
      while (dirty.current) {
        const retry = lost.current;
        const request = retry ?? { content: savable(latest.current), key: newIdempotencyKey() };
        if (!retry) dirty.current = false;
        setState("saving");
        try {
          version.current = await saveNoteDraft(organizationId, version.current, request.content, request.key);
          lost.current = null;
          setError(null);
          setState("saved");
        } catch (caught) {
          const refused = wasRefused(caught);
          dirty.current = true;
          lost.current = refused ? null : request;
          setError(noteErrorKey(caught));
          setState("failed");
          setRetrying(!refused);
          return;
        }
      }
    }
    running.current = loop().finally(() => { running.current = null; });
    return running.current;
  }, [organizationId]);

  // No answer (the network is down): try again by itself. A refusal waits for the person.
  useEffect(() => {
    if (state !== "failed" || !retrying) return;
    const again = setTimeout(() => void save(), RETRY_AFTER_MS);
    return () => clearTimeout(again);
  }, [state, retrying, save]);

  const edit = useCallback((patch: Partial<NoteContent>) => {
    latest.current = { ...latest.current, ...patch };
    dirty.current = true;
    setContent(latest.current);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
  }, [save]);

  /** Everything written so far, with the version the server holds. */
  const settle = useCallback(async () => {
    await save();
    await running.current;
    return { note: version.current, content: latest.current };
  }, [save]);
  /** Signed or finished: nothing more to save. */
  const stop = useCallback(() => { clearTimeout(timer.current); dirty.current = false; lost.current = null; }, []);

  useEffect(() => {
    const hidden = () => { if (document.visibilityState === "hidden") void save(); };
    const leaving = (e: BeforeUnloadEvent) => { if (dirty.current || running.current) e.preventDefault(); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("beforeunload", leaving);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("beforeunload", leaving);
      void save();
    };
  }, [save]);

  return { content, edit, state, error, save, settle, stop };
}
