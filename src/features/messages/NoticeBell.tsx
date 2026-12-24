import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Bell } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { siteTime } from "@/features/appointments/api";
import { loadSites } from "@/features/visits/api";
import { rememberedSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { listMyNotices, markNoticesSeen, type MyNotices, type Notice } from "./notices-api";

/** How often the bell looks for changes while the app is open. */
const POLL_MS = 60_000;

/**
 * Backlog task 19: the bell of doctors and nurses. "Your day" (today's appointments at this site) and the same-day
 * bookings, moves and cancellations made by someone else. Opening it marks them seen. No message per booking.
 */
export function NoticeBell() {
  const { clinic } = useClinic();
  const takesAppointments = clinic?.roleKeys.some((r) => r === "doctor" || r === "nurse") ?? false;
  if (!clinic || !takesAppointments) return null;
  return <BellButton organizationId={clinic.organizationId} />;
}

function BellButton({ organizationId }: { organizationId: string }) {
  const { t } = useI18n();
  const opsReady = useI18nArea("ops");
  const [siteId, setSiteId] = useState("");
  const [data, setData] = useState<MyNotices | null>(null);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    loadSites(organizationId).then((sites) => { if (live) setSiteId(rememberedSite(organizationId, sites)); }, () => undefined);
    return () => { live = false; };
  }, [organizationId]);

  const refresh = useCallback(() => {
    if (!siteId) return;
    // A bell that cannot load stays quiet: it must never get in the way of the screen.
    listMyNotices(organizationId, siteId).then(setData, () => undefined);
  }, [organizationId, siteId]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // Close on Escape or a click outside.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    const onClick = (e: MouseEvent) => {
      if (!panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onClick); };
  }, [open]);

  if (!data || !opsReady) return null;

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && data && data.unseen > 0) {
      // The "new" marks stay visible while the panel is open; the count goes. Lab notices alone have no event id.
      setData({ ...data, unseen: 0 });
      void markNoticesSeen(organizationId, siteId, data.latestId ?? 0).catch(() => undefined);
    } else if (!next) {
      refresh();
    }
  }

  const time = (iso: string) => siteTime(iso, data.timezone);
  return (
    <div className="relative">
      <button ref={button} type="button" onClick={toggle} aria-expanded={open} aria-controls="notice-panel"
        aria-label={data.unseen > 0 ? t("bell.labelNew", { count: data.unseen }) : t("bell.label")}
        data-testid="notice-bell"
        className="relative flex size-10 items-center justify-center rounded-full border-2 border-line bg-surface text-ink hover:border-ink focus:outline-2 focus:outline-offset-1 focus:outline-brand">
        <Bell aria-hidden className="size-5" />
        {data.unseen > 0 && (
          <span data-testid="notice-count"
            className="absolute -top-1 -right-1 flex min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[12px] font-bold text-white">
            {data.unseen}
          </span>
        )}
      </button>
      {open && (
        <div ref={panel} id="notice-panel" role="region" aria-label={t("bell.title")}
          className="fixed inset-x-3 top-16 z-30 max-h-[75vh] overflow-y-auto rounded-card border-2 border-ink bg-surface p-4 shadow-lg sm:absolute sm:inset-x-auto sm:top-12 sm:right-0 sm:w-96">
          <h2 className="text-[17px] font-bold">{t("bell.dayTitle", { count: data.appointments.length })}</h2>
          {data.appointments.length === 0
            ? <p className="mt-1 text-sm text-muted">{t("bell.dayEmpty")}</p>
            : (
              <ul className="mt-2 flex flex-col" data-testid="notice-day">
                {data.appointments.map((a) => (
                  <li key={a.id} className="flex items-baseline gap-3 border-b border-line-soft py-1.5 text-sm last:border-b-0">
                    <span className="w-12 shrink-0 font-semibold tabular-nums">{time(a.startsAt)}</span>
                    <span className="min-w-0 flex-1 truncate">{a.patientName ?? t("bell.patient")}</span>
                    {a.status === "checked_in" && <Badge tone="success">{t("bell.arrived")}</Badge>}
                  </li>
                ))}
              </ul>
            )}

          <h2 className="mt-4 text-[17px] font-bold">{t("bell.changesTitle")}</h2>
          {data.notices.length === 0
            ? <p className="mt-1 text-sm text-muted">{t("bell.changesEmpty")}</p>
            : (
              <ul className="mt-2 flex flex-col gap-2" data-testid="notice-changes">
                {data.notices.map((n) => (
                  <li key={n.id} className="rounded-[10px] border border-line-soft px-3 py-2 text-sm">
                    <p className="font-semibold">
                      {n.isNew && <span className="mr-1.5 inline-block size-2 rounded-full bg-brand align-middle" aria-hidden />}
                      {noticeLine(n, time, t)}
                    </p>
                    <p className="text-[13px] text-muted">
                      {n.patientName ?? t("bell.patient")}
                      {n.by && ` · ${t("bell.by", { name: n.by, time: time(n.occurredAt) })}`}
                      {n.isNew && <span className="sr-only"> · {t("bell.new")}</span>}
                    </p>
                  </li>
                ))}
              </ul>
            )}

          <LabSection data={data} time={time} close={() => setOpen(false)} />

          <div className="mt-4 flex flex-col gap-1.5 text-sm">
            <Link to="/appointments" onClick={() => setOpen(false)} className="font-semibold underline">{t("bell.openCalendar")}</Link>
            {!data.morningSummary && (
              <Link to="/account" onClick={() => setOpen(false)} className="text-muted underline">{t("bell.getSummary")}</Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function noticeLine(n: Notice, time: (iso: string) => string, t: ReturnType<typeof useI18n>["t"]): string {
  if (n.event === "booked") return t("bell.booked", { time: time(n.startsAt) });
  if (n.event === "cancelled") return t("bell.cancelled", { time: time(n.startsAt) });
  if (n.removed) return t("bell.movedAway", { time: time(n.from ?? n.startsAt) });
  return n.from ? t("bell.moved", { from: time(n.from), to: time(n.startsAt) }) : t("bell.booked", { time: time(n.startsAt) });
}

/**
 * UAT-56: results of my requests confirmed today. Each opens the report; abnormal and critical are marked. A doctor
 * also sees how many results wait for a doctor (UAT-46).
 */
function LabSection({ data, time, close }: { data: MyNotices; time: (iso: string) => string; close: () => void }) {
  const { t } = useI18n();
  return (
    <>
      <h2 className="mt-4 text-[17px] font-bold">{t("bell.labTitle")}</h2>
      {data.labToConfirm !== null && data.labToConfirm > 0 && (
        <Link to="/lab/confirm" onClick={close} data-testid="notice-lab-confirm"
          className="mt-2 flex min-h-11 items-center rounded-[10px] border-2 border-warning px-3 text-sm font-semibold text-ink">
          {t("bell.toConfirm", { count: data.labToConfirm })}
        </Link>
      )}
      {data.lab.length === 0
        ? <p className="mt-1 text-sm text-muted">{t("bell.labEmpty")}</p>
        : (
          <ul className="mt-2 flex flex-col gap-2" data-testid="notice-lab">
            {data.lab.map((n) => (
              <li key={n.orderId}>
                <Link to={`/lab/orders/${n.orderId}/report`} onClick={close}
                  className="flex flex-col rounded-[10px] border border-line-soft px-3 py-2 text-sm hover:bg-canvas">
                  <span className="flex flex-wrap items-center gap-1.5 font-semibold">
                    {n.isNew && <span className="inline-block size-2 rounded-full bg-brand" aria-hidden />}
                    {t(n.allDone ? "bell.labReady" : "bell.labPartly", { number: n.orderNumber })}
                    {n.flag === "critical" && <Badge tone="danger">{t("bell.labCritical")}</Badge>}
                    {n.flag === "abnormal" && <Badge tone="warning">{t("bell.labAbnormal")}</Badge>}
                  </span>
                  <span className="text-[13px] text-muted">
                    {n.patientName ?? t("bell.patient")} · {time(n.at)}
                    {n.isNew && <span className="sr-only"> · {t("bell.new")}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
    </>
  );
}
