import { useState } from "react";
import { useNavigate } from "react-router";
import { NoMatch, SearchField, type SearchOption } from "@/components/ui/Search";
import { useLiveSearch } from "@/components/ui/use-live-search";
import { searchPatients } from "@/features/patients/api";
import { patientAge, patientName } from "@/features/patients/format";
import { useI18n } from "@/lib/i18n/context";

const SHOWN = 6;

/**
 * UAT-52: search patients from any screen. Matches drop down while typing; a click (or the arrows then Enter) opens
 * that record. Enter with nothing highlighted opens the patient list with the search filled in: nothing is opened by
 * itself, so the wrong patient is never opened by accident.
 */
export default function TopBarSearch({ organizationId }: { organizationId: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const search = useLiveSearch(text, (q) =>
    searchPatients(organizationId, { query: q, sex: null, facilityId: null, ageGroup: null, sort: "name" }).then((r) => r.patients));
  const done = (to: string) => { setText(""); setOpen(false); void navigate(to); };
  const results = open ? search.results : null;
  const options = (results ?? []).slice(0, SHOWN).map((p): SearchOption => ({
    key: p.id, testId: "quick-match", label: `${patientName(p)}, ${p.patientNumber}`, onPick: () => done(`/patients/${p.id}`),
    content: (
      <span className="flex min-w-0 flex-col text-sm">
        <span className="font-semibold">{patientName(p)}</span>
        <span className="text-muted">{t(`patients.sex.${p.sex}`)} · {patientAge(t, p)} · <span className="font-mono">{p.patientNumber}</span></span>
      </span>
    ),
  }));
  const status = !open ? null
    : results?.length === 0 ? <NoMatch testId="quick-no-match">{t("patients.noMatch")}</NoMatch>
    : search.busy && !results ? <p className="text-sm text-muted">{t("book.searching")}</p>
    : null;
  return (
    <div role="search" className="relative hidden w-full max-w-sm md:block" data-testid="quick-search"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
      <SearchField label={t("shell.patientSearch")} hideLabel floating value={text} maxLength={100}
        placeholder={t("shell.patientSearchPlaceholder")} listLabel={t("book.results")} listTestId="quick-results"
        onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
        onEnter={() => { const q = text.trim(); done(q ? `/patients?q=${encodeURIComponent(q)}` : "/patients"); }}
        options={options} status={status}
        inputClassName="min-h-10 w-full rounded-full border-2 border-line bg-canvas pr-4 pl-10 text-sm text-ink focus:border-ink focus:outline-2 focus:outline-offset-1 focus:outline-brand" />
    </div>
  );
}
