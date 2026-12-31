import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { ChevronRight } from "lucide-react";
import { AreaTexts } from "@/components/AreaTexts";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/Field";
import { MoreMenu } from "@/components/ui/MoreMenu";
import { PageHeader } from "@/components/ui/PageHeader";
import { buttonClass, panelClass } from "@/components/ui/styles";
import { siteToday } from "@/features/appointments/api";
import { AlertText } from "@/features/board/CalmList";
import { useMoney } from "@/features/billing/format";
import { useAuth } from "@/lib/auth-context";
import { useI18n } from "@/lib/i18n/context";
import { HOME_ROWS, type HomeItem } from "./follow-ups";
import { greetingKey, longDate } from "./greeting";
import { ACTIONS, isMoney, NUMBERS, splitActions, type ActionKey, type HomeValue, type NumberKey } from "./setups";
import { useHome } from "./use-home";
import { useWording } from "./wording";

/** "ops" and "queue" hold the words of Today: a number has the same name on both pages. */
const HOME_AREAS = ["home", "ops", "queue"] as const;

/**
 * Home (docs/feature-specs/09.15-home.md, ADR 0020): a greeting, three numbers, the quick actions and what to follow up. One
 * layout for every role; setups.ts says what each role sees. It only sums up and links: the work is done on the other pages.
 */
export function HomePage() {
  return <AreaTexts areas={HOME_AREAS}><Home /></AreaTexts>;
}

/** /home/follow-ups: the whole list behind "See all". */
export function HomeFollowUpsPage() {
  return <AreaTexts areas={HOME_AREAS}><AllFollowUps /></AreaTexts>;
}

function Home() {
  const { t, locale } = useI18n();
  const { session } = useAuth();
  const home = useHome();
  const { setup, has, sites, siteId, chooseSite, timeZone, now, values, next, error, retry } = home;
  const name = (session?.user.user_metadata?.full_name as string | undefined)?.trim();
  if (!setup) return null;
  const { main, beside, more } = splitActions(setup.actions, has);

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <PageHeader title={timeZone ? <>{t(greetingKey(now, timeZone))}{name ? `${t("home.comma")}${name}` : ""}</> : t("nav.home")}>
        {timeZone && <p className="text-[15px] text-muted" data-testid="home-date">{longDate(now, timeZone, locale)}</p>}
      </PageHeader>
      {sites && sites.length > 1 && (
        <div className="w-full sm:w-56">
          <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => chooseSite(e.target.value)}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        </div>
      )}
      {error && <Failed text={t(error)} onRetry={retry} />}
      {setup.numbers.length > 0 && (
        <ul className={`grid gap-2 sm:gap-4 ${setup.numbers.some(isMoney) ? "grid-cols-2 lg:grid-cols-3 max-lg:[&>:first-child]:col-span-2" : "grid-cols-3"}`} aria-label={t("home.numbers")} data-testid="home-numbers">
          {setup.numbers.map((key) => <NumberCard key={key} number={key} value={values[key]} siteId={siteId} today={timeZone ? siteToday(timeZone, now) : ""} />)}
        </ul>
      )}
      {main && (
        <div className="flex flex-wrap items-center gap-3" data-testid="home-actions">
          <Action action={main} to={next[main]} solid />
          {beside.map((key) => <Action key={key} action={key} />)}
          <More keys={more} />
        </div>
      )}
      {!main && setup.numbers.length === 0 && <p className="text-[15px] text-muted" data-testid="home-menu">{t("home.useMenu")}</p>}
      <FollowUps home={home} limit={HOME_ROWS} heading={<h2 className="text-lg font-bold">{t("home.followUps")}</h2>} />
    </div>
  );
}

function AllFollowUps() {
  const { t } = useI18n();
  const home = useHome();
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={t("home.followUps")}
        back={<Link to="/home" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">← {t("nav.home")}</Link>} />
      {home.error && !home.sites && <Failed text={t(home.error)} onRetry={home.retry} />}
      <FollowUps home={home} />
    </div>
  );
}

