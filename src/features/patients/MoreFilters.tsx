import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { listServices, type Service } from "@/features/billing/services-api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  archiveSegment, listSegments, MORE_KEYS, newsLink, saveSegment, VISIT_FILTERS, type Segment, type SegmentFilter,
} from "./segments-api";

/**
 * UAT-31: the segment filters (backlog task 22) on the patient list, for the owner and clinic admin: visits, service,
 * town and last visit; a filter can be saved and opened again, and its patients sent a News message.
 * `filter` is the whole filter (sex and age come from the list's own filters).
 */
export function MoreFilters({ organizationId, filter, segmentId, onChange }: {
  organizationId: string; filter: SegmentFilter; segmentId: string | null;
  onChange: (f: SegmentFilter, segmentId: string | null) => void;
}) {
  const { t } = useI18n();
  const [services, setServices] = useState<Service[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let live = true;
    listServices(organizationId).then((s) => { if (live) setServices(s); }, () => undefined);
    listSegments(organizationId).then((s) => { if (live) setSegments(s); }, () => undefined);
    return () => { live = false; };
  }, [organizationId]);

  const up = (changes: Partial<SegmentFilter>) => { setNotice(null); onChange({ ...filter, ...changes }, null); };
  const withPeriod = (filter.visit && filter.visit !== "lapsed") || !!filter.service_id;
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 8)}01`;
  const selected = segments.find((s) => s.id === segmentId) ?? null;
  const active = MORE_KEYS.some((k) => filter[k] !== undefined);

  async function save() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const s = await saveSegment(organizationId, name.trim(), filter, newIdempotencyKey());
      setSegments((all) => [...all, s].sort((a, b) => a.name.localeCompare(b.name)));
      setName("");
      setNotice("seg.savedOk");
      onChange(filter, s.id);
    } catch (caught) { setError(errorMessageKey(caught)); } finally { setBusy(false); }
  }
  async function remove(s: Segment) {
    setBusy(true); setError(null);
    try {
      await archiveSegment(organizationId, s.id, newIdempotencyKey());
      setSegments((all) => all.filter((x) => x.id !== s.id));
      setNotice("seg.removed");
      onChange({}, null);
    } catch (caught) { setError(errorMessageKey(caught)); } finally { setBusy(false); }
  }

  return (
    <section aria-label={t("plist.moreFilters")} data-testid="more-filters" className="flex flex-col gap-3 border-y border-line py-4">
      {segments.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-64 max-w-full">
            <SelectField label={t("plist.saved")} value={selected?.id ?? ""} data-testid="saved-filters"
              onChange={(e) => { const s = segments.find((x) => x.id === e.target.value); if (s) onChange(s.filter, s.id); }}>
              <option value="">{t("plist.pickSaved")}</option>
              {segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
          {selected && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void remove(selected)}>{t("seg.remove")}</Button>}
        </div>
      )}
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
        <SelectField label={t("seg.service")} value={filter.service_id ?? ""} onChange={(e) => up({ service_id: e.target.value || undefined })}>
          <option value="">{t("seg.any")}</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </SelectField>
        {withPeriod && (
          <>
            <TextField type="date" label={t("seg.from")} value={filter.from ?? ""} onChange={(e) => up({ from: e.target.value || undefined })} />
            <TextField type="date" label={t("seg.to")} value={filter.to ?? ""} onChange={(e) => up({ to: e.target.value || undefined })} />
          </>
        )}
        {/* Applied when leaving the field or on Enter, not on every key. A saved filter resets it. */}
        <TextField key={filter.town ?? ""} label={t("seg.town")} defaultValue={filter.town ?? ""}
          onBlur={(e) => { const v = e.target.value.trim(); if ((filter.town ?? "") !== v) up({ town: v || undefined }); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const v = e.currentTarget.value.trim(); up({ town: v || undefined }); } }} />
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
      {error && <Alert>{t(error)}</Alert>}
      {notice && <p role="status" className="text-sm font-semibold text-success">{t(notice)}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-full max-w-md">
          <TextField label={t("plist.saveAs")} value={name} maxLength={60} onChange={(e) => setName(e.target.value)}
            action={<Button variant="secondary" disabled={busy || !name.trim()} onClick={() => void save()}>{t("seg.save")}</Button>} />
        </div>
        {active && <Button variant="secondary" onClick={() => onChange({ sex: filter.sex, age_min: filter.age_min, age_max: filter.age_max }, null)}>{t("seg.clear")}</Button>}
        {active && (
          <Link to={newsLink(filter, segmentId)} className="inline-flex min-h-11 items-center font-semibold text-brand-hover underline"
            data-testid="news-link">
            {t("plist.news")}
          </Link>
        )}
      </div>
    </section>
  );
}
