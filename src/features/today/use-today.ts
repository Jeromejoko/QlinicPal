import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listBacklog, type BacklogItem } from "@/features/board/api";
import { titleCaseName } from "@/features/patients/format";
import { canSeeToday } from "@/features/shell/menu";
import { loadSites, type Site } from "@/features/visits/api";
import { undoVisitCheckIn, type UndoCheckIn } from "@/features/visits/check-in";
import { busyDetail, loadReceptionBoard, type ReceptionBoard } from "@/features/visits/board";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { drName } from "@/lib/doctor";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useRefresh } from "@/lib/use-refresh";
import { newIdempotencyKey } from "@/lib/supabase";
import type { TicketContext } from "./ticket-view";
import { useToast } from "./use-toast";

/** Live: read again every 5 seconds, and at once when the page comes back into view. */
const REFRESH_MS = 5_000;

export interface Toast { text: string; tone: "ok" | "warn"; at: number; undo?: () => void }

/** Today's tickets at the site this device works at, for the board and for a ticket's page. */
export function useToday() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId ?? "";
  const has = useCallback((p: string) => clinic?.permissions.has(p) ?? false, [clinic]);
  const canSee = canSeeToday(clinic?.permissions);
  const mayPlan = has("appointment.manage") || has("visit.assign");
  const me = useMemo(() => (clinic ? { membershipId: clinic.membershipId, isDoctor: clinic.roleKeys.includes("doctor") } : null), [clinic]);
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [board, setBoard] = useState<ReceptionBoard | null>(null);
  const [dueToday, setDueToday] = useState<BacklogItem[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const { toast, say, hold, clear } = useToast();
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(0);

  useEffect(() => {
    if (!organizationId) return;
    loadSites(organizationId).then((list) => { setSites(list); setSiteId(rememberedSite(organizationId, list)); },
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId]);

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId || !canSee) return;
    const request = ++latest.current;
    try {
      const [b, due] = await Promise.all([loadReceptionBoard(organizationId, siteId),
        mayPlan ? listBacklog(organizationId, siteId, "follow_up").then((x) => x.dueToday, () => []) : Promise.resolve([] as BacklogItem[])]);
      if (request !== latest.current) return;
      setBoard(b);
      setDueToday(due);
      setError(null);
      setNow(Date.now());
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId, canSee, mayPlan]);
  const read = useCallback(() => void refresh(), [refresh]);
  // Colleagues pay, start and finish from other screens.
  useRefresh(read, REFRESH_MS, canSee && !!siteId);

  /** Why a request failed, in a few words: the busy doctor, a colleague's change, or the server's reason. */
  const reasonOf = useCallback((caught: unknown) => {
    const busy = busyDetail(caught);
    if (busy) {
      return t("board.doctorBusy", { doctor: drName(t, busy.doctor),
        patient: [busy.ticket, busy.patient ? titleCaseName({ familyName: busy.patient, givenNames: "" }) : null].filter(Boolean).join(" · ") });
    }
    const code = errorMessageKey(caught);
    return code === "error.CONFLICT" || code === "error.INVALID_TRANSITION" ? t("queue.changed") : t(code);
  }, [t]);
  /** Says what was done, with Undo after a check-in that can be taken back. */
  const tell = useCallback((text: string, undo?: UndoCheckIn | null) => say(text, "ok", undo ? () => {
    undoVisitCheckIn(organizationId, undo, newIdempotencyKey()).then(() => say(t("board.checkInUndone", { name: undo.name })),
      (caught: unknown) => say(reasonOf(caught), "warn")).finally(() => void refresh());
  } : undefined), [organizationId, reasonOf, refresh, say, t]);
  const chooseSite = useCallback((id: string) => {
    setSiteId(id);
    setBoard(null);
    setDueToday([]);
    if (organizationId) rememberSite(organizationId, id);
  }, [organizationId]);

  const timeZone = board?.timezone ?? sites?.find((s) => s.id === siteId)?.timezone ?? "UTC";
  const ctx: TicketContext = { organizationId, siteId, timeZone, currency: board?.currency ?? "", has, me,
    inRoom: board?.inRoom ?? [], now, today: board?.today ?? "", say, reasonOf,
    checkIn: board?.checkIn ?? false };
  return { organizationId, has, canSee, sites, siteId, chooseSite, board, dueToday, error, toast, hold, clear, say, tell, refresh, ctx, timeZone };
}