/** A count, or an amount in smaller figures, whose currency may go to the next line. "–" until it is known. */
function NumberCard({ number, value, siteId, today }: { number: NumberKey; value: HomeValue | undefined; siteId: string; today: string }) {
  const { t } = useI18n();
  const money = useMoney();
  const { label, to } = NUMBERS[number];
  const amount = isMoney(number);
  return (
    <li>
      <Link to={typeof to === "string" ? to : to({ siteId, today })} data-testid={`home-number-${number}`}
        className={`${panelClass} flex h-full flex-col gap-1 p-3 hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand sm:p-5`}>
        <span className={`font-bold tabular-nums ${amount ? "text-[17px] leading-tight sm:text-[22px]" : "text-[28px] leading-none sm:text-[34px]"}`} data-testid="home-count">
          {value === undefined ? "–" : typeof value === "object" ? money(value.minor, value.currency).replace(/(\D)\u00a0|\u00a0(\D)/g, "$1 $2") : value}</span>{" "}
        <span className="text-sm text-muted sm:text-[15px]">{t(label)}</span>
      </Link>
    </li>
  );
}

function Action({ action, to, solid = false }: { action: ActionKey; to?: string; solid?: boolean }) {
  const { t } = useI18n();
  return <Link to={to ?? ACTIONS[action].to} className={`${buttonClass(solid ? "solid" : "secondary")} max-sm:w-full`} data-testid={`home-action-${action}`}>{t(ACTIONS[action].label)}</Link>;
}

function More({ keys }: { keys: ActionKey[] }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  return <MoreMenu label={t("home.more")} title={t("home.more")}
    items={keys.map((key) => ({ key, label: t(ACTIONS[key].label), onClick: () => void navigate(ACTIONS[key].to) }))} />;
}

/** What to follow up, the most urgent first. It never says "all caught up" when the list could not be read. */
function FollowUps({ home, limit, heading }: { home: ReturnType<typeof useHome>; limit?: number; heading?: ReactNode }) {
  const { t } = useI18n();
  const { items, partial, itemsError, mayFollowUp, retry, timeZone, now } = home;
  if (!mayFollowUp) return null;
  const more = limit !== undefined && (items?.length ?? 0) > limit;
  return (
    <section className="flex flex-col gap-2" data-testid="home-follow-ups" aria-label={t("home.followUps")}>
      {heading && (
        <div className="flex min-h-11 items-center justify-between gap-3">
          {heading}
          {more && (
            <Link to="/home/follow-ups" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline" data-testid="home-see-all">
              {t("home.seeAll", { n: items!.length })}
            </Link>
          )}
        </div>
      )}
      {itemsError ? <Failed text={t(itemsError)} onRetry={retry} />
        : !items || !timeZone ? <p className="text-muted" role="status">{t("common.loading")}</p>
          : items.length === 0 ? <p className={`${panelClass} p-5 text-[15px] text-muted`} data-testid={partial ? "home-partial" : "home-caught-up"}>
            {t(partial ? "home.partial" : "home.caughtUp")}</p>
            : (
              <ul className={`${panelClass} divide-y divide-line-soft overflow-hidden`}>
                {items.slice(0, limit).map((item) => <Row key={item.key} item={item} timeZone={timeZone} today={siteToday(timeZone, now)} />)}
              </ul>
            )}
    </section>
  );
}

/** The whole line opens the page that fixes it. */
function Row({ item, timeZone, today }: { item: HomeItem; timeZone: string; today: string }) {
  const { name, what, alert, action } = useWording(timeZone, today)(item);
  return (
    <li>
      <Link to={item.to} data-testid="home-item"
        className="flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-line-soft focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15px] font-semibold">{name}</span>{" "}
          <span className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted">
            {what}{" "}
            {alert && <AlertText testId="home-late">{alert}</AlertText>}
          </span>
        </span>{" "}
        {/* On a phone the line itself says what to do; the word stays for screen readers. */}
        <span className="shrink-0 text-sm font-semibold text-brand max-sm:sr-only">{action}</span>
        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
      </Link>
    </li>
  );
}

function Failed({ text, onRetry }: { text: string; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <Alert>
      <p>{text}</p>
      <Button size="sm" variant="secondary" className="mt-2" onClick={onRetry}>{t("common.retry")}</Button>
    </Alert>
  );
}
