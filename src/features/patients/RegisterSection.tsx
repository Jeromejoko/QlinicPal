import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextAreaField, TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { RemoveForm } from "./Attachments";
import { listPatientDocuments, openPatientDocument, type PatientDocument } from "./attachments-api";
import {
  getRegisterInfo, importCode, sendPhotos, setPatientRegister, updateRegisterImport, type PagePhoto, type RegisterImport, type RegisterInfo,
} from "./register-api";
import { KEY_DIAGNOSES, MAX_CONDITIONS, readConditions, readFirstVisit, type KeyDiagnosis } from "./register-import";
import { PagePreview } from "./PagePreview";
import { PagePhotoPicker } from "./RegisterImportForm";

/**
 * 02.12 on the patient record: the old register number, book and page; "Register pages" (photos of the paper
 * register, opened like any patient file: nurses and doctors, each opening logged); and "History from register
 * (imported)", apart from clinical notes (nurses and doctors; each reading logged by the server).
 */
export default function RegisterSection({ organizationId, patientId, canUpdate, canReadFiles, canUploadFiles, closed, dateTime, onChange }: {
  organizationId: string; patientId: string; canUpdate: boolean; canReadFiles: boolean; canUploadFiles: boolean; closed: boolean;
  dateTime: Intl.DateTimeFormat; onChange: () => void;
}) {
  const { t, locale } = useI18n();
  const ready = useI18nArea("ops");
  const [info, setInfo] = useState<RegisterInfo | null>(null);
  const [pages, setPages] = useState<PatientDocument[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);

  const load = useCallback(() => {
    let live = true;
    getRegisterInfo(organizationId, patientId).then((r) => { if (live) setInfo(r); },
      (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    if (canReadFiles) {
      listPatientDocuments(organizationId, patientId).then(
        (list) => { if (live) setPages(list.filter((d) => d.category === "register_page")); },
        (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    }
    return () => { live = false; };
  }, [organizationId, patientId, canReadFiles]);
  useEffect(load, [load]);

  if (!ready || !info) return error && ready ? <Alert>{t(error)}</Alert> : null;
  const linked = info.registerNumber || info.registerBook || info.registerPage || info.source === "register" || info.pageCount > 0;
  const canAddPages = canUploadFiles && !closed;
  if (!linked && !canUpdate && !canAddPages) return null;
  const pageCount = pages?.length ?? info.pageCount;
  const withHistory = info.withHistory ? info.imports.filter((i) => i.historySummary || i.firstVisitOn || (i.keyDiagnoses ?? []).length > 0
    || (i.otherConditions ?? []).length > 0) : [];

  // TD-241: the page opens inside the file (logged by the server first), not in a new tab.
  async function view(doc: PatientDocument) {
    setError(null);
    try {
      const url = await openPatientDocument(organizationId, doc.id);
      setPreview({ title: pageLabel(t, doc.registerBook, doc.registerPage), url });
      onChange();
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-5" data-testid="register-section">
      {preview && <PagePreview title={preview.title} url={preview.url} onClose={() => setPreview(null)} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex flex-wrap items-center gap-2 text-base font-bold">
          {t("imp.section")}
          {info.source === "register" && <Badge tone="neutral" data-testid="imported-badge">{t("imp.importedBadge")}</Badge>}
        </h2>
        <div className="flex gap-2">
          {canUpdate && !closed && !editing && (
            <Button variant="secondary" size="sm" onClick={() => { setNotice(null); setEditing(true); }}>{t("imp.edit")}</Button>
          )}
          {canAddPages && !adding && (
            <Button variant="secondary" size="sm" onClick={() => { setNotice(null); setAdding(true); }} data-testid="add-register-page">
              + {t("imp.addPage")}
            </Button>
          )}
        </div>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <div role="status" className="rounded-lg bg-success-soft px-4 py-3 text-[15px] text-success">{t(notice)}</div>}

      {editing ? (
        <NumberForm organizationId={organizationId} patientId={patientId} info={info} onCancel={() => setEditing(false)}
          onSaved={() => { setEditing(false); setNotice("imp.saved"); load(); onChange(); }}
          onConflict={() => { setEditing(false); setError("error.CONFLICT"); load(); }} />
      ) : (
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div><dt className="text-muted">{t("imp.number")}</dt><dd className="font-mono font-semibold" data-testid="register-number">{info.registerNumber ?? "—"}</dd></div>
          <div><dt className="text-muted">{t("imp.book")}</dt><dd>{info.registerBook ?? "—"}</dd></div>
          <div><dt className="text-muted">{t("imp.page")}</dt><dd>{info.registerPage ?? "—"}</dd></div>
          {info.importedAt && (
            <div className="sm:col-span-3 text-muted">
              {t("imp.importedOn", { date: dateTime.format(new Date(info.importedAt)), by: info.importedBy ?? "—" })}
            </div>
          )}
        </dl>
      )}

      {adding && (
        <AddPages organizationId={organizationId} patientId={patientId} book={info.registerBook} page={info.registerPage}
          onCancel={() => setAdding(false)}
          onAdded={(failed) => {
            setAdding(false);
            setNotice(failed ? "imp.photo.partly" : "imp.photo.added");
            load();
            onChange();
          }} />
      )}

      <section className="flex flex-col gap-2" aria-label={t("imp.pages")}>
        <h3 className="text-sm font-semibold">{t("imp.pages")}</h3>
        {!canReadFiles ? (
          <p className="text-sm text-muted">{pageCount > 0 ? t("imp.pagesClinicalOnly", { count: pageCount }) : t("imp.pagesNone")}</p>
        ) : pages === null ? (
          <p className="text-sm text-muted">{t("common.loading")}</p>
        ) : pages.length === 0 ? (
          <p className="text-sm text-muted">{t("imp.pagesNone")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line-soft" data-testid="register-pages">
            {pages.map((d) => (
              <li key={d.id} className="flex flex-col gap-2 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-col">
                    <span className="font-semibold">{pageLabel(t, d.registerBook, d.registerPage)}</span>
                    <span className="text-sm text-muted">{dateTime.format(new Date(d.uploadedAt))}{d.uploadedBy ? ` · ${d.uploadedBy}` : ""}</span>
                  </span>
                  <span className="flex gap-2">
                    <Button variant="secondary" size="sm" onClick={() => void view(d)}>{t("attachments.view")}</Button>
                    {canUploadFiles && removing !== d.id && (
                      <Button variant="secondary" size="sm" onClick={() => setRemoving(d.id)}>{t("attachments.remove")}</Button>
                    )}
                  </span>
                </div>
                {removing === d.id && (
                  <RemoveForm organizationId={organizationId} document={d} onCancel={() => setRemoving(null)}
                    onRemoved={() => { setRemoving(null); setPages((l) => (l ?? []).filter((x) => x.id !== d.id)); onChange(); }} />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {withHistory.length > 0 && (
        <section className="flex flex-col gap-3 rounded-lg border-2 border-dashed border-line-strong bg-canvas p-4"
          aria-label={t("imp.historyTitle")} data-testid="register-history">
          <div>
            <h3 className="text-sm font-semibold">{t("imp.historyTitle")}</h3>
            <p className="text-[13px] text-muted">{t("imp.historyNote")}</p>
          </div>
          {withHistory.map((i) => (
            <ImportHistory key={i.id} organizationId={organizationId} item={i} locale={locale} closed={closed}
              onSaved={(next) => setInfo((cur) => cur && { ...cur, imports: cur.imports.map((x) => (x.id === next.id ? next : x)) })}
              onConflict={() => { setError("error.CONFLICT"); load(); }} />
          ))}
        </section>
      )}
    </Card>
  );
}

function pageLabel(t: ReturnType<typeof useI18n>["t"], book: string | null | undefined, page: string | null | undefined) {
  if (book && page) return t("imp.pageLabel", { book, page });
  if (book) return t("imp.pageLabelBook", { book });
  if (page) return t("imp.pageLabelPage", { page });
  return t("imp.pageLabelNone");
}

function NumberForm({ organizationId, patientId, info, onSaved, onCancel, onConflict }: {
  organizationId: string; patientId: string; info: RegisterInfo; onSaved: () => void; onCancel: () => void; onConflict: () => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState({ number: info.registerNumber ?? "", book: info.registerBook ?? "", page: info.registerPage ?? "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [key] = useState(newIdempotencyKey);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await setPatientRegister(organizationId, patientId, info.rowVersion,
        { number: value.number.trim(), book: value.book.trim(), page: value.page.trim() }, key);
      onSaved();
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") { onConflict(); return; }
      const own = importCode(caught);
      setError(own ? (`imp.code.${own}` as TranslationKey) : code);
    }
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-3" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); void save(); } }}>
      {error && <Alert>{t(error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField label={t("imp.number")} value={value.number} maxLength={40} autoFocus onChange={(e) => setValue({ ...value, number: e.target.value })} />
        <TextField label={t("imp.book")} value={value.book} maxLength={60} onChange={(e) => setValue({ ...value, book: e.target.value })} />
        <TextField label={t("imp.page")} value={value.page} maxLength={20} onChange={(e) => setValue({ ...value, page: e.target.value })} />
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button disabled={busy} onClick={() => void save()} data-testid="register-save">{busy ? t("common.loading") : t("imp.saveNumber")}</Button>
      </div>
    </div>
  );
}

function AddPages({ organizationId, patientId, book, page, onAdded, onCancel }: {
  organizationId: string; patientId: string; book: string | null; page: string | null;
  onAdded: (someFailed: boolean) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [photos, setPhotos] = useState<PagePhoto[]>([]);
  const [where, setWhere] = useState({ book: book ?? "", page: page ?? "" });
  const [busy, setBusy] = useState(false);

  async function send() {
    if (photos.length === 0) return;
    setBusy(true);
    const failed = await sendPhotos(organizationId, patientId, photos, where.book.trim() || null, where.page.trim() || null);
    setBusy(false);
    if (failed.length === photos.length) { setPhotos(failed); return; }
    onAdded(failed.length > 0);
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-3" data-testid="register-page-form">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("imp.book")} value={where.book} maxLength={60} onChange={(e) => setWhere({ ...where, book: e.target.value })} />
        <TextField label={t("imp.page")} value={where.page} maxLength={20} onChange={(e) => setWhere({ ...where, page: e.target.value })} />
      </div>
      <PagePhotoPicker photos={photos} onChange={setPhotos} label={t("imp.photos")} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button disabled={busy || photos.length === 0} onClick={() => void send()} data-testid="register-page-save">
          {busy ? t("common.loading") : t("imp.photo.save")}
        </Button>
      </div>
    </div>
  );
}

function toDayMonthYear(iso: string | null | undefined, approximate: boolean) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  if (approximate && d === "01" && m === "01") return y!;
  if (approximate && d === "01") return `${m}/${y}`;
  return `${d}/${m}/${y}`;
}

function ImportHistory({ organizationId, item, locale, closed, onSaved, onConflict }: {
  organizationId: string; item: RegisterImport; locale: string; closed: boolean;
  onSaved: (next: RegisterImport) => void; onConflict: () => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ firstVisit: "", approximate: false, history: "", diagnoses: [] as KeyDiagnosis[], conditions: "" });
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const firstVisit = item.firstVisitOn
    ? new Intl.DateTimeFormat(locale, item.firstVisitApproximate ? { month: "long", year: "numeric", timeZone: "UTC" } : { dateStyle: "medium", timeZone: "UTC" })
      .format(new Date(`${item.firstVisitOn}T00:00:00Z`))
    : null;

  function start() {
    setDraft({ firstVisit: toDayMonthYear(item.firstVisitOn, !!item.firstVisitApproximate), approximate: !!item.firstVisitApproximate,
      history: item.historySummary ?? "", diagnoses: item.keyDiagnoses ?? [], conditions: (item.otherConditions ?? []).join("\n") });
    setError(null);
    setEditing(true);
  }

  async function save() {
    const first = readFirstVisit(draft.firstVisit);
    if (first === "invalid") { setError("imp.err.dateInvalid"); return; }
    const conditions = readConditions(draft.conditions);
    if (conditions.length > MAX_CONDITIONS || conditions.some((c) => c.length < 2 || c.length > 80)) {
      setError("imp.err.conditionsInvalid");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(await updateRegisterImport(organizationId, item, {
        firstVisitOn: first?.on ?? null, firstVisitApproximate: !!first && (first.approximate || draft.approximate),
        history: draft.history.trim() || null, diagnoses: draft.diagnoses, conditions,
      }, newIdempotencyKey()));
      setEditing(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") { setEditing(false); onConflict(); }
      else setError(code);
    }
    setBusy(false);
  }

  if (editing) {
    return (
      <div className="flex flex-col gap-3 rounded-lg bg-surface p-3">
        {error && <Alert>{t(error)}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={t("imp.firstVisit")} hint={t("imp.firstVisitHint")} value={draft.firstVisit} maxLength={10}
            onChange={(e) => setDraft({ ...draft, firstVisit: e.target.value })} />
          <label className="flex min-h-11 items-center gap-2 self-end text-sm">
            <input type="checkbox" className="size-5" checked={draft.approximate} onChange={(e) => setDraft({ ...draft, approximate: e.target.checked })} />
            {t("imp.firstVisitApproximate")}
          </label>
        </div>
        <TextAreaField label={t("imp.history")} rows={4} maxLength={2000} value={draft.history}
          onChange={(e) => setDraft({ ...draft, history: e.target.value })} />
        <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
          <legend className="text-sm font-semibold">{t("imp.diagnoses")}</legend>
          {KEY_DIAGNOSES.map((d) => (
            <label key={d} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-5" checked={draft.diagnoses.includes(d)}
                onChange={(e) => setDraft({ ...draft, diagnoses: e.target.checked ? [...draft.diagnoses, d] : draft.diagnoses.filter((x) => x !== d) })} />
              {t(`chronic.programme.${d}`)}
            </label>
          ))}
        </fieldset>
        <TextAreaField label={t("imp.conditions")} hint={t("imp.conditionsHint")} rows={2} maxLength={500} value={draft.conditions}
          onChange={(e) => setDraft({ ...draft, conditions: e.target.value })} data-testid="edit-conditions" />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setEditing(false)}>{t("common.cancel")}</Button>
          <Button disabled={busy} onClick={() => void save()}>{busy ? t("common.loading") : t("imp.saveHistory")}</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      {firstVisit && (
        <p><span className="text-muted">{t("imp.firstVisit")}: </span>{item.firstVisitApproximate ? t("imp.about", { date: firstVisit }) : firstVisit}</p>
      )}
      {item.historySummary && <p className="whitespace-pre-wrap" data-testid="register-history-text">{item.historySummary}</p>}
      {(item.keyDiagnoses ?? []).length > 0 && (
        <p className="flex flex-wrap items-center gap-1">
          <span className="text-muted">{t("imp.diagnoses")}:</span>
          {item.keyDiagnoses!.map((d) => <Badge key={d} tone="neutral">{t(`chronic.programme.${d}`)}</Badge>)}
        </p>
      )}
      {(item.otherConditions ?? []).length > 0 && (
        <p className="flex flex-wrap items-center gap-1" data-testid="register-conditions">
          <span className="text-muted">{t("imp.otherConditions")}:</span>
          {item.otherConditions!.map((c) => <Badge key={c} tone="neutral">{c}</Badge>)}
        </p>
      )}
      {!closed && (
        <div><Button variant="secondary" size="sm" onClick={start}>{t("imp.editHistory")}</Button></div>
      )}
    </div>
  );
}
