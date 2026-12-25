import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { SearchField } from "@/components/ui/Search";
import { canReadClinical } from "@/features/clinical/api";
import { FOLLOWUP_WINDOWS } from "@/features/clinical/chronic-format";
import { FollowupDueList } from "@/features/clinical/FollowupDue";
import { ageInYears } from "@/lib/age";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { canSeeAppointments, nextAppointments, type NextAppointment } from "@/features/appointments/api";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { getSupabase } from "@/lib/supabase";
import {
  AGE_GROUPS, SEXES, searchPatients, type AgeGroup, type PatientFilters, type PatientListItem, type Sex,
} from "./api";
import { patientAge, patientName } from "./format";
import { possibleDuplicatePatients } from "./merge-api";
import { MoreFilters } from "./MoreFilters";
import { canUseSegments, filterFromParams, filterToParams, MORE_KEYS, moreFilters, type SegmentFilter } from "./segments-api";

const groupMin = (g: AgeGroup | null) => (g ? AGE_GROUPS[g].min ?? undefined : undefined);
const groupMax = (g: AgeGroup | null) => (g ? AGE_GROUPS[g].max ?? undefined : undefined);

const pick = <T extends string>(value: string | null, allowed: readonly T[]): T | null =>
  allowed.includes(value as T) ? (value as T) : null;

/**
 * Patient directory: search by name, number, phone or document, with filters (02.03, 02.04). UAT batch 5: one list.
 * One main button; small filters on the search's line; Follow-up due (clinicians, UAT-30) and More filters (the
 * segments of the owner and clinic admin, UAT-31) are filters of the same list; possible duplicates carry a tag (UAT-26).
 */
