import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { NoMatch, SearchField, type SearchOption } from "@/components/ui/Search";
import { useLiveSearch } from "@/components/ui/use-live-search";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import { openPatientRecord, searchPatients, type PatientRecord } from "./api";
import { patientAge, patientName } from "./format";
import {
  dismissPossibleDuplicate, listPossibleDuplicates, mergePatients,
  type DuplicateSide, type MergeResult, type PossibleDuplicate,
} from "./merge-api";

function useMergeAccess() {
  const { clinic } = useClinic();
  return { clinic, organizationId: clinic?.organizationId, allowed: clinic?.permissions.has("patient.merge") ?? false };
}

function Summary({ p }: { p: DuplicateSide }) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="font-semibold">{patientName(p)}</span>
      <span className="text-sm text-muted">
        <span className="font-mono font-semibold text-ink">{p.patientNumber}</span>
        {" · "}{t(`patients.sex.${p.sex}`)} · {patientAge(t, p)}{p.phone ? ` · ${formatPhone(p.phone)}` : ""}
      </span>
    </div>
  );
}

/** 02.10: records that may belong to the same person. */
export function DuplicatesPage() {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic, organizationId, allowed } = useMergeAccess();
  const [pairs, setPairs] = useState<PossibleDuplicate[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    listPossibleDuplicates(organizationId).then(setPairs, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/patients" replace />;

  async function dismiss(pair: PossibleDuplicate) {
    if (!organizationId) return;
    const id = `${pair.a.id}:${pair.b.id}`;
    setBusy(id);
    try {
      await dismissPossibleDuplicate(organizationId, pair.a.id, pair.b.id);
      setPairs((list) => (list ?? []).filter((p) => p !== pair));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Link to="/patients" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline">← {t("profile.back")}</Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-[26px] font-bold">{t("duplicates.title")}</h1>
        <p className="text-muted">{t("duplicates.intro")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {pairs === null && !error && <p className="text-muted">{t("common.loading")}</p>}
      {pairs?.length === 0 && <p className="text-muted">{t("duplicates.none")}</p>}
      {pairs && pairs.length > 0 && (
        <ul className="flex flex-col gap-3">
          {pairs.map((pair) => {
            const id = `${pair.a.id}:${pair.b.id}`;
            return (
              <li key={id}>
                <Card className="flex flex-col gap-3 p-4" data-testid="duplicate-pair">
                  <Badge tone="neutral">{pair.reason === "register" ? (ops ? t("imp.sameRegister") : null)
                    : t(pair.reason === "name" ? "duplicates.sameName" : "duplicates.samePhone")}</Badge>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Summary p={pair.a} />
                    <Summary p={pair.b} />
                  </div>
                  <div className="flex flex-wrap justify-end gap-3">
                    <Button variant="secondary" size="sm" disabled={busy === id} onClick={() => void dismiss(pair)}>
                      {t("duplicates.notSame")}
                    </Button>
                    <Link to={`/patients/merge?a=${pair.a.id}&b=${pair.b.id}`}
                      className={buttonClass("primary", "sm")}>
                      {t("duplicates.compare")}
                    </Link>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Pick the second record when the merge was started from a patient's profile. UAT-52: results while typing. */
function PickOther({ organizationId, exclude, onPick }: { organizationId: string; exclude: string; onPick: (id: string) => void }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const search = useLiveSearch(query, (text) =>
    searchPatients(organizationId, { query: text, sex: null, facilityId: null, ageGroup: null, sort: "name" })
      .then((page) => page.patients.filter((p) => p.id !== exclude)));
  const found = search.results;

  return (
    <Card className="flex flex-col gap-4 p-5">
      <h2 className="text-base font-semibold">{t("merge.pickOther")}</h2>
      <div role="search">
        <SearchField label={t("patients.search")} hint={t("patients.searchHint")} value={query} maxLength={100}
          onChange={(e) => setQuery(e.target.value)} onEnter={search.now} listTestId="merge-results" listLabel={t("book.results")}
          options={(found ?? []).map((p): SearchOption => ({
            key: p.id, label: `${t("merge.choose")} ${patientName(p)}, ${p.patientNumber}`, onPick: () => onPick(p.id),
            content: (
              <span className="flex w-full flex-wrap items-center justify-between gap-3">
                <Summary p={p} />
                <span className="text-sm font-semibold text-brand-hover">{t("merge.choose")}</span>
              </span>
            ),
          }))} />
      </div>
      {search.error !== null && <Alert>{t(errorMessageKey(search.error))}</Alert>}
      {found?.length === 0 && <NoMatch>{t("patients.noMatch")}</NoMatch>}
    </Card>
  );
}

/** 02.10: compare two records and merge one into the other. */
export function MergePage() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { clinic, organizationId, allowed } = useMergeAccess();
  const [params, setParams] = useSearchParams();
  const aId = params.get("a") ?? "";
  const bId = params.get("b") ?? "";
  const [records, setRecords] = useState<{ a: PatientRecord; b: PatientRecord } | null>(null);
  const [keep, setKeep] = useState<"a" | "b">("a");
  const [reason, setReason] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [done, setDone] = useState<{ kept: PatientRecord; result: MergeResult } | null>(null);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const loaded = useRef("");

  async function load() {
    if (!organizationId || !aId || !bId) return;
    const [a, b] = await Promise.all([openPatientRecord(organizationId, aId), openPatientRecord(organizationId, bId)]);
    setRecords({ a, b });
    // By default keep the older record: its number is the one already on cards and papers.
    setKeep(a.createdAt <= b.createdAt ? "a" : "b");
  }

  useEffect(() => {
    const id = `${aId}:${bId}`;
    if (!organizationId || !allowed || !aId || !bId || loaded.current === id) return;
    loaded.current = id;
    load().catch((caught: unknown) => setError(errorMessageKey(caught)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load is recreated each render; the ids are what matter
  }, [organizationId, allowed, aId, bId]);

  if (clinic && !allowed) return <Navigate to="/patients" replace />;
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const date = new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: "UTC" });

  if (done) {
    const r = done.result;
    return (
      <div className="flex max-w-3xl flex-col gap-6">
        <Card className="flex flex-col gap-4 p-6" role="status">
          <h1 className="text-[22px] font-bold">{t("merge.done", { number: done.kept.patientNumber })}</h1>
          <ul className="list-disc pl-5 text-[15px]">
            <li>{t("merge.movedVisits", { count: r.visits.length })}</li>
            <li>{t("merge.movedDocuments", { count: r.documents.length + r.identifiers.length })}</li>
            {r.fieldsFilled.length > 0 && <li>{t("merge.filledFields")}</li>}
          </ul>
          <Link to={`/patients/${done.kept.id}`}
            className={`${buttonClass("primary", "md")} self-start`}>
            {t("merge.openKept")}
          </Link>
        </Card>
      </div>
    );
  }

  // UAT-26: opened from the "Possible duplicate" tag of the patient list, it goes back there.
  const back = params.get("from") === "list" ? "/patients" : aId ? `/patients/${aId}` : "/patients/duplicates";
  const kept = records ? records[keep] : null;
  const other = records ? records[keep === "a" ? "b" : "a"] : null;
  const blocked: TranslationKey | null = !records ? null
    : records.a.status === "merged" || records.b.status === "merged" ? "error.PATIENT_MERGED"
    : other?.activeVisit ? "error.PATIENT_IN_VISIT" : null;

  /** UAT-26: two different people (a family sharing a phone): the tag and the pair go away. */
  async function notSame() {
    if (!organizationId) return;
    setBusy(true);
    try {
      await dismissPossibleDuplicate(organizationId, aId, bId);
      void navigate(back);
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!organizationId || !kept || !other) return;
    if (reason.trim().length < 3) return setError("error.REASON_REQUIRED");
    if (!understood) return setError("merge.confirmRequired");
    setBusy(true);
    setError(null);
    try {
      const result = await mergePatients(organizationId, kept, other, reason, requestKey);
      setDone({ kept, result });
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") {
        // One of the records changed meanwhile: show the new versions and let the person check again.
        setNotice("merge.conflict");
        setUnderstood(false);
        setRequestKey(newIdempotencyKey());
        await load().catch(() => undefined);
      } else setError(code);
    } finally {
      setBusy(false);
    }
  }

  const row = (label: string, value: (r: PatientRecord) => ReactNode) => records && (
    <tr className="border-t border-line-soft align-top">
      <th scope="row" className="py-2 pr-3 text-left text-[13px] font-semibold text-muted">{label}</th>
      {(["a", "b"] as const).map((k) => (
        <td key={k} className={`py-2 pr-3 text-[15px] ${keep === k ? "bg-brand-soft/50" : ""}`}>{value(records[k]) ?? "—"}</td>
      ))}
    </tr>
  );

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <Link to={back} className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline">← {t("merge.back")}</Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-[26px] font-bold">{t("merge.title")}</h1>
        <p className="text-muted">{t("merge.intro")}</p>
      </div>
      {!aId && <Alert>{t("profile.notFound")}</Alert>}
      {aId && !bId && organizationId && (
        <PickOther organizationId={organizationId} exclude={aId} onPick={(id) => setParams({ a: aId, b: id })} />
      )}
      {notice && <div role="status" className="rounded-lg bg-danger-soft px-4 py-3 text-[15px] text-danger">{t(notice)}</div>}
      {bId && !records && !error && <p className="text-muted">{t("common.loading")}</p>}
      {records && (
        <>
          <Card className="overflow-x-auto p-5">
            <table className="w-full min-w-[560px] table-fixed">
              <thead>
                <tr>
                  <th className="w-40" />
                  {(["a", "b"] as const).map((k) => (
                    <th key={k} scope="col" className="pb-3 pr-3 text-left align-bottom">
                      <label className="flex cursor-pointer items-center gap-2 text-[15px] font-semibold">
                        <input type="radio" name="keep" checked={keep === k} onChange={() => setKeep(k)}
                          className="size-4 accent-brand" data-testid={`keep-${k}`} />
                        {keep === k ? t("merge.keepThis") : t("merge.mergeThis")}
                      </label>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {row(t("patients.colNumber"), (r) => (
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold">{r.patientNumber}</span>
                    {r.status === "merged" && <Badge tone="danger">{t("profile.status.merged")}</Badge>}
                  </span>
                ))}
                {row(t("patients.colName"), (r) => patientName(r))}
                {row(t("register.sex"), (r) => t(`patients.sex.${r.sex}`))}
                {row(t("register.dateOfBirth"), (r) => r.dateOfBirth
                  ? `${date.format(new Date(`${r.dateOfBirth}T00:00:00Z`))}${r.dobIsEstimated ? ` (${t("merge.estimated")})` : ""}`
                  : null)}
                {row(t("register.phonePrimary"), (r) => r.phone && formatPhone(r.phone))}
                {row(t("register.phoneSecondary"), (r) => r.phoneSecondary && formatPhone(r.phoneSecondary))}
                {row(t("register.city"), (r) => r.city)}
                {row(t("profile.documents"), (r) => r.identifiers.length
                  ? r.identifiers.map((d) => <div key={d.id}>{t(`identifier.${d.type}`)}: <span className="font-mono">{d.value}</span></div>)
                  : null)}
                {row(t("contacts.title"), (r) => r.emergencyContacts.length || null)}
                {row(t("insurance.title"), (r) => r.insurance.map((n) => n.insurerName).join(", ") || null)}
                {row(t("merge.activeVisit"), (r) => r.activeVisit ? t("visit.ticket", { n: r.activeVisit.ticketNumber }) : t("merge.noVisit"))}
                {row(t("profile.registeredOn"), (r) => `${date.format(new Date(r.createdAt))} · ${r.registeredSite?.name ?? ""}`)}
              </tbody>
            </table>
          </Card>

          {blocked ? (
            <Alert>{t(blocked)}</Alert>
          ) : kept && other && (
            <Card className="flex flex-col gap-4 p-5">
              <h2 className="text-base font-semibold">{t("merge.whatHappens")}</h2>
              <ul className="list-disc pl-5 text-[15px]">
                <li>{t("merge.effectKeep", { kept: kept.patientNumber })}</li>
                <li>{t("merge.effectMove", { other: other.patientNumber })}</li>
                <li>{t("merge.effectFill")}</li>
                <li>{t("merge.effectMark", { other: other.patientNumber, kept: kept.patientNumber })}</li>
              </ul>
              <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
                <TextField label={t("merge.reason")} hint={t("merge.reasonHint")} value={reason} maxLength={500}
                  onChange={(e) => setReason(e.target.value)} />
                <label className="flex items-start gap-2 text-[15px]">
                  <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)}
                    className="mt-1 size-4 accent-brand" />
                  {t("merge.understand")}
                </label>
                {error && <Alert>{t(error)}</Alert>}
                <div className="flex flex-wrap justify-end gap-3">
                  <Button variant="secondary" onClick={() => void navigate(back)}>{t("common.cancel")}</Button>
                  <Button variant="secondary" disabled={busy} data-testid="not-same" onClick={() => void notSame()}>
                    {t("duplicates.notSame")}
                  </Button>
                  <Button type="submit" variant="danger" disabled={busy}>
                    {busy ? t("common.loading") : t("merge.submit", { other: other.patientNumber, kept: kept.patientNumber })}
                  </Button>
                </div>
              </form>
            </Card>
          )}
        </>
      )}
      {error && !records && bId && <Alert>{t(error === "error.NOT_FOUND" ? "profile.notFound" : error)}</Alert>}
    </div>
  );
}
