import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { buttonClass, panelClass } from "@/components/ui/styles";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { certificateLine } from "./note-format";
import { PART_LABEL } from "./NoteEditor";
import { NOTE_PARTS, startAmendment, type ClinicalNote, type NoteContent } from "./notes-api";
import { PlanView } from "./PlanEditors";
import { noteErrorKey } from "./use-note-draft";

/** A signed note, its documents to print, its earlier versions, and Amend for its author. Never rewritten. */
export function SignedNote({ organizationId, note, visitId, timezone, onChange }: {
  organizationId: string; note: ClinicalNote; visitId: string; timezone: string; onChange: (n: ClinicalNote) => void;
}) {
  const { t, locale } = useI18n();
  const [amending, setAmending] = useState(false);
  const [reason, setReason] = useState("");
  const [showOld, setShowOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const when = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: timezone })
    .format(new Date(iso));
  const [latest, ...earlier] = note.versions;
  if (!latest) return null;

  async function amend(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onChange(await startAmendment(organizationId, note, reason, newIdempotencyKey()));
    } catch (caught) {
      setError(noteErrorKey(caught));
      setBusy(false);
    }
  }

  return (
    <section className={`flex flex-col gap-3 p-5 ${panelClass}`} data-testid="signed-note">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{t(`notes.kind.${note.kind}`)} · {note.authorName}</h2>
        <span className="flex gap-2">
          {note.lateEntry && <Badge tone="neutral">{t("notes.lateEntry")}</Badge>}
          {note.status === "amending" && !note.isMine && <Badge tone="neutral">{t("notes.beingAmended")}</Badge>}
          <Badge tone="success">{t("notes.signedVersion", { n: latest.version })}</Badge>
        </span>
      </div>
      <p className="text-sm text-muted">
        {t("notes.signedBy", { name: latest.signedByName, date: when(latest.signedAt) })}
        {latest.amendmentReason && <> · {t("notes.amendedBecause", { reason: latest.amendmentReason })}</>}
      </p>
      <NoteText content={latest.content} />
      {note.kind === "consultation" && (
        <nav className="flex flex-wrap gap-2" aria-label={t("notes.print")}>
          {printLinks(t, latest.content).map(([label, path]) => (
            <Link key={path} to={`/visits/${visitId}/notes/${note.id}/${path}`}
              className={buttonClass("quiet", "sm")}>
              {label}
            </Link>
          ))}
        </nav>
      )}
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      {note.isMine && note.status === "signed" && !amending && (
        <Button variant="quiet" size="sm" className="self-start" onClick={() => setAmending(true)}>{t("notes.amend")}</Button>
      )}
      {amending && (
        <form onSubmit={(e) => void amend(e)} aria-label={t("notes.amend")} className="flex flex-wrap items-end gap-2 rounded-lg bg-canvas p-3">
          <div className="min-w-60 flex-1">
            <TextField label={t("notes.amendReason")} value={reason} maxLength={200} required onChange={(e) => setReason(e.target.value)} />
          </div>
          <Button variant="quiet" size="sm" onClick={() => setAmending(false)}>{t("common.cancel")}</Button>
          <Button type="submit" variant="soft" size="sm" disabled={busy}>{t("notes.startAmend")}</Button>
        </form>
      )}
      {earlier.length > 0 && (
        <div className="flex flex-col gap-3 border-t border-line-soft pt-3">
          <button type="button" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline" aria-expanded={showOld}
            onClick={() => setShowOld(!showOld)}>
            {t(showOld ? "notes.hideEarlier" : "notes.showEarlier", { count: earlier.length })}
          </button>
          {showOld && earlier.map((v) => (
            <div key={v.version} className="flex flex-col gap-2 rounded-lg bg-canvas p-3" data-testid="earlier-version">
              <p className="text-sm text-muted">
                {t("notes.versionBy", { n: v.version, name: v.signedByName, date: when(v.signedAt) })}
                {v.amendmentReason && <> · {t("notes.amendedBecause", { reason: v.amendmentReason })}</>}
              </p>
              <NoteText content={v.content} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function NoteText({ content }: { content: NoteContent }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2">
      <dl className="flex flex-col gap-2">
        {NOTE_PARTS.filter((p) => content[p]).map((p) => (
          <div key={p}>
            <dt className="text-sm font-semibold text-muted">{t(PART_LABEL[p])}</dt>
            <dd className="whitespace-pre-wrap">{content[p]}</dd>
          </div>
        ))}
      </dl>
      <PlanView content={content} />
    </div>
  );
}

/** The documents a signed consultation can print (05.09-05.13). */
function printLinks(t: ReturnType<typeof useI18n>["t"], c: NoteContent): [string, string][] {
  const links: [string, string][] = [[t("notes.printSummary"), "print/summary"]];
  if ((c.prescriptions?.length ?? 0) > 0) links.push([t("notes.printRx"), "prescription"]);
  if (c.requests?.some((r) => r.category === "lab")) links.push([t("notes.printLab"), "print/lab"]);
  if (c.requests?.some((r) => r.category === "imaging")) links.push([t("notes.printImaging"), "print/imaging"]);
  if (c.referral) links.push([t("notes.printReferral"), "print/referral"]);
  (c.certificates ?? []).forEach((cert, i) => links.push([t("notes.printCertificate", { what: certificateLine(t, cert) }), `print/certificate?n=${i}`]));
  return links;
}
