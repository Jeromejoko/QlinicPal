import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, NavLink, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { SelectField, TextField } from "@/components/ui/Field";
import { PageHeader } from "@/components/ui/PageHeader";
import { NoMatch, SearchField } from "@/components/ui/Search";
import { buttonClass } from "@/components/ui/styles";
import { StageBoard, TicketCard, type TicketLabel } from "@/features/board/Board";
import { urgentFirst, waitingMinutes } from "@/features/board/stages";
import { useClock, useWait } from "@/features/today/format";
import { ServiceLists } from "@/features/visits/ServiceLists";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useRefresh } from "@/lib/use-refresh";
import { loadSetup, type Location } from "./api";
import { CounterSell, SaleSheet, SalesOfDay } from "./CounterSales";
import { canSetUpStock } from "./helpers";
import { GivenOut, RxSheet } from "./PharmacyDispensing";
import { listPharmacyBoard, PHARMACY_STAGES, ticketCode, type PharmacyBoard, type PharmacyTicket } from "./pharmacy-board";

const REFRESH_MS = 5_000;
const WAIT_MS = 300;
const PHARMACY_KEY = "qlinicpal.pharmacy";

/** The pharmacy this device works at, remembered (per clinic), as the site on Today. */
function usePharmacy() {
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("pharmacy.dispense") ?? false;
  const [locations, setLocations] = useState<Location[] | null>(null);
  const [locationId, setLocationId] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSetup(organizationId).then((s) => {
      const found = s.locations.filter((l) => l.kind === "pharmacy" && !l.archived);
      const saved = localStorage.getItem(`${PHARMACY_KEY}.${organizationId}`);
      setLocations(found);
      setLocationId((current) => current || (found.find((l) => l.id === saved)?.id ?? found[0]?.id ?? ""));
    }, (caught: unknown) => { setLocations([]); setError(errorMessageKey(caught)); });
  }, [organizationId, allowed]);
  const choose = (id: string) => { setLocationId(id); if (organizationId) localStorage.setItem(`${PHARMACY_KEY}.${organizationId}`, id); };
  return { clinic, allowed, locations, here: locations?.find((l) => l.id === locationId) ?? null, choose, error };
}

type Here = { organizationId: string; location: Location };

/** What every Pharmacy page shares: who may open it, the choice of pharmacy when there are several, and its errors. */
function PharmacyFrame({ header, children, wide = false }: { header?: ReactNode; children: (here: Here) => ReactNode; wide?: boolean }) {
  const { t } = useI18n();
  const { clinic, allowed, locations, here, choose, error } = usePharmacy();
  // The prices and the stock of the pharmacy are on Stock, for the people who saw them here before.
  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  return (
    <div className={`flex flex-col gap-5 ${wide ? "" : "max-w-4xl"}`}>
      {header}
      {locations && locations.length === 0 && !error && (
        <Alert tone="info">
          {t("pharmacy.noLocation")}{" "}
          {canSetUpStock(clinic?.permissions) && <Link to="/stock/setup" className="font-semibold underline">{t("stock.goSetup")}</Link>}
        </Alert>
      )}
      {error && <Alert>{t(error)}</Alert>}
      {locations && locations.length > 1 && here && (
        <div className="w-full sm:w-72">
          <SelectField label={t("pharmacy.location")} value={here.id} onChange={(e) => choose(e.target.value)}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
          </SelectField>
        </div>
      )}
      {clinic && here && children({ organizationId: clinic.organizationId, location: here })}
    </div>
  );
}

/** The one main button (New sale) and the small links: board, backlog, history. */
function PharmacyHeader({ earlier = 0, view }: { earlier?: number; view: "board" | "backlog" | "history" }) {
  const { t } = useI18n();
  const links = [
    { to: "/pharmacy", label: t("pharmacy.nav.today"), on: view === "board" },
    { to: "/pharmacy?view=backlog", label: earlier > 0 ? t("pharmacy.nav.backlogCount", { n: earlier }) : t("pharmacy.nav.backlog"), on: view === "backlog" },
    { to: "/pharmacy/history", label: t("pharmacy.nav.history"), on: view === "history" },
  ];
  return (
    <PageHeader title={t("nav.pharmacy")} action={<Link to="/pharmacy/new" className={buttonClass("solid")}>{t("pharmacy.newSale")}</Link>}>
      <nav aria-label={t("nav.pharmacy")} className="flex flex-wrap gap-x-5">
        {links.map((l) => (
          <NavLink key={l.to} to={l.to} aria-current={l.on ? "page" : undefined}
            className={`inline-flex min-h-11 items-center text-sm ${l.on ? "font-semibold text-ink" : "text-brand hover:underline"}`}>{l.label}</NavLink>
        ))}
      </nav>
    </PageHeader>
  );
}

