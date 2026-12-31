import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { AreaTexts } from "@/components/AreaTexts";
import { FilterLine } from "@/components/FilterLine";
import { Alert } from "@/components/ui/Alert";
import { SelectField } from "@/components/ui/Field";
import { PageHeader } from "@/components/ui/PageHeader";
import { buttonClass } from "@/components/ui/styles";
import { TextTabs } from "@/components/ui/TextTabs";
import { AppointmentsToCome, FollowUpsToCome } from "@/features/board/Backlog";
import { Filters, StageBoard, TicketCard } from "@/features/board/Board";
import { OLD_VISIT_STAGES, oneOf, urgentFirst, VISIT_STAGES, type VisitStage } from "@/features/board/stages";
import { bookedKey, mayArrive, type VisitCard } from "@/features/visits/board";
import type { UndoCheckIn } from "@/features/visits/check-in";
import { mayCheckIn } from "@/features/visits/services";
import { Count } from "@/components/ui/Count";
import { useMenuCounts } from "@/features/shell/menu-counts";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { EarlierVisits } from "./EarlierVisits";
import { dueKey, ticketPath, type OnChanged, type TicketView } from "./ticket-view";
import { isUnpaid, visitsOfDay } from "./day";
import { isMine, loadMyDay } from "./my-day";
import { DueTicket, ExpectedTicket, VisitTicket } from "./tickets";
import { ToastBar } from "./ToastBar";
import { useToday } from "./use-today";

const WalkInDialog = lazy(() => import("@/features/visits/ArrivalDialog").then((m) => ({ default: m.WalkInDialog })));

/** Older links: ?column=checked_in opened "Waiting for doctor". */
const LEGACY_COLUMN: Record<string, VisitStage> = { checked_in: "waiting", after: "done" };

/**
 * Today (docs/feature-specs/screen-standard-phase-2.md, ADR 0012), in place of the Queue: every patient of the day on one
 * board, Expected → Waiting → With doctor → Done; payment is checked at check-in (ADR 0019). A follow-up is a visit type written on its ticket. Lab-only
 * patients are on Laboratory. A ticket has one button; tapping it opens its page with every other action. The server
 * checks the order of the steps and who may move a ticket. `?view=backlog` shows what is not for today;
 * `?arrive=walk-in`, `?focus=<appointment id>`, `?column=<step>` (a phone) and `?owing=unpaid` (the filter of Waiting) are read once;
 * `?mine=1` keeps a doctor's own patients (09.15), until Show all.
 */
export function TodayPage() {
  return <AreaTexts areas={TODAY_AREAS}><Today /></AreaTexts>;
}
const TODAY_AREAS = ["ops", "queue"] as const;