export function PatientsPage() {
  const { t, locale } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const seeAppointments = canSeeAppointments(clinic?.permissions);
  const canRead = clinic?.permissions.has("patient.read") ?? false;
  const canCreate = clinic?.permissions.has("patient.create") ?? false;
  const canMerge = clinic?.permissions.has("patient.merge") ?? false;
  const canFollowup = canReadClinical(clinic?.permissions);
  const canSegments = !!ops && canUseSegments(clinic?.permissions);

  // Filters live in the address, so "back" and a refresh keep the search.
  const [params, setParams] = useSearchParams();
  const { search: currentSearch } = useLocation();
  const [typed, setTyped] = useState(params.get("q") ?? "");
  const segment = filterFromParams(params);
  const more = canSegments ? moreFilters(segment) : {};
  const moreCount = MORE_KEYS.filter((k) => more[k] !== undefined && k !== "from" && k !== "to").length;
  const segmentId = params.get("segment");
  const followup = canFollowup ? FOLLOWUP_WINDOWS.find((w) => String(w) === params.get("followup")) ?? null : null;
  const filters: PatientFilters = {
    query: params.get("q") ?? "",
    sex: pick(params.get("sex"), SEXES),
    facilityId: params.get("site"),
    ageGroup: segment.age_min !== undefined || segment.age_max !== undefined
      ? null : pick(params.get("age"), Object.keys(AGE_GROUPS) as AgeGroup[]),
    sort: params.get("sort") === "name" ? "name" : "recent",
    ageMin: segment.age_min ?? null,
    ageMax: segment.age_max ?? null,
    segment: Object.keys(more).length > 0 ? (more as Record<string, string | number>) : null,
  };
  const exactAge = filters.ageMin !== null || filters.ageMax !== null;
  const segmentOn = filters.segment !== null;
  const filterKey = JSON.stringify(filters);
  // The router's own "current" value can be out of date inside the typing timer, so keep the latest here.
  const latestParams = useRef(params);
  useEffect(() => { latestParams.current = params; }, [params]);
  const setParam = (name: string, value: string | null) => {
    const next = new URLSearchParams(latestParams.current);
    if (value) next.set(name, value); else next.delete(name);
    latestParams.current = next;
    setParams(next, { replace: true });
  };

  // Search a moment after typing stops, not on every key.
  useEffect(() => {
    if (typed.trim() === (params.get("q") ?? "")) return;
    const timer = setTimeout(() => setParam("q", typed.trim() || null), 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the typed text starts a search
  }, [typed]);

  const [sites, setSites] = useState<{ id: string; name: string }[]>([]);
  const [moreOpen, setMoreOpen] = useState(moreCount > 0);
  // A saved filter or a report link: the whole segment filter in the address, the list's other choices kept.
  const applySegment = (f: SegmentFilter, id: string | null) => {
    const next = new URLSearchParams(latestParams.current);
    for (const [name, value] of Object.entries(filterToParams(f))) if (value) next.set(name, value); else next.delete(name);
    if (f.age_min !== undefined || f.age_max !== undefined) next.delete("age");
    if (id) next.set("segment", id); else next.delete("segment");
    next.delete("followup");
    latestParams.current = next;
    setParams(next, { replace: true });
  };
  useEffect(() => {
    if (!organizationId || !canRead) return;
    void getSupabase().from("facilities").select("id, name").eq("organization_id", organizationId)
      .is("archived_at", null).order("created_at")
      .then(({ data }) => setSites(data ?? []));
  }, [organizationId, canRead]);

  const [result, setResult] = useState<{ key: string; patients: PatientListItem[]; total: number } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!organizationId || !canRead || followup !== null) return;
    const request = ++latest.current;
    searchPatients(organizationId, JSON.parse(filterKey) as PatientFilters)
      .then((page) => {
        if (request !== latest.current) return; // an older search answered late
        setError(null);
        setResult({ key: filterKey, ...page });
      })
      .catch((caught: unknown) => {
        if (request === latest.current) setError(errorMessageKey(caught));
      });
  }, [organizationId, canRead, filterKey, followup]);

  // UAT-26: which of the shown patients may be the same person as another record (staff who may merge).
  const [dupes, setDupes] = useState<Map<string, string>>(new Map());

  // Appointment-access: each patient's next appointment, as a second line under the name.
  const [next, setNext] = useState<Map<string, NextAppointment>>(new Map());
  const shownIds = (result?.patients ?? []).map((p) => p.id).join(",");
  useEffect(() => {
    if (!organizationId || !seeAppointments || !shownIds) return;
    let live = true;
    nextAppointments(organizationId, shownIds.split(",").slice(0, 100))
      .then((m) => { if (live) setNext(m); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, seeAppointments, shownIds]);
  useEffect(() => {
    if (!organizationId || !canMerge || !shownIds) return;
    let live = true;
    possibleDuplicatePatients(organizationId, shownIds.split(",").slice(0, 100))
      .then((m) => { if (live) setDupes(m); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, canMerge, shownIds]);
  const dupeTag = (p: PatientListItem) => {
    const other = dupes.get(p.id);
    if (!other || !ops) return null;
    return (
      <Link to={`/patients/merge?a=${p.id}&b=${other}&from=list`} data-testid="duplicate-tag"
        aria-label={t("plist.duplicateHint", { name: patientName(p) })}
        className="relative z-10 inline-flex min-h-6 items-center rounded-full bg-warning-soft px-2 text-[13px] font-semibold text-ink underline-offset-2 hover:underline">
        {t("plist.duplicate")}
      </Link>
    );
  };
  const nextLine = (patientId: string) => {
    const n = next.get(patientId);
    if (!n || !ops) return null;
    const when = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { weekday: "short", day: "numeric", month: "short",
      hour: "2-digit", minute: "2-digit", timeZone: n.timezone }).format(new Date(n.startsAt));
    return <span className="block text-[13px] text-muted" data-testid="next-appointment">{t("access.next", { when, name: n.clinicianName })}</span>;
  };

  async function showMore() {
    if (!organizationId || !result) return;
    setLoadingMore(true);
    const request = latest.current;
    try {
      const page = await searchPatients(organizationId, filters, result.patients.length);
      if (request === latest.current) {
        setResult({ ...result, patients: [...result.patients, ...page.patients], total: page.total });
      }
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setLoadingMore(false);
    }
  }

  if (clinic && !canRead && !canCreate) return <Navigate to="/today" replace />;
  const dateFormat = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium" });
  const searching = filters.query !== "" || filters.sex || filters.facilityId || filters.ageGroup;
  const stale = result !== null && result.key !== filterKey;
  const patients = result?.patients ?? null;
  const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? "";

  const matchBadge = (p: PatientListItem) =>
    p.match === "phone" || p.match === "document"
      ? <Badge tone="neutral">{t(`patients.foundBy.${p.match}`)}</Badge>
      : p.match === "register" && ops ? <Badge tone="neutral" data-testid="found-by-register">{t("imp.foundBy")}</Badge> : null;

  const followupSite = filters.facilityId ?? sites[0]?.id ?? "";
  const words = filters.query.toLocaleLowerCase("fr").normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/\s+/).filter(Boolean);
  const digits = filters.query.replace(/\D/g, "");
  const group = filters.ageGroup ? AGE_GROUPS[filters.ageGroup] : null;
  /** The follow-up list is short: the search text, Sex and Age narrow it here. */
  const keepDue = (r: { familyName: string; givenNames: string; patientNumber: string; phonePrimary: string | null; sex: string;
    dateOfBirth: string | null }) => {
    const name = `${r.familyName} ${r.givenNames} ${r.patientNumber}`.toLocaleLowerCase("fr").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const age = r.dateOfBirth ? ageInYears(r.dateOfBirth) : null;
    return (words.every((w) => name.includes(w)) || (digits.length >= 6 && (r.phonePrimary ?? "").includes(digits)))
      && (!filters.sex || r.sex === filters.sex)
      && (!group || (age !== null && (group.min === null || age >= group.min) && (group.max === null || age <= group.max)));
  };
  // Small filters: a fixed width each, whatever the length of their longest choice (French included).
  const small = "h-11 max-w-full truncate rounded-lg border border-line bg-surface px-3 text-[15px] text-ink";

  return (
    <div className="flex flex-col gap-5">
      {/* UAT-24: one main button. Bulk import is in Admin → Settings, Add from register in Register a patient,
          duplicates are a tag on the name, follow-up and segments are filters. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[26px] font-bold">{t("patients.title")}</h1>
        {canCreate && (
          <Link to="/patients/new" className={buttonClass("primary", "md")}>{t("patients.register")}</Link>
        )}
      </div>
      {!canRead && canCreate && <p className="text-muted">{t("patients.registerOnly")}</p>}
      {canRead && (
        <>
          {/* UAT-25: the search, then small filters on the same line, no box; on a phone they fold under it. */}
          <div role="search" className="flex flex-wrap items-center gap-2" data-testid="patient-filters">
            <div className="w-full sm:w-auto sm:min-w-52 sm:flex-1">
              <SearchField label={t("patients.search")} hideLabel placeholder={t("patients.searchHint")} value={typed}
                maxLength={100} onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setParam("q", typed.trim() || null); } }} />
            </div>
            <select aria-label={t("patients.filterSex")} className={`${small} w-24`} value={filters.sex ?? ""} data-testid="filter-sex"
              onChange={(e) => setParam("sex", e.target.value || null)}>
              <option value="">{t("patients.filterSex")}</option>
              {SEXES.map((x: Sex) => <option key={x} value={x}>{t(`patients.sex.${x}`)}</option>)}
            </select>
            <select aria-label={t("patients.filterAge")} className={`${small} w-28`} data-testid="filter-age"
              value={exactAge ? "exact" : filters.ageGroup ?? ""}
              onChange={(e) => {
                const next = new URLSearchParams(latestParams.current);
                next.delete("amin"); next.delete("amax"); next.delete("segment");
                if (e.target.value) next.set("age", e.target.value); else next.delete("age");
                latestParams.current = next;
                setParams(next, { replace: true });
              }}>
              <option value="">{t("patients.filterAge")}</option>
              {exactAge && <option value="exact">{`${filters.ageMin ?? 0}–${filters.ageMax ?? "…"}`}</option>}
              <option value="child">{t("patients.ageGroup.child")}</option>
              <option value="adult">{t("patients.ageGroup.adult")}</option>
              <option value="senior">{t("patients.ageGroup.senior")}</option>
            </select>
            {sites.length > 1 && (
              <select aria-label={t("patients.filterSite")} className={`${small} w-40`} value={filters.facilityId ?? ""}
                onChange={(e) => setParam("site", e.target.value || null)}>
                {followup === null && <option value="">{t("patients.filterSite")}</option>}
                {sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
            {canFollowup && ops && (
              <select aria-label={t("plist.followup")} className={`${small} w-40`} data-testid="filter-followup" value={followup ?? ""}
                onChange={(e) => setParam("followup", e.target.value || null)}>
                <option value="">{t("plist.followup")}</option>
                {FOLLOWUP_WINDOWS.map((w) => (
                  <option key={w} value={w}>{w === 0 ? t("chronicDue.overdueOnly") : t("chronicDue.within", { days: w })}</option>
                ))}
              </select>
            )}
            {followup === null && (
              <select aria-label={t("patients.sort")} className={`${small} w-40`} value={filters.sort} data-testid="filter-sort"
                onChange={(e) => setParam("sort", e.target.value === "name" ? "name" : null)}>
                <option value="recent">{t("patients.sortRecent")}</option>
                <option value="name">{t("patients.sortName")}</option>
              </select>
            )}
            {canSegments && followup === null && (
              <Button variant="secondary" aria-expanded={moreOpen || moreCount > 0} data-testid="more-filters-toggle"
                onClick={() => setMoreOpen((v) => !v)}>
                {moreCount > 0 ? t("plist.moreCount", { n: moreCount }) : t("plist.moreFilters")}
              </Button>
            )}
          </div>
          {canSegments && followup === null && organizationId && (moreOpen || moreCount > 0) && (
            <MoreFilters organizationId={organizationId} segmentId={segmentId}
              filter={{ ...more, sex: filters.sex ?? undefined, age_min: filters.ageMin ?? groupMin(filters.ageGroup),
                age_max: filters.ageMax ?? groupMax(filters.ageGroup) }}
              onChange={applySegment} />
          )}

          {followup !== null && organizationId && followupSite && (
            <FollowupDueList organizationId={organizationId} siteId={followupSite} within={followup} keep={keepDue} />
          )}
        </>
      )}
      {canRead && followup === null && (
        <>
          {error && <Alert>{t(error)}</Alert>}

          <section aria-labelledby="patients-results" aria-busy={!patients || stale} className="flex flex-col gap-3">
            <h2 id="patients-results" className="text-sm font-semibold text-muted" aria-live="polite">
              {!result ? t("common.loading") : t(result.total === 1 ? "patients.countOne" : "patients.count", { count: result.total })}
            </h2>

            {patients?.length === 0 && (
              <Card className="flex flex-col items-start gap-3 p-5">
                <p>{searching ? t("patients.noMatch") : t("patients.empty")}</p>
                {searching && canCreate && (
                  <Link to="/patients/new" className="font-semibold text-brand-hover underline">{t("patients.registerNew")}</Link>
                )}
              </Card>
            )}

            {patients && patients.length > 0 && (
              <div className={stale ? "opacity-60" : undefined}>
                {/* Phones: one card per patient. */}
                <ul className="flex flex-col gap-2 sm:hidden">
                  {patients.map((p) => (
                    <li key={p.id}>
                      <Card className="relative flex flex-col gap-1 p-4 hover:border-brand">
                        <div className="flex items-baseline justify-between gap-3">
                          <Link to={`/patients/${p.id}`} state={{ search: currentSearch }}
                            className="font-semibold after:absolute after:inset-0">{patientName(p)}</Link>
                          <span className="font-mono text-[13px] text-muted">{p.patientNumber}</span>
                        </div>
                        {dupeTag(p) && <div>{dupeTag(p)}</div>}
                        <div className="text-sm text-muted">
                          {t(`patients.sex.${p.sex}`)} · {patientAge(t, p)}{p.phone ? ` · ${formatPhone(p.phone)}` : ""}
                        </div>
                        {nextLine(p.id)}
                        {matchBadge(p)}
                      </Card>
                    </li>
                  ))}
                </ul>
                {/* Larger screens: a table. */}
                <Card className="hidden overflow-x-auto sm:block">
                  <table className="w-full border-collapse text-sm">
                    <caption className="sr-only">{t("patients.title")}</caption>
                    <thead>
                      <tr className="text-left text-[13px] text-muted">
                        <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colNumber")}</th>
                        <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colName")}</th>
                        <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colSexAge")}</th>
                        <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colPhone")}</th>
                        {segmentOn && <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("seg.colTown")}</th>}
                        <th scope="col" className="border-b border-line px-5 py-3 font-semibold">
                          {segmentOn ? t("seg.colLast") : t("patients.colRegistered")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {patients.map((p) => (
                        <tr key={p.id}>
                          <td className="border-b border-line-soft px-5 py-3 font-mono text-[13px]">{p.patientNumber}</td>
                          <td className="border-b border-line-soft px-5 py-3">
                            <Link to={`/patients/${p.id}`} state={{ search: currentSearch }}
                              className="font-semibold text-brand-hover underline-offset-2 hover:underline">{patientName(p)}</Link> {matchBadge(p)} {dupeTag(p)}
                            {nextLine(p.id)}
                          </td>
                          <td className="border-b border-line-soft px-5 py-3">{t(`patients.sex.${p.sex}`)} · {patientAge(t, p)}</td>
                          <td className="border-b border-line-soft px-5 py-3">{formatPhone(p.phone)}</td>
                          {segmentOn && <td className="border-b border-line-soft px-5 py-3">{p.city ?? "—"}</td>}
                          <td className="border-b border-line-soft px-5 py-3 text-muted">
                            {segmentOn ? (p.lastVisit ? dateFormat.format(new Date(`${p.lastVisit.slice(0, 10)}T12:00:00Z`)) : "—")
                              : dateFormat.format(new Date(p.createdAt))}
                            {sites.length > 1 && <span className="block text-[13px]">{siteName(p.facilityId)}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Card>
              </div>
            )}

            {result && patients && patients.length < result.total && !stale && (
              <Button variant="secondary" className="self-center" disabled={loadingMore} onClick={() => void showMore()}>
                {loadingMore ? t("common.loading") : t("patients.showMore", { shown: patients.length, total: result.total })}
              </Button>
            )}
          </section>
        </>
      )}
    </div>
  );
}