function BackLink() {
  const { t } = useI18n();
  return <Link to="/pharmacy" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">← {t("nav.pharmacy")}</Link>;
}

/**
 * Pharmacy (screen standard, phase 4, ADR 0014): one board, To pay → To give → Done, for prescriptions and walk-in sales.
 * A ticket's page has the rest. `?view=backlog` shows what is not finished from earlier days. The tabs this page had
 * before (`?tab=`) lead to where their content is now.
 */
export function PharmacyPage() {
  const [params] = useSearchParams();
  const [earlier, setEarlier] = useState(0);
  const tab = params.get("tab");
  const note = params.get("note");
  if (tab === "stock") return <Navigate to="/stock" replace />;
  if (note) return <Navigate to={`/pharmacy/rx/${encodeURIComponent(note)}`} replace />;
  if (tab === "sell") return <Navigate to="/pharmacy/new" replace />;
  if (tab === "sales" || tab === "given") return <Navigate to="/pharmacy/history" replace />;
  const backlog = params.get("view") === "backlog";
  return (
    <PharmacyFrame wide header={<PharmacyHeader view={backlog ? "backlog" : "board"} earlier={earlier} />}>
      {({ organizationId, location }) => (
        <Board key={`${location.facilityId}-${backlog}`} organizationId={organizationId} facilityId={location.facilityId} backlog={backlog}
          onEarlier={setEarlier} />
      )}
    </PharmacyFrame>
  );
}

function Board({ organizationId, facilityId, backlog, onEarlier }: {
  organizationId: string; facilityId: string; backlog: boolean; onEarlier: (n: number) => void;
}) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const column = useSearchParams()[0].get("column");
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [board, setBoard] = useState<{ query: string; data: PharmacyBoard } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<TranslationKey | null>(null);
  const latest = useRef(0);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), WAIT_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const read = useCallback(() => {
    const request = ++latest.current;
    listPharmacyBoard(organizationId, facilityId, backlog, query).then((data) => {
      if (request !== latest.current) return;
      setBoard({ query, data });
      setNow(Date.now());
      setError(null);
      onEarlier(data.earlier);
    }, (caught: unknown) => { if (request === latest.current) setError(errorMessageKey(caught)); });
  }, [organizationId, facilityId, backlog, query, onEarlier]);
  useRefresh(read, REFRESH_MS);

  const has = (p: string) => clinic?.permissions.has(p) ?? false;
  const tickets = board?.data.tickets ?? [];
  // The backlog has nothing finished; a search shows every step it finds.
  const stages = PHARMACY_STAGES.filter((s) => s !== "done" || !backlog || !!board?.query);
  return (
    <>
      <SearchField className="w-full sm:w-[30rem]" label={t("pharmacy.search")} hideLabel placeholder={t("pharmacy.search")} value={typed} maxLength={80}
        onChange={(e) => setTyped(e.target.value)} onEnter={() => setQuery(typed.trim())} />
      {error && <Alert>{t(error)}</Alert>}
      {/* Pharmacy check-ins made before the board (P-001) are shown until they are finished. */}
      {!backlog && <ServiceLists organizationId={organizationId} siteId={facilityId} has={has} only={["pharmacy"]} hideEmpty />}
      {!board && !error && <p className="text-muted">{t("common.loading")}</p>}
      {board && (board.query && tickets.length === 0 ? <NoMatch>{t("pharmacy.noMatch")}</NoMatch> : (
        <StageBoard label={t("nav.pharmacy")} testId="pharmacy-board" initial={column} stages={stages.map((s) => {
          const list = tickets.filter((x) => x.stage === s);
          // Waiting work: urgent, then the oldest. Done: the latest first.
          const cards = s === "done" ? [...list].sort((a, b) => b.at.localeCompare(a.at)) : urgentFirst(list, (x) => x.urgent, (x) => x.at);
          return {
            key: s, title: t(`pharmacy.stage.${s}`), count: cards.length, empty: t(backlog ? "pharmacy.backlogEmpty" : `pharmacy.stageEmpty.${s}`),
            cards: cards.map((x) => <PharmacyTicketCard key={x.id} ticket={x} now={now} timeZone={board.data.timezone} takesMoney={has("payment.record")} />),
          };
        })} />
      ))}
    </>
  );
}