function Today() {
  const { t } = useI18n();
  const today = useToday();
  const { organizationId, has, canSee, sites, siteId, chooseSite, board, dueToday, error, toast, hold, clear, say, tell, refresh, ctx, timeZone } = today;
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const backlog = params.get("view") === "backlog";
  const [stage, setStage] = useState<string | null>(() => {
    const c = params.get("column") ?? "";
    return LEGACY_COLUMN[c] ?? oneOf(OLD_VISIT_STAGES, c);
  });
  const [owing, setOwing] = useState<"all" | "unpaid">(() => (params.get("owing") === "unpaid" ? "unpaid" : "all"));
  const me = useClinic().clinic?.membershipId ?? "";
  const mine = params.get("mine") === "1";
  const [seen, setSeen] = useState<string[] | null>(null);
  const { counts, refresh: recount } = useMenuCounts();
  const [walkIn, setWalkIn] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);

  // What a ticket's page did, said here once it is back.
  const { notice, undo } = (location.state as { notice?: string; undo?: UndoCheckIn } | null) ?? {};
  useEffect(() => {
    if (!notice) return;
    tell(notice, undo);
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [notice, undo, tell, navigate, location.pathname, location.search]);

  // "Check in" from another page, or a booked patient to show (an older "?arrive=<id>" link too).
  const wanted = params.get("focus") ?? params.get("arrive");
  useEffect(() => {
    if (!wanted || !board) return;
    const booked = board.booked.find((b) => b.appointmentId === wanted);
    const visit = [...board.visits, ...board.done].find((v) => v.appointmentId === wanted);
    /* eslint-disable react-hooks/set-state-in-effect -- does what the link asked for, once */
    if (wanted === "walk-in") setWalkIn(true);
    else if (booked || visit) {
      setStage(booked ? "expected" : visit!.stage);
      setFocused(booked ? bookedKey(booked) : visit!.id);
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    setParams((p) => { p.delete("arrive"); p.delete("focus"); return p; }, { replace: true });
  }, [wanted, board, setParams]);
  useEffect(() => {
    if (!params.has("column") && !params.has("owing")) return;
    setParams((p) => { p.delete("column"); p.delete("owing"); return p; }, { replace: true });
  }, [params, setParams]);

  const changed = useCallback<OnChanged>((conflict, text, _stay, back) => {
    if (conflict) say(t("queue.changed"), "warn");
    else if (text) tell(text, back);
    void refresh();
  }, [refresh, say, tell, t]);

  const mayAdd = !!siteId && (mayArrive(has) || (board?.services ?? []).some((s) => s.service !== "consultation" && mayCheckIn(s.service, has)));
  const show = (v: TicketView) => <BoardTicket view={v} focused={focused === v.key} />;

  const all = visitsOfDay(board);
  const visits = mine ? all.filter((v) => isMine(v, me, seen)) : all;
  // Which finished visits are mine: asked again when one more is finished.
  const finished = mine ? all.filter((v) => v.stage === "done").length : 0;
  const mayWrite = has("clinical.write");
  useEffect(() => {
    if (!mine || !mayWrite || !organizationId || !siteId) return;
    let live = true;
    loadMyDay(organizationId, siteId).then((d) => { if (live) setSeen(d?.seen ?? null); }, () => undefined);
    return () => { live = false; };
  }, [mine, mayWrite, organizationId, siteId, finished]);
  const at = (s: VisitStage) => urgentFirst(visits.filter((v) => v.stage === s), (v) => v.priority === "urgent",
    (v) => (s === "done" ? v.leftAt ?? v.checkedInAt : v.checkedInAt));
  const cards = (list: VisitCard[]) => list.map((card) => (
    <VisitTicket key={card.id} card={card} ctx={ctx} onChanged={changed}>{show}</VisitTicket>
  ));
  // An older link or tab may still ask for To pay: those patients are in Waiting now.
  const stages: readonly VisitStage[] = board?.checkIn ? VISIT_STAGES : OLD_VISIT_STAGES;
  const waiting = at("waiting");
  const unpaid = waiting.filter(isUnpaid);
  const waitingShown = owing === "unpaid" && board?.checkIn ? unpaid : waiting;
  const booked = urgentFirst(board?.booked ?? [], () => false, (b) => b.startsAt);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.today")}
        action={mayAdd ? <button type="button" onClick={() => setWalkIn(true)} data-testid="board-check-in" className={buttonClass("solid")}>
          {t("board.next")}</button> : null}>
        {canSee && (
          <TextTabs label={t("nav.today")} tabs={[
            { to: "/today", label: t("queue.view.queue"), current: !backlog, testId: "today-queue" },
            { to: "/today?view=backlog", label: <>{t("queue.view.backlog")}<Count n={counts.myToClose} className="ml-1.5" /></>,
              current: backlog, testId: "today-backlog" },
          ]} />
        )}
      </PageHeader>
      {sites && sites.length > 1 && (
        <div className="w-full sm:w-56">
          <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => chooseSite(e.target.value)}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        </div>
      )}
      {mine && !backlog && <FilterLine text="home.only.mine" all="/today" />}
      {error && <Alert>{t(error)}</Alert>}
      {!canSee ? <p className="text-muted" data-testid="today-no-board">{t("today.noBoard")}</p>
        : !board && !error && <p className="text-muted">{t("common.loading")}</p>}
      {canSee && board && (backlog ? (
        <div className="flex flex-col gap-8">
          {board.earlier.length > 0 && (
            <EarlierVisits organizationId={organizationId} visits={board.earlier} mayClose={has("queue.manage") || has("visit.assign")}
              onChanged={() => { void refresh(); recount(); }} />
          )}
          <FollowUpsToCome key={`follow_up-${siteId}`} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has}
            onChanged={(text) => changed(false, text)} />
          <AppointmentsToCome key={`consultation-${siteId}`} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has} />
        </div>
      ) : (
        <StageBoard label={t("nav.today")} testId="today-board" chosen={stage === "payment" && board.checkIn ? "waiting" : stage} onChoose={setStage}
          stages={stages.map((s) => s === "expected"
            ? {
              key: s, title: t("stage.expected"), count: booked.length + dueToday.length, empty: t("board.emptyExpected"),
              cards: <>
                {booked.map((card) => <ExpectedTicket key={bookedKey(card)} card={card} ctx={ctx} onChanged={changed}>{show}</ExpectedTicket>)}
                {dueToday.map((item) => <DueTicket key={dueKey(item)} item={item} ctx={ctx} onChanged={changed}>{show}</DueTicket>)}
              </>,
            }
            : s === "waiting" && board.checkIn ? {
              key: s, title: t("stage.waiting"), count: waiting.length, cards: cards(waitingShown),
              empty: waitingShown.length > 0 ? null : t(owing === "unpaid" ? "stage.empty.unpaid" : "stage.empty.waiting"),
              tools: <Filters testId="filter-waiting" label={t("lab.filter.payment")} value={owing} onChange={setOwing}
                options={[{ key: "all", label: t("lab.filter.all"), count: waiting.length },
                  { key: "unpaid", label: t("checkIn.unpaid"), count: unpaid.length }]} />,
            }
            : { key: s, title: t(`stage.${s}`), count: at(s).length, empty: t(`stage.empty.${s}`), cards: cards(at(s)) })} />
      ))}
      <ToastBar toast={toast} onHold={hold} onClear={clear} />
      <Suspense fallback={null}>
        {walkIn && organizationId && siteId && (
          <WalkInDialog organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has} services={board?.services} booked={board?.booked}
            onClose={() => setWalkIn(false)}
            onExpected={() => {
              setWalkIn(false);
              setStage("expected");
              void refresh();
            }}
            onAdded={(name, ticket, to, how) => {
              setWalkIn(false);
              if ("service" in to) say(t("svc.sent", { number: ticket, name, service: t(`svc.name.${to.service}`) }));
              else {
                setStage(to.stage);
                tell(t(how?.paid ? "board.paidTicketGiven" : "board.ticketGiven", { name, ticket }), how?.undo);
              }
              void refresh();
            }} />
        )}
      </Suspense>
    </div>
  );
}

/** A ticket on the board, scrolled into view once when a link asked for it. */
function BoardTicket({ view: v, focused }: { view: TicketView; focused: boolean }): ReactNode {
  const { t } = useI18n();
  const id = `card-${v.key}`;
  const open = t("lab.board.open");
  useEffect(() => { if (focused) document.getElementById(id)?.scrollIntoView?.({ block: "center", behavior: "smooth" }); }, [focused, id]);
  return (
    <>
      <TicketCard id={id} testId={v.testId} code={v.codeTestId ? <span data-testid={v.codeTestId}>{v.code}</span> : v.code} side={v.side}
        name={v.name} to={ticketPath(v.key)} detail={v.detail} signals={v.signals} labels={v.labels} action={v.main ?? (v.done ? { label: open, to: ticketPath(v.key), testId: "card-open", ariaLabel: `${open} · ${v.name}` } : null)} waiting={v.waiting} done={v.done}
        busy={v.busy} focused={focused} />
      {v.dialogs}
    </>
  );
}
