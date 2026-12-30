import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useAuth } from "@/lib/auth-context";
import { useI18n } from "@/lib/i18n/context";

/** 01.05: sign out after this long without activity, with a warning for the last minute. */
export const IDLE_LIMIT_MS = 15 * 60 * 1000;
const WARNING_MS = 60 * 1000;
const LAST_ACTIVITY_KEY = "qlinicpal.lastActivity";
/** Read once by the sign-in page to say why the person was signed out. */
export const SIGNED_OUT_IDLE_KEY = "qlinicpal.signedOutIdle";
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "scroll", "touchstart", "wheel"] as const;

const lastActivity = () => Number(localStorage.getItem(LAST_ACTIVITY_KEY) ?? 0);
const noteActivity = () => localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));

/**
 * Shared computers at reception or in a consultation room must not stay open on someone's account. Activity in any tab
 * counts for all tabs (the time of the last activity is shared through local storage). Consultation drafts save as they
 * are typed, so signing out does not lose a note. Renewing the session (about once an hour) is not activity (TD-336).
 */
export function IdleSignOut() {
  const { t } = useI18n();
  const { signOut } = useAuth();
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => noteActivity(), []); // opening the app, once

  useEffect(() => {
    let lastWrite = Date.now();
    const onActivity = () => {
      // Writing on every key or scroll is wasteful; once every few seconds is enough.
      if (Date.now() - lastWrite < 5000) return;
      lastWrite = Date.now();
      noteActivity();
    };
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, onActivity, { passive: true, capture: true });
    const timer = window.setInterval(() => {
      const left = IDLE_LIMIT_MS - (Date.now() - lastActivity());
      if (left <= 0) {
        window.clearInterval(timer);
        sessionStorage.setItem(SIGNED_OUT_IDLE_KEY, "1");
        void signOut();
        return;
      }
      setSecondsLeft(left <= WARNING_MS ? Math.ceil(left / 1000) : null);
    }, 1000);
    return () => {
      window.clearInterval(timer);
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, onActivity, { capture: true });
    };
  }, [signOut]);

  if (secondsLeft === null) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 print:hidden">
      <div role="alertdialog" aria-modal="true" aria-labelledby="idle-warning"
        className="flex w-full max-w-sm flex-col gap-4 rounded-card border border-line bg-surface p-6 shadow-lg">
        <p id="idle-warning" className="text-[15px] font-semibold">{t("idle.warning", { seconds: secondsLeft })}</p>
        <Button onClick={() => { noteActivity(); setSecondsLeft(null); }} autoFocus>{t("idle.stay")}</Button>
      </div>
    </div>
  );
}