function PharmacyTicketCard({ ticket: x, now, timeZone, takesMoney }: { ticket: PharmacyTicket; now: number; timeZone: string; takesMoney: boolean }) {
  const { t, locale } = useI18n();
  const wait = useWait();
  const clock = useClock(timeZone);
  const name = x.name || t("counter.noBuyer");
  const to = x.kind === "rx" ? `/pharmacy/rx/${x.id}` : `/pharmacy/sales/${x.id}`;
  const minutes = waitingMinutes(x.at, now);
  const day = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { day: "numeric", month: "short", timeZone }).format(new Date(x.at));
  const labels: TicketLabel[] = [
    ...(x.urgent ? [{ key: "urgent", text: t("stage.urgent"), tone: "alert", testId: "badge-urgent" } as const] : []),
    ...(x.paid ? [{ key: "paid", text: t("gate.badge.paid"), tone: "info", testId: "badge-paid" } as const] : []),
  ];
  const action = x.stage === "done" ? { label: t("pharmacy.openRx"), to }
    : x.stage === "give" ? { label: t("pharmacy.giveMedicine"), to }
      : !x.prepared ? { label: t("pharmacy.prepare"), to }
        : takesMoney ? { label: t("stage.paymentAction"),
          to: x.kind === "sale" ? `/finance/invoices/counter/${x.invoiceId}` : `/finance/invoices/visits/${x.visitId}` } : null;
  return (
    <TicketCard testId="pharmacy-ticket" code={ticketCode(t, x)} name={name} to={to} done={x.stage === "done"} labels={labels}
      side={x.stage === "done" && minutes < 24 * 60 ? clock(x.at) : minutes < 24 * 60 ? wait(minutes) : day}
      detail={t(x.medicines === 1 ? "pharmacy.oneMedicine" : "pharmacy.medicines", { n: x.medicines })}
      action={action && { ...action, ariaLabel: `${action.label} · ${name}` }} waiting={action ? null : t("stage.waitingPayment")} />
  );
}

/** New sale: medicine for someone without a prescription from this clinic. */
export function NewSalePage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <PharmacyFrame header={<PageHeader back={<BackLink />} title={t("pharmacy.newSale")} />}>
      {({ organizationId, location }) => (
        <CounterSell key={location.id} organizationId={organizationId} location={location}
          onCreated={(sale, notice) => void navigate(`/pharmacy/sales/${sale.saleId}`, { state: { notice } })} />
      )}
    </PharmacyFrame>
  );
}

/** A prescription's ticket. */
export function PharmacyRxPage() {
  const { noteId = "" } = useParams();
  return (
    <PharmacyFrame>
      {({ organizationId, location }) => (
        <RxSheet key={`${noteId}-${location.id}`} organizationId={organizationId} location={location} noteId={noteId} back={<BackLink />} />
      )}
    </PharmacyFrame>
  );
}

/** A walk-in sale's ticket. */
export function PharmacySalePage() {
  const { saleId = "" } = useParams();
  const { state } = useLocation() as { state: { notice?: string } | null };
  return (
    <PharmacyFrame>
      {({ organizationId, location }) => (
        <SaleSheet key={saleId} organizationId={organizationId} facilityId={location.facilityId} saleId={saleId} notice={state?.notice ?? null}
          back={<BackLink />} />
      )}
    </PharmacyFrame>
  );
}

const localToday = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

/** History: the medicines given and the sales of any day, to open one again (for example when medicine is brought back). */
export function PharmacyHistoryPage() {
  const { t } = useI18n();
  const [dayIso, setDayIso] = useState(localToday);
  return (
    <PharmacyFrame header={<PharmacyHeader view="history" />}>
      {({ organizationId, location }) => (
        <>
          <div className="w-44"><TextField type="date" label={t("pharmacy.day")} value={dayIso} onChange={(e) => setDayIso(e.target.value)} /></div>
          {dayIso && <GivenOut organizationId={organizationId} facilityId={location.facilityId} dayIso={dayIso} />}
          {dayIso && <SalesOfDay organizationId={organizationId} facilityId={location.facilityId} dayIso={dayIso} />}
        </>
      )}
    </PharmacyFrame>
  );
}
