import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { listServices, type Service } from "@/features/billing/services-api";
import { useDay } from "@/features/stock/helpers";
import { ageInYears } from "@/lib/age";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { patientName } from "./format";
import { SendMessageForm } from "./SendMessageForm";
import {
  archiveSegment, canUseSegments, filterFromParams, filterToParams, findSegmentPatients, listNewsSends, listSegments,
  saveSegment, VISIT_FILTERS, type NewsSend, type Segment, type SegmentFilter, type SegmentPatient,
} from "./segments-api";

const SEXES = ["female", "male", "other", "unknown"] as const;
const PAGE = 50;

/**
 * Backlog task 22: send a News message to the patients of a filter. UAT-31: the filters live on the patient list, which
 * opens this page with them; it keeps its own form to check who gets the message.
 */
export function SegmentsPage() {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canUseSegments(clinic?.permissions);
  const [params, setParams] = useSearchParams();
  const filter = filterFromParams(params);
  const filterKey = JSON.stringify(filter);
  const segmentId = params.get("segment");

  const [services, setServices] = useState<Service[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [found, setFound] = useState<{ key: string; total: number; withNews: number; patients: SegmentPatient[] } | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [sends, setSends] = useState<NewsSend[]>([]);

  const set = (changes: Record<string, string>, keepSegment = false) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v); else next.delete(k);
    if (!keepSegment) next.delete("segment");
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (!organizationId || !allowed) return;
    listServices(organizationId).then(setServices, () => setServices([]));
    listSegments(organizationId).then(setSegments, () => setSegments([]));
    listNewsSends(organizationId).then(setSends, () => setSends([]));
  }, [organizationId, allowed]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    let live = true;
    findSegmentPatients(organizationId, JSON.parse(filterKey) as SegmentFilter, 0, PAGE)
      .then((r) => { if (live) { setFound({ key: filterKey, ...r }); setError(null); } },
        (caught: unknown) => { if (live) { setFound(null); setError(errorMessageKey(caught)); } });
    return () => { live = false; };
  }, [organizationId, allowed, filterKey]);

  if (clinic && !allowed) return <Navigate to="/patients" replace />;
  if (!ready || !organizationId) return null;
  const current = found?.key === filterKey ? found : null;

  async function more() {
    if (!organizationId || !current) return;
    try {
      const r = await findSegmentPatients(organizationId, filter, current.patients.length, PAGE);
      setFound({ ...current, patients: [...current.patients, ...r.patients] });
    } catch (caught) { setError(errorMessageKey(caught)); }
  }

  const selected = segments.find((s) => s.id === segmentId) ?? null;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("plist.newsTitle")} back={(
        <Link to={`/patients?${params.toString()}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:text-brand-hover">
          ← {t("patients.title")}
        </Link>
      )}><p className="w-full text-muted">{t("seg.intro")}</p></PageHeader>
      {notice && <Alert tone="info">{t(notice)}</Alert>}
      <SavedSegments segments={segments} selectedId={selected?.id ?? null}
        onPick={(s) => setParams(new URLSearchParams({ ...Object.fromEntries(Object.entries(filterToParams(s.filter)).filter(([, v]) => v)),
          segment: s.id }), { replace: true })}
        onRemove={async (s) => {
          try {
            await archiveSegment(organizationId, s.id, newIdempotencyKey());
            setSegments((all) => all.filter((x) => x.id !== s.id));
            set({}, false);
            setNotice("seg.removed");
          } catch (caught) { setError(errorMessageKey(caught)); }
        }} />
      <Filters filter={filter} services={services} onChange={(f) => set(filterToParams(f))} />
      {error && <Alert>{t(error)}</Alert>}
      {current && (
        <>
          <p className="text-[15px] font-semibold" data-testid="segment-count">{t("seg.count", { n: current.total, news: current.withNews })}</p>
          <Results patients={current.patients} />
          {current.patients.length < current.total && (
            <div><Button size="sm" variant="secondary" onClick={() => void more()}>{t("seg.more")}</Button></div>
          )}
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <SaveSegment organizationId={organizationId} filter={filter}
              onSaved={(s) => { setSegments((all) => [...all, s].sort((a, b) => a.name.localeCompare(b.name)));
                set({ segment: s.id }, true); setNotice("seg.savedOk"); }} />
            <SendMessageForm organizationId={organizationId} filter={filter} filterKey={filterKey} segmentId={selected?.id ?? null}
              onSent={() => listNewsSends(organizationId).then(setSends, () => undefined)} />
          </div>
        </>
      )}
      <History sends={sends} />
    </div>
  );
}

function SavedSegments({ segments, selectedId, onPick, onRemove }: {
  segments: Segment[]; selectedId: string | null; onPick: (s: Segment) => void; onRemove: (s: Segment) => void;
}) {
  const { t } = useI18n();
  const selected = segments.find((s) => s.id === selectedId);
  return (
    <section className="flex flex-col gap-2" aria-label={t("seg.saved")}>
      <h2 className="text-lg font-bold">{t("seg.saved")}</h2>
      {segments.length === 0 ? <p className="text-sm text-muted">{t("seg.noSaved")}</p> : (
        <div className="flex flex-wrap items-center gap-2">
          {segments.map((s) => (
            <Button key={s.id} size="sm" variant={s.id === selectedId ? "primary" : "secondary"} aria-pressed={s.id === selectedId}
              onClick={() => onPick(s)}>{s.name}</Button>
          ))}
          {selected && <Button size="sm" variant="secondary" onClick={() => onRemove(selected)}>{t("seg.remove")}</Button>}
        </div>
      )}
    </section>
  );
}

function Filters({ filter, services, onChange }: { filter: SegmentFilter; services: Service[]; onChange: (f: SegmentFilter) => void }) {
  const { t } = useI18n();
  const up = (changes: Partial<SegmentFilter>) => onChange({ ...filter, ...changes });
  const withPeriod = (filter.visit && filter.visit !== "lapsed") || !!filter.service_id;
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 8)}01`;
  const num = (v: string) => (v === "" ? undefined : Math.max(0, Math.min(130, Math.trunc(Number(v)))));
  return (
    <Card className="flex flex-col gap-3 p-5">
      <h2 className="text-lg font-bold">{t("seg.filters")}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField label={t("seg.visit")} value={filter.visit ?? ""}
          onChange={(e) => {
            const visit = (e.target.value || undefined) as SegmentFilter["visit"];
            const needs = visit && visit !== "lapsed";
            up({ visit, from: needs ? filter.from ?? monthStart : filter.service_id ? filter.from : undefined,
              to: needs ? filter.to ?? today : filter.service_id ? filter.to : undefined });
          }}>
          <option value="">{t("seg.any")}</option>
          {VISIT_FILTERS.map((v) => <option key={v} value={v}>{t(`seg.visit.${v}`)}</option>)}
        </SelectField>
        {withPeriod && (
          <>
            <TextField type="date" label={t("seg.from")} value={filter.from ?? ""} onChange={(e) => up({ from: e.target.value || undefined })} />
            <TextField type="date" label={t("seg.to")} value={filter.to ?? ""} onChange={(e) => up({ to: e.target.value || undefined })} />
          </>
        )}
        <SelectField label={t("seg.service")} value={filter.service_id ?? ""} onChange={(e) => up({ service_id: e.target.value || undefined })}>
          <option value="">{t("seg.any")}</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </SelectField>
        <TextField type="number" min={0} max={130} inputMode="numeric" label={t("seg.ageMin")} value={filter.age_min ?? ""}
          onChange={(e) => up({ age_min: num(e.target.value) })} />
        <TextField type="number" min={0} max={130} inputMode="numeric" label={t("seg.ageMax")} value={filter.age_max ?? ""}
          onChange={(e) => up({ age_max: num(e.target.value) })} />
        <SelectField label={t("seg.sex")} value={filter.sex ?? ""} onChange={(e) => up({ sex: (e.target.value || undefined) as SegmentFilter["sex"] })}>
          <option value="">{t("seg.any")}</option>
          {SEXES.map((s) => <option key={s} value={s}>{t(`patients.sex.${s}`)}</option>)}
        </SelectField>
        {/* Applied when leaving the field or on Enter, not on every key. A new value from outside (a saved segment) resets it. */}
        <TextField key={filter.town ?? ""} label={t("seg.town")} defaultValue={filter.town ?? ""}
          onBlur={(e) => { const v = e.target.value.trim(); if ((filter.town ?? "") !== v) up({ town: v || undefined }); }}
          onKeyDown={(e) => { if (e.key === "Enter") { const v = e.currentTarget.value.trim(); up({ town: v || undefined }); } }} />
        <TextField type="date" label={t("seg.lastFrom")} value={filter.last_visit_from ?? ""}
          onChange={(e) => up({ last_visit_from: e.target.value || undefined })} />
        <TextField type="date" label={t("seg.lastTo")} value={filter.last_visit_to ?? ""}
          onChange={(e) => up({ last_visit_to: e.target.value || undefined })} />
        <SelectField label={t("seg.messages")} value={filter.messages ?? ""} data-testid="filter-messages"
          onChange={(e) => up({ messages: (e.target.value || undefined) as SegmentFilter["messages"] })}>
          <option value="">{t("seg.any")}</option>
          <option value="ask_again">{t("seg.messages.askAgain")}</option>
        </SelectField>
      </div>
      <div><Button size="sm" variant="secondary" onClick={() => onChange({})}>{t("seg.clear")}</Button></div>
    </Card>
  );
}

function Results({ patients }: { patients: SegmentPatient[] }) {
  const { t } = useI18n();
  const day = useDay();
  if (patients.length === 0) return <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("seg.none")}</p>;
  const td = "px-4 py-2";
  return (
    <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
      <table className="w-full text-left text-[15px]" data-testid="segment-patients">
        <thead>
          <tr className="border-b border-line text-sm text-muted">
            {[t("seg.colPatient"), t("seg.colAge"), t("seg.sex"), t("seg.colTown"), t("seg.colLast"), t("seg.colNews")]
              .map((h) => <th key={h} className={`${td} font-semibold whitespace-nowrap`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {patients.map((p) => (
            <tr key={p.id} className="border-b border-line-soft">
              <th scope="row" className={`${td} font-semibold`}>
                <Link to={`/patients/${p.id}`} className="text-brand-hover underline-offset-2 hover:underline">{patientName(p)}</Link>
                <span className="block text-sm font-normal text-muted">{p.patientNumber}</span>
              </th>
              <td className={td}>{p.dateOfBirth ? ageInYears(p.dateOfBirth) : "—"}</td>
              <td className={td}>{t(`patients.sex.${p.sex}` as TranslationKey)}</td>
              <td className={td}>{p.city ?? "—"}</td>
              <td className={`${td} whitespace-nowrap`}>{p.lastVisit ? day(p.lastVisit) : "—"}</td>
              <td className={td}>
                <Badge tone={p.news === "yes" ? "success" : "neutral"}>{t(`seg.news.${p.news ?? "unknown"}`)}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SaveSegment({ organizationId, filter, onSaved }: { organizationId: string; filter: SegmentFilter; onSaved: (s: Segment) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  async function save() {
    setBusy(true); setError(null);
    try { const s = await saveSegment(organizationId, name.trim(), filter, newIdempotencyKey()); setName(""); onSaved(s); }
    catch (caught) { setError(errorMessageKey(caught)); }
    finally { setBusy(false); }
  }
  return (
    <Card className="flex flex-col gap-3 p-5">
      <h2 className="text-lg font-bold">{t("seg.saveAs")}</h2>
      <TextField label={t("seg.name")} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      {error && <Alert>{t(error)}</Alert>}
      <div><Button disabled={busy || !name.trim()} onClick={() => void save()}>{t("seg.save")}</Button></div>
    </Card>
  );
}

function History({ sends }: { sends: NewsSend[] }) {
  const { t, locale } = useI18n();
  const when = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short" })
    .format(new Date(iso));
  return (
    <section className="flex flex-col gap-2" aria-label={t("seg.history")}>
      <h2 className="text-lg font-bold">{t("seg.history")}</h2>
      {sends.length === 0 ? <p className="text-sm text-muted">{t("seg.history.none")}</p> : (
        <ul className="flex flex-col gap-2" data-testid="news-history">
          {sends.map((s) => (
            <li key={s.id} className="rounded-card border-2 border-ink bg-surface p-4">
              <p className="text-sm text-muted">{t("seg.history.line", { when: when(s.createdAt), n: s.recipients, by: s.by ?? "—" })}
                {s.segmentName && ` · ${s.segmentName}`}</p>
              <p className="my-1 whitespace-pre-line">{s.body}</p>
              <p className="text-sm text-muted">{t("seg.history.status", { delivered: s.delivered, pending: s.pending, failed: s.failed,
                skipped: s.skipped })}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
