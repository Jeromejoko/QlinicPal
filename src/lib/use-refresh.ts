import { useEffect } from "react";

/** UAT-13: read again every `ms` milliseconds and as soon as the tab is shown again (no page reload needed). */
export function useRefresh(read: () => void, ms: number, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    read();
    const timer = window.setInterval(read, ms);
    const back = () => { if (document.visibilityState === "visible") read(); };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [read, ms, enabled]);
}
