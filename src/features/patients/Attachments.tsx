import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  DOCUMENT_ACCEPT, DOCUMENT_CATEGORIES, DOCUMENT_MAX_BYTES, REMOVE_REASONS,
  addPatientDocument, listPatientDocuments, openPatientDocument, removePatientDocument,
  type DocumentCategory, type PatientDocument, type RemoveReason,
} from "./attachments-api";

interface Props {
  organizationId: string;
  patientId: string;
  canRead: boolean;
  canUpload: boolean;
  /** A merged record takes no new files. */
  closed: boolean;
  dateTime: Intl.DateTimeFormat;
  /** Called after a change, so the page can refresh its access list. */
  onChange: () => void;
}

/** "240 KB" / "240 Ko", "1.5 MB" / "1,5 Mo". */
function sizeLabel(bytes: number, locale: string) {
  const fr = locale === "fr";
  const number = new Intl.NumberFormat(fr ? "fr-CM" : "en-GB", { maximumFractionDigits: 1 });
  return bytes < 1024 * 1024
    ? `${number.format(Math.max(1, Math.round(bytes / 1024)))} ${fr ? "Ko" : "KB"}`
    : `${number.format(bytes / 1024 / 1024)} ${fr ? "Mo" : "MB"}`;
}

/** 02.09: files attached to the record. Reception adds; nurses and doctors view (each opening is logged). */
export function Attachments({ organizationId, patientId, canRead, canUpload, closed, dateTime, onChange }: Props) {
  const { t, locale } = useI18n();
  const [documents, setDocuments] = useState<PatientDocument[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!canRead) return;
    let active = true;
    listPatientDocuments(organizationId, patientId).then(
      // Register page photos have their own block (02.12 "Register pages").
      (list) => { if (active) setDocuments(list.filter((d) => d.category !== "register_page")); },
      (caught: unknown) => { if (active) setError(errorMessageKey(caught)); });
    return () => { active = false; };
  }, [organizationId, patientId, canRead]);

  async function view(doc: PatientDocument) {
    setError(null);
    // Open the tab now, while the click still counts, then send it to the file.
    const tab = window.open("", "_blank");
    try {
      const url = await openPatientDocument(organizationId, doc.id);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else window.location.assign(url);
      onChange();
    } catch (caught) {
      tab?.close();
      setError(errorMessageKey(caught));
    }
  }

  if (!canRead && !canUpload) return null;
  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-5" data-testid="attachments">
      {/* UAT-34: title, status, action on one row; an empty list is that row alone. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="text-base font-bold">{t("attachments.title")}</h2>
        <span className="min-w-0 flex-1 text-[15px] text-muted">
          {canRead && documents?.length === 0 && !adding ? t("attachments.none") : null}
        </span>
        {canUpload && !closed && !adding && (
          <Button variant="secondary" size="sm" onClick={() => { setNotice(null); setAdding(true); }}>
            + {t("attachments.add")}
          </Button>
        )}
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <div role="status" className="rounded-lg bg-success-soft px-4 py-3 text-[15px] text-success">{t(notice)}</div>}
      {adding && (
        <AddForm organizationId={organizationId} patientId={patientId}
          onCancel={() => setAdding(false)}
          onAdded={(doc) => {
            setAdding(false);
            setNotice("attachments.added");
            if (canRead) setDocuments((list) => [doc, ...(list ?? [])]);
            onChange();
          }} />
      )}
      {!canRead ? (
        <p className="text-sm text-muted">{t("attachments.readOnlyClinical")}</p>
      ) : documents === null ? (
        !error && <p className="text-muted">{t("common.loading")}</p>
      ) : documents.length === 0 ? null : (
        <ul className="flex flex-col divide-y divide-line-soft">
          {documents.map((d) => (
            <li key={d.id} className="flex flex-col gap-2 py-3" data-testid="attachment">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{d.title}</span>
                    <Badge tone="neutral">{t(`attachments.category.${d.category as DocumentCategory}`)}</Badge>
                  </span>
                  <span className="text-sm text-muted">
                    {dateTime.format(new Date(d.uploadedAt))}{d.uploadedBy ? ` · ${d.uploadedBy}` : ""}
                    {" · "}{d.mimeType === "application/pdf" ? "PDF" : t("attachments.image")} · {sizeLabel(d.sizeBytes, locale)}
                  </span>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" onClick={() => void view(d)}>{t("attachments.view")}</Button>
                  {canUpload && removing !== d.id && (
                    <Button variant="secondary" size="sm" onClick={() => setRemoving(d.id)}>{t("attachments.remove")}</Button>
                  )}
                </div>
              </div>
              {removing === d.id && (
                <RemoveForm organizationId={organizationId} document={d}
                  onCancel={() => setRemoving(null)}
                  onRemoved={() => {
                    setRemoving(null);
                    setDocuments((list) => (list ?? []).filter((x) => x.id !== d.id));
                    setNotice("attachments.removed");
                    onChange();
                  }} />
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function AddForm({ organizationId, patientId, onAdded, onCancel }: {
  organizationId: string; patientId: string; onAdded: (doc: PatientDocument) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState<DocumentCategory | "">("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  // One document id and key per chosen file, so a retry does not add it twice.
  const [attempt, setAttempt] = useState(() => ({ documentId: crypto.randomUUID(), idempotencyKey: newIdempotencyKey() }));

  function choose(chosen: File | undefined) {
    setError(null);
    if (!chosen) return;
    if (!DOCUMENT_ACCEPT.split(",").includes(chosen.type) || chosen.size === 0 || chosen.size > DOCUMENT_MAX_BYTES) {
      setFile(null);
      setError("error.INVALID_FILE");
      return;
    }
    setFile(chosen);
    setAttempt({ documentId: crypto.randomUUID(), idempotencyKey: newIdempotencyKey() });
    if (!title.trim()) setTitle(chosen.name.replace(/\.[^.]+$/, "").slice(0, 150));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file) return setError("attachments.fileRequired");
    if (!category) return setError("error.INVALID_CATEGORY");
    if (title.trim().length < 2) return setError("error.INVALID_TITLE");
    setBusy(true);
    setError(null);
    try {
      onAdded(await addPatientDocument(organizationId, patientId, file, category, title, attempt));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4 rounded-lg border border-line p-4" noValidate>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">{t("attachments.file")}</span>
        <label className="inline-flex min-h-11 cursor-pointer items-center self-start rounded-[10px] border-2 border-line-strong bg-surface px-4 text-[15px] font-semibold hover:bg-canvas">
          {file ? file.name : t("attachments.chooseFile")}
          <input type="file" accept={DOCUMENT_ACCEPT} className="sr-only" data-testid="attachment-file"
            onChange={(e) => choose(e.target.files?.[0])} />
        </label>
        <p className="text-[13px] text-muted">{t("attachments.fileHint")}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label={t("attachments.categoryLabel")} value={category}
          onChange={(e) => setCategory(e.target.value as DocumentCategory | "")}>
          <option value="">—</option>
          {DOCUMENT_CATEGORIES.map((c) => <option key={c} value={c}>{t(`attachments.category.${c}`)}</option>)}
        </SelectField>
        <TextField label={t("attachments.titleLabel")} value={title} maxLength={150}
          hint={t("attachments.titleHint")} onChange={(e) => setTitle(e.target.value)} />
      </div>
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex justify-end gap-3">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy}>{busy ? t("attachments.uploading") : t("attachments.save")}</Button>
      </div>
    </form>
  );
}

export function RemoveForm({ organizationId, document, onRemoved, onCancel }: {
  organizationId: string; document: PatientDocument; onRemoved: () => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState<RemoveReason | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason) return setError("attachments.reasonRequired");
    setBusy(true);
    setError(null);
    try {
      await removePatientDocument(organizationId, document.id, reason, requestKey);
      onRemoved();
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-lg bg-canvas p-4" noValidate>
      <p className="text-sm">{t("attachments.removeHint")}</p>
      <SelectField label={t("attachments.removeReason")} value={reason} onChange={(e) => setReason(e.target.value as RemoveReason | "")}>
        <option value="">—</option>
        {REMOVE_REASONS.map((r) => <option key={r} value={r}>{t(`attachments.reason.${r}`)}</option>)}
      </SelectField>
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex justify-end gap-3">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" variant="danger" disabled={busy}>{busy ? t("common.loading") : t("attachments.confirmRemove")}</Button>
      </div>
    </form>
  );
}
