import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Link } from "react-router";
import { SearchField } from "@/components/ui/Search";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  bookUrl, confirmAppointment, listSchedules, newPatientBookUrl, searchUpcomingAppointments, type ClinicianSchedule, type FoundPatient,
  type PatientAppointment,
} from "./api";
import { AppointmentPanel } from "./AppointmentPanel";
import { usePopover } from "./use-popover";
import { looksLikePhone } from "./quick";

/**
 * Part D (new-patient-search.md): find a caller's appointments to come by phone (first), name or patient number, and
 * Confirm, Reschedule or Cancel them in place. Needs the "ops" texts, loaded by the page.
 * 03.02 calendar redesign: behind a search icon, in a popover; results come as you type (after a short pause).
 */
export function AppointmentSearch({ organizationId, canManage }: { organizationId: string; canManage: boolean }) {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const canRegister = canManage && (clinic?.permissions.has("patient.create") ?? false);
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [found, setFound] = useState<FoundPatient[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ id: string; mode: "move" | "cancel" } | null>(null);
  const [clinicians, setClinicians] = useState<{ facilityId: string; list: ClinicianSchedule[] } | null>(null);
  const { open: shown, setOpen: setShown, button: searchButton, panel: searchPanel, close: closeSearch } = usePopover();
  // Only the answer to the latest question is shown.
  const latest = useRef(0);

  async function run(text: string) {
    const ask = ++latest.current;
    setBusy(true);
    setError(null);
    try {
      // Phone first: "00237 699…", "+237 6 99…" and "699…" are searched in the stored form (+237699…).
      const answer = await searchUpcomingAppointments(organizationId, looksLikePhone(text) ? normalizePhone(text) ?? text : text);
      if (ask !== latest.current) return;
      setFound(answer);
      setAsked(text);
    } catch (caught) {
      if (ask === latest.current) setError(errorMessageKey(caught));
    } finally {
      if (ask === latest.current) setBusy(false);
    }
  }

  // As you type: 300 ms after the last key, from two characters.
  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) return;
    const timer = setTimeout(() => void run(text), 300);
    return () => clearTimeout(timer);
    // run reads only stable values and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  function type(value: string) {
    setQuery(value);
    setNotice(null);
    setOpen(null);
    if (value.trim().length < 2) { latest.current += 1; setFound(null); setAsked(null); setBusy(false); }
  }

  async function confirm(a: PatientAppointment) {
    setNotice(null);
    setError(null);
    try {
      await confirmAppointment(organizationId, a, newIdempotencyKey());
      setNotice("find.doneConfirm");
      if (asked) await run(asked);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }

  // Reschedule needs the site's doctors and nurses (their hours); read once an appointment opens.
  const openRow = found?.flatMap((p) => p.appointments).find((a) => a.id === open?.id) ?? null;
  const openFacility = open?.mode === "move" ? openRow?.facilityId ?? null : null;
  useEffect(() => {
    if (!openFacility || clinicians?.facilityId === openFacility) return;
    let live = true;
    listSchedules(organizationId, openFacility)
      .then((list) => { if (live) setClinicians({ facilityId: openFacility, list }); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, openFacility, clinicians?.facilityId]);

  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const when = (a: PatientAppointment) => {
    const at = new Date(a.startsAt);
    const day = new Intl.DateTimeFormat(fmt, { weekday: "short", day: "numeric", month: "short", timeZone: a.timezone }).format(at);
    const time = new Intl.DateTimeFormat(fmt, { hour: "2-digit", minute: "2-digit", timeZone: a.timezone }).format(at);
    return `${day} ${time}`;
  };

  return (
    <div>
      <button ref={searchButton} type="button" aria-label={t("find.label")} title={t("find.label")} aria-expanded={shown}
        aria-haspopup="dialog" onClick={() => setShown(!shown)} data-testid="search-open"
        className={`flex size-9 items-center justify-center rounded-full border border-line text-ink hover:bg-line-soft ${shown ? "bg-line-soft" : "bg-surface"}`}>
        <Search aria-hidden="true" className="size-4" />
      </button>
      {shown && (
        <section ref={searchPanel} role="dialog" aria-label={t("find.label")} data-testid="appointment-search"
          className="absolute inset-x-0 z-30 mt-2 ml-auto flex max-h-[75vh] max-w-xl flex-col gap-3 overflow-y-auto rounded-card border border-line bg-surface p-3 shadow-lg">
          <div role="search" className="flex items-center gap-2">
            <SearchField className="min-w-0 flex-1" label={t("find.label")} hideLabel placeholder={t("find.hint")} value={query} maxLength={100}
              onChange={(e) => type(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (query.trim().length >= 2) void run(query.trim()); } }} />
            {busy && <span aria-live="polite" className="shrink-0 text-[13px] text-muted">{t("common.loading")}</span>}
            <button type="button" onClick={closeSearch} aria-label={t("cal.searchClose")}
              className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-line-soft hover:text-ink">
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
          {error && <Alert>{t(error)}</Alert>}
          {notice && <p role="status" className="font-semibold text-success">{t(notice)}</p>}

          {found && asked && found.length === 0 && (
            <div className="flex flex-col gap-3 rounded-lg border border-line p-4" data-testid="find-empty">
              <p className="font-semibold">{t("find.none")}</p>
              {canManage && (
                <div className="flex flex-wrap gap-2">
                  <Link to={bookUrl()} className={buttonClass()}>{t("find.bookNow")}</Link>
                  {canRegister && <Link to={newPatientBookUrl(asked)} className={buttonClass("secondary")}>{t("quick.newPatient")}</Link>}
                </div>
              )}
            </div>
          )}

          {found && found.length > 0 && (
            <ul className="flex flex-col rounded-lg border border-line" aria-label={t("find.results")}>
              {found.map((p) => {
                const name = patientName(p);
                return (
                  <li key={p.id} className="flex flex-col gap-2 border-t border-line-soft p-3 first:border-t-0" data-testid="find-patient">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <Link to={`/patients/${p.id}`} className="font-bold hover:underline">{name}</Link>
                      <span className="font-mono text-sm text-muted">{p.patientNumber}</span>
                      {p.phone && <span className="text-sm text-muted tabular-nums">{formatPhone(p.phone)}</span>}
                    </div>
                    {p.appointments.length === 0 && (
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="text-muted">{t("find.noneFor", { name })}</span>
                        {canManage && (
                          <Link to={bookUrl({ id: p.id, name, patientNumber: p.patientNumber })}
                            className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">{t("find.bookNow")}</Link>
                        )}
                      </div>
                    )}
                    {p.appointments.length > 0 && (
                      <ul className="flex flex-col">
                        {p.appointments.map((a) => (
                          <li key={a.id} className="flex flex-col gap-2 border-t border-line-soft py-2 first:border-t-0" data-testid="find-appointment">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="flex flex-wrap items-center gap-2">
                                <span><span className="font-semibold tabular-nums">{when(a)}</span>
                                  <span className="text-muted"> · {a.clinicianName} · </span></span>
                                {a.confirmedAt
                                  ? <Badge tone="success" data-testid="find-status">{t("find.confirmed")}</Badge>
                                  : <Badge tone="neutral" data-testid="find-status">{t("find.booked")}</Badge>}
                              </span>
                              {canManage && open?.id !== a.id && (
                                <span className="flex flex-wrap gap-2">
                                  {!a.confirmedAt && (
                                    <Button size="sm" onClick={() => void confirm(a)} aria-label={`${t("find.confirm")} · ${when(a)}`}>
                                      {t("find.confirm")}
                                    </Button>
                                  )}
                                  <Button size="sm" variant="secondary" onClick={() => { setNotice(null); setOpen({ id: a.id, mode: "move" }); }}
                                    aria-label={`${t("find.reschedule")} · ${when(a)}`}>{t("find.reschedule")}</Button>
                                  <Button size="sm" variant="secondary" onClick={() => { setNotice(null); setOpen({ id: a.id, mode: "cancel" }); }}
                                    aria-label={`${t("find.cancel")} · ${when(a)}`}>{t("find.cancel")}</Button>
                                </span>
                              )}
                            </div>
                            {open?.id === a.id && (open.mode !== "move" || clinicians?.facilityId === a.facilityId) && (
                              <AppointmentPanel key={`${a.id}:${open.mode}`} organizationId={organizationId} timezone={a.timezone}
                                appointment={{ ...a, patient: { patientNumber: p.patientNumber, familyName: p.familyName,
                                  givenNames: p.givenNames, phone: p.phone } }}
                                clinicians={clinicians?.facilityId === a.facilityId ? clinicians.list : []}
                                canManage={canManage} canArrive={false} canOpenRecord={false} initialMode={open.mode}
                                onClose={() => setOpen(null)}
                                onChanged={(n) => { setOpen(null); setNotice(n); if (asked) void run(asked); }} />
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
