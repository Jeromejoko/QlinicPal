import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { SearchField } from "@/components/ui/Search";
import { canImportBulk } from "@/features/imports/access";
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
import { PatientsTabs } from "./PatientsTabs";

const pick = <T extends string>(value: string | null, allowed: readonly T[]): T | null =>
  allowed.includes(value as T) ? (value as T) : null;

/** Patient directory: search by name, number, phone or document, with filters (02.03, 02.04). */
export function PatientsPage() {
  const { t, locale } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const seeAppointments = canSeeAppointments(clinic?.permissions);
  const canRead = clinic?.permissions.has("patient.read") ?? false;
  const canCreate = clinic?.permissions.has("patient.create") ?? false;
  const canMerge = clinic?.permissions.has("patient.merge") ?? false;

  // Filters live in the address, so "back" and a refresh keep the search.
  const [params, setParams] = useSearchParams();
  const { search: currentSearch } = useLocation();
  const [typed, setTyped] = useState(params.get("q") ?? "");
  const filters: PatientFilters = {
    query: params.get("q") ?? "",
    sex: pick(params.get("sex"), SEXES),
    facilityId: params.get("site"),
    ageGroup: pick(params.get("age"), Object.keys(AGE_GROUPS) as AgeGroup[]),
    sort: params.get("sort") === "name" ? "name" : "recent",
  };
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
    if (!organizationId || !canRead) return;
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
  }, [organizationId, canRead, filterKey]);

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

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[26px] font-bold">{t("patients.title")}</h1>
        <div className="flex flex-wrap items-center gap-3">
          {canMerge && (
            <Link to="/patients/duplicates"
              className={buttonClass("secondary", "md")}>
              {t("duplicates.link")}
            </Link>
          )}
          {ops && canImportBulk(clinic?.permissions) && (
            <Link to="/settings/import" className={buttonClass("secondary", "md")} data-testid="import-bulk">
              {t("imp.bulkLink")}
            </Link>
          )}
          {canCreate && canRead && ops && (
            <Link to="/patients/from-register" className={buttonClass("secondary", "md")} data-testid="add-from-register">
              {t("imp.link")}
            </Link>
          )}
          {canCreate && (
            <Link to="/patients/new"
              className={buttonClass("primary", "md")}>
              {t("patients.register")}
            </Link>
          )}
        </div>
      </div>
      <PatientsTabs />
      {!canRead && canCreate && <p className="text-muted">{t("patients.registerOnly")}</p>}
      {canRead && (
        <>
          <Card className="flex flex-col gap-4 p-5">
            <form role="search" onSubmit={(e) => { e.preventDefault(); setParam("q", typed.trim() || null); }}>
              <SearchField label={t("patients.search")} hint={t("patients.searchHint")} value={typed}
                maxLength={100} onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setParam("q", typed.trim() || null); } }} />
            </form>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <SelectField label={t("patients.filterSex")} value={filters.sex ?? ""} onChange={(e) => setParam("sex", e.target.value || null)}>
                <option value="">{t("patients.filterAll")}</option>
                {SEXES.map((s: Sex) => <option key={s} value={s}>{t(`patients.sex.${s}`)}</option>)}
              </SelectField>
              <SelectField label={t("patients.filterAge")} value={filters.ageGroup ?? ""} onChange={(e) => setParam("age", e.target.value || null)}>
                <option value="">{t("patients.filterAll")}</option>
                <option value="child">{t("patients.ageGroup.child")}</option>
                <option value="adult">{t("patients.ageGroup.adult")}</option>
                <option value="senior">{t("patients.ageGroup.senior")}</option>
              </SelectField>
              {sites.length > 1 && (
                <SelectField label={t("patients.filterSite")} value={filters.facilityId ?? ""} onChange={(e) => setParam("site", e.target.value || null)}>
                  <option value="">{t("patients.filterAll")}</option>
                  {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </SelectField>
              )}
              <SelectField label={t("patients.sort")} value={filters.sort} onChange={(e) => setParam("sort", e.target.value === "name" ? "name" : null)}>
                <option value="recent">{t("patients.sortRecent")}</option>
                <option value="name">{t("patients.sortName")}</option>
              </SelectField>
            </div>
          </Card>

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
                        <th scope="col" className="border-b border-line px-5 py-3 font-semibold">{t("patients.colRegistered")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {patients.map((p) => (
                        <tr key={p.id}>
                          <td className="border-b border-line-soft px-5 py-3 font-mono text-[13px]">{p.patientNumber}</td>
                          <td className="border-b border-line-soft px-5 py-3">
                            <Link to={`/patients/${p.id}`} state={{ search: currentSearch }}
                              className="font-semibold text-brand-hover underline-offset-2 hover:underline">{patientName(p)}</Link> {matchBadge(p)}
                            {nextLine(p.id)}
                          </td>
                          <td className="border-b border-line-soft px-5 py-3">{t(`patients.sex.${p.sex}`)} · {patientAge(t, p)}</td>
                          <td className="border-b border-line-soft px-5 py-3">{formatPhone(p.phone)}</td>
                          <td className="border-b border-line-soft px-5 py-3 text-muted">
                            {dateFormat.format(new Date(p.createdAt))}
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
