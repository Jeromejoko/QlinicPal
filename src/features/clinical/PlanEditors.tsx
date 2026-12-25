import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import type { LabTest } from "@/features/lab/api";
import { rankLabTests, useLabPrice } from "@/features/lab/lab-picker";
import { useI18n } from "@/lib/i18n/context";
import { searchExams } from "./exam-starter";
import { certificateLine } from "./note-format";
import { allergyMatches, searchIcd10 } from "./icd10-starter";
import {
  MEDICINE_FORMS, MEDICINE_ROUTES, type Certainty, type Certificate, type CertificateKind, type Diagnosis, type ExamRequest,
  type NoteContent, type PrescriptionItem, type Referral,
} from "./notes-api";

type T = ReturnType<typeof useI18n>["t"];
const MAX_DIAGNOSES = 10;
const MAX_MEDICINES = 20;

/** 05.07: diagnoses, the first is the main one. Search the starter ICD-10 list or type one without a code. */
export function DiagnosesEditor({ value, onChange }: { value: Diagnosis[]; onChange: (v: Diagnosis[]) => void }) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const hits = searchIcd10(query);
  const add = (d: Diagnosis) => { onChange([...value, d]); setQuery(""); };
  const move = (i: number) => onChange([value[i]!, ...value.filter((_, j) => j !== i)]);

  return (
    <section className="flex flex-col gap-3" aria-label={t("notes.dx.title")}>
      <h3 className="text-[15px] font-bold">{t("notes.dx.title")}</h3>
      {value.length === 0 && <p className="text-sm text-muted">{t("notes.dx.none")}</p>}
      {value.length > 0 && (
        <ul className="flex flex-col gap-2">
          {value.map((d, i) => (
            <li key={`${d.code}-${d.label}-${i}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-2" data-testid="dx-item">
              {i === 0 && <Badge tone="brand">{t("notes.dx.main")}</Badge>}
              <span className="font-mono text-sm">{d.code ?? t("notes.dx.noCode")}</span>
              <span className="min-w-40 flex-1 font-semibold">{d.label}</span>
              <select aria-label={t("notes.dx.certaintyOf", { label: d.label })} value={d.certainty}
                className="min-h-9 rounded-[10px] border-2 border-line-strong bg-surface px-2 text-sm"
                onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, certainty: e.target.value as Certainty } : x)))}>
                <option value="provisional">{t("notes.dx.provisional")}</option>
                <option value="confirmed">{t("notes.dx.confirmed")}</option>
              </select>
              {i > 0 && <Button variant="secondary" size="sm" onClick={() => move(i)}>{t("notes.dx.makeMain")}</Button>}
              <Button variant="secondary" size="sm" onClick={() => onChange(value.filter((_, j) => j !== i))}>{t("notes.remove")}</Button>
            </li>
          ))}
        </ul>
      )}
      {value.length < MAX_DIAGNOSES && (
        <div className="flex flex-col gap-2">
          <TextField label={t("notes.dx.search")} value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} hint={t("notes.dx.searchHint")} />
          {query.trim().length >= 2 && (
            <ul className="flex flex-col rounded-lg border border-line" aria-label={t("notes.dx.results")}>
              {hits.map((h) => (
                <li key={h.code} className="border-t border-line-soft first:border-t-0">
                  <button type="button" className="w-full px-3 py-2 text-left hover:bg-canvas"
                    onClick={() => add({ code: h.code, label: locale === "fr" ? h.fr : h.en, certainty: "provisional" })}>
                    <span className="font-mono text-sm">{h.code}</span> · {locale === "fr" ? h.fr : h.en}
                  </button>
                </li>
              ))}
              <li className="border-t border-line-soft first:border-t-0">
                <button type="button" className="w-full px-3 py-2 text-left font-semibold text-brand-hover hover:bg-canvas"
                  onClick={() => add({ code: null, label: query.trim(), certainty: "provisional" })}>
                  {t("notes.dx.addTyped", { label: query.trim() })}
                </button>
              </li>
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

const BLANK = { medicine: "", strength: "", form: "", dose: "", route: "", frequency: "", days: "", quantity: "", instructions: "" };

/** 05.09: the medicines of the prescription, with a warning when one matches an allergy. */
export function PrescriptionEditor({ value, onChange, allergies, canPrescribe }: {
  value: PrescriptionItem[]; onChange: (v: PrescriptionItem[]) => void; allergies: string[]; canPrescribe: boolean;
}) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState(BLANK);
  const [error, setError] = useState(false);
  const typedMatch = allergyMatches(f.medicine, allergies);
  const set = (k: keyof typeof BLANK) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  function add() {
    const days = f.days.trim() ? Number(f.days) : null;
    if (f.medicine.trim().length < 2 || !f.dose.trim() || !f.frequency.trim()
        || (days !== null && (!Number.isInteger(days) || days < 1 || days > 365))) {
      setError(true);
      return;
    }
    const opt = (s: string) => s.trim() || null;
    onChange([...value, { medicine: f.medicine.trim(), strength: opt(f.strength), form: (opt(f.form) as PrescriptionItem["form"]),
      dose: f.dose.trim(), route: (opt(f.route) as PrescriptionItem["route"]), frequency: f.frequency.trim(), duration_days: days,
      quantity: opt(f.quantity), instructions: opt(f.instructions) }]);
    setF(BLANK);
    setError(false);
    setAdding(false);
  }

  return (
    <section className="flex flex-col gap-3" aria-label={t("notes.rx.title")}>
      <h3 className="text-[15px] font-bold">{t("notes.rx.title")}</h3>
      {!canPrescribe && <p className="text-sm text-muted">{t("notes.rx.noPermission")}</p>}
      {value.length === 0 && canPrescribe && <p className="text-sm text-muted">{t("notes.rx.none")}</p>}
      {value.length > 0 && (
        <ul className="flex flex-col gap-2">
          {value.map((item, i) => {
            const match = allergyMatches(item.medicine, allergies);
            return (
              <li key={i} data-testid="rx-item"
                className={`flex flex-wrap items-start justify-between gap-2 rounded-lg border p-2 ${match.length ? "border-danger bg-danger-soft" : "border-line"}`}>
                <span className="flex flex-col">
                  <MedicineLine t={t} item={item} />
                  {match.length > 0 && <span className="text-sm font-semibold text-danger" data-testid="rx-allergy">
                    {t("notes.rx.allergy", { labels: match.join(", ") })}</span>}
                </span>
                <Button variant="secondary" size="sm" onClick={() => onChange(value.filter((_, j) => j !== i))}>{t("notes.remove")}</Button>
              </li>
            );
          })}
        </ul>
      )}
      {canPrescribe && value.length < MAX_MEDICINES && !adding && (
        <Button variant="secondary" size="sm" className="self-start" onClick={() => setAdding(true)}>{t("notes.rx.add")}</Button>
      )}
      {adding && (
        <div className="flex flex-col gap-3 rounded-lg bg-canvas p-3" role="group" aria-label={t("notes.rx.add")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t("notes.rx.medicine")} value={f.medicine} maxLength={200} onChange={set("medicine")} />
            <TextField label={t("notes.rx.strength")} value={f.strength} maxLength={50} onChange={set("strength")} />
            <SelectField label={t("notes.rx.form")} value={f.form} onChange={set("form")}>
              <option value="">—</option>
              {MEDICINE_FORMS.map((x) => <option key={x} value={x}>{t(`medForm.${x}`)}</option>)}
            </SelectField>
            <SelectField label={t("notes.rx.route")} value={f.route} onChange={set("route")}>
              <option value="">—</option>
              {MEDICINE_ROUTES.map((x) => <option key={x} value={x}>{t(`medRoute.${x}`)}</option>)}
            </SelectField>
            <TextField label={t("notes.rx.dose")} value={f.dose} maxLength={100} onChange={set("dose")} hint={t("notes.rx.doseHint")} />
            <TextField label={t("notes.rx.frequency")} value={f.frequency} maxLength={100} onChange={set("frequency")}
              hint={t("notes.rx.frequencyHint")} />
            <TextField label={t("notes.rx.days")} value={f.days} inputMode="numeric" onChange={set("days")} />
            <TextField label={t("notes.rx.quantity")} value={f.quantity} maxLength={50} onChange={set("quantity")} />
          </div>
          <TextField label={t("notes.rx.instructions")} value={f.instructions} maxLength={300} onChange={set("instructions")} />
          {typedMatch.length > 0 && <p className="text-sm font-semibold text-danger">{t("notes.rx.allergy", { labels: typedMatch.join(", ") })}</p>}
          {error && <p className="text-[13px] text-danger" role="alert">{t("notes.rx.incomplete")}</p>}
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => { setAdding(false); setError(false); setF(BLANK); }}>{t("common.cancel")}</Button>
            <Button size="sm" onClick={add}>{t("notes.rx.addConfirm")}</Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** "Amoxicilline 500 mg, capsule — 1 capsule, by mouth, 3 times a day, for 7 days (21)" and the instructions. */
export function MedicineLine({ t, item }: { t: T; item: PrescriptionItem }) {
  const head = [item.medicine, item.strength].filter(Boolean).join(" ") + (item.form ? `, ${t(`medForm.${item.form}`)}` : "");
  const how = [item.dose, item.route && t(`medRoute.${item.route}`), item.frequency,
    item.duration_days && t("notes.rx.forDays", { n: item.duration_days })].filter(Boolean).join(", ");
  return (
    <>
      <span><span className="font-semibold">{head}</span>{item.quantity && <> · {t("notes.rx.qty", { q: item.quantity })}</>}</span>
      <span>{how}</span>
      {item.instructions && <span className="text-sm text-muted print:text-ink">{item.instructions}</span>}
    </>
  );
}

/** The signed diagnoses, medicines, advice and review of a consultation. */
export function PlanView({ content }: { content: NoteContent }) {
  const { t } = useI18n();
  const dx = content.diagnoses ?? [];
  const rx = content.prescriptions ?? [];
  return (
    <>
      {dx.length > 0 && (
        <div data-testid="signed-dx">
          <p className="text-sm font-semibold text-muted">{t("notes.dx.title")}</p>
          <ul>
            {dx.map((d, i) => (
              <li key={i}>
                {d.code && <span className="font-mono text-sm">{d.code} · </span>}
                <span className={i === 0 ? "font-semibold" : ""}>{d.label}</span>
                <span className="text-sm text-muted"> · {t(`notes.dx.${d.certainty}`)}{i === 0 && ` · ${t("notes.dx.main")}`}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {rx.length > 0 && (
        <div data-testid="signed-rx">
          <p className="text-sm font-semibold text-muted">{t("notes.rx.title")}</p>
          <ol className="flex list-decimal flex-col gap-1 pl-5">
            {rx.map((item, i) => <li key={i}><span className="flex flex-col"><MedicineLine t={t} item={item} /></span></li>)}
          </ol>
        </div>
      )}
      {content.advice && (
        <div>
          <p className="text-sm font-semibold text-muted">{t("notes.advice")}</p>
          <p className="whitespace-pre-wrap">{content.advice}</p>
        </div>
      )}
      {content.review_in_days && <p>{t("notes.reviewIn", { n: content.review_in_days })}</p>}
      {(content.requests?.length ?? 0) > 0 && (
        <div data-testid="signed-exams">
          <p className="text-sm font-semibold text-muted">{t("notes.exam.title")}</p>
          <ul>{content.requests!.map((r, i) => <li key={i}><ExamLine t={t} item={r} /></li>)}</ul>
        </div>
      )}
      {content.referral && (
        <div data-testid="signed-referral">
          <p className="text-sm font-semibold text-muted">{t("notes.ref.title")}</p>
          <p><ReferralLine t={t} item={content.referral} /></p>
        </div>
      )}
      {(content.certificates?.length ?? 0) > 0 && (
        <div data-testid="signed-certificates">
          <p className="text-sm font-semibold text-muted">{t("notes.cert.title")}</p>
          <ul>{content.certificates!.map((c, i) => <li key={i}>{certificateLine(t, c)}</li>)}</ul>
        </div>
      )}
    </>
  );
}

export function ExamLine({ t, item }: { t: T; item: ExamRequest }) {
  return (
    <span>
      <span className="text-sm text-muted print:text-ink">{t(`notes.exam.${item.category}`)} · </span>
      <span className="font-semibold">{item.test}</span>
      {item.test_id && <span className="text-sm text-brand-hover print:text-ink"> · {t("notes.exam.ourLab")}</span>}
      {item.urgent && <span className="font-semibold text-danger print:text-ink"> · {t("notes.urgent")}</span>}
      {item.note && <span className="text-muted print:text-ink"> · {item.note}</span>}
    </span>
  );
}

function ReferralLine({ t, item }: { t: T; item: Referral }) {
  return (
    <>
      <span className="font-semibold">{item.to}</span>{item.specialty && ` · ${item.specialty}`}
      {item.urgent && <span className="font-semibold text-danger"> · {t("notes.urgent")}</span>}
      <span className="block whitespace-pre-wrap">{item.reason}</span>
    </>
  );
}

/** 05.10: exams asked for, from the starter list or typed. */
export function RequestsEditor({ value, onChange, labTests = [] }: {
  value: ExamRequest[]; onChange: (v: ExamRequest[]) => void;
  /** The clinic's own lab tests (06.01), offered first: they are sent to the lab when the note is signed. */
  labTests?: LabTest[];
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const hits = searchExams(query);
  const folded = query.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  // UAT-51: the clinic's most ordered tests before typing, matches while typing; a test already asked for is not offered.
  const taken = value.map((r) => r.test_id).filter((id): id is string => !!id);
  const popular = folded ? [] : rankLabTests(labTests, "", taken, 8);
  const ours = folded.length < 2 ? [] : rankLabTests(labTests, query, taken, 6);
  const price = useLabPrice("XAF");
  const add = (category: ExamRequest["category"], test: string, testId?: string) => {
    onChange([...value, { category, test, urgent: false, note: null, ...(testId ? { test_id: testId } : {}) }]);
    setQuery("");
  };
  const patch = (i: number, p: Partial<ExamRequest>) => onChange(value.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const typed = query.trim();
  return (
    <section className="flex flex-col gap-3" aria-label={t("notes.exam.title")}>
      <h3 className="text-[15px] font-bold">{t("notes.exam.title")}</h3>
      {value.length > 0 && (
        <ul className="flex flex-col gap-2">
          {value.map((r, i) => (
            <li key={i} className="flex flex-col gap-2 rounded-lg border border-line p-2" data-testid="exam-item">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={r.test_id ? "brand" : "neutral"}>{t(r.test_id ? "notes.exam.ourLab" : `notes.exam.${r.category}`)}</Badge>
                <span className="min-w-40 flex-1 font-semibold">{r.test}</span>
                <label className="flex items-center gap-2 text-sm font-semibold">
                  <input type="checkbox" className="size-5 accent-brand" checked={r.urgent} onChange={(e) => patch(i, { urgent: e.target.checked })} />
                  {t("notes.urgent")}
                </label>
                <Button variant="secondary" size="sm" onClick={() => onChange(value.filter((_, j) => j !== i))}>{t("notes.remove")}</Button>
              </div>
              <input aria-label={t("notes.exam.noteFor", { test: r.test })} placeholder={t("notes.exam.notePlaceholder")} maxLength={300}
                value={r.note ?? ""} onChange={(e) => patch(i, { note: e.target.value || null })}
                className="min-h-9 rounded-[10px] border-2 border-line-strong bg-surface px-3 text-sm" />
            </li>
          ))}
        </ul>
      )}
      {value.length < 20 && (
        <div className="flex flex-col gap-2">
          <TextField label={t("notes.exam.search")} value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
          {popular.length > 0 && (
            <div className="flex flex-col gap-1">
              <h4 className="text-sm font-semibold text-muted">{t("picker.popular")}</h4>
              <ul className="flex flex-wrap gap-2" data-testid="exam-popular">
                {popular.map((x) => (
                  <li key={x.id}>
                    <button type="button" disabled={!x.orderable} title={x.orderable ? undefined : t("picker.needsPrice")}
                      onClick={() => add("lab", x.name, x.id)}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full border-2 border-line-strong bg-surface px-3 text-sm hover:border-brand disabled:cursor-not-allowed disabled:opacity-60">
                      <span className="font-semibold">{x.name}</span>
                      <span className="text-muted tabular-nums">{x.orderable ? price(x) : t("picker.noPrice")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {typed.length >= 2 && (
            <ul className="flex flex-col rounded-lg border border-line" aria-label={t("notes.exam.results")}>
              {ours.map((x) => (
                <li key={x.id} className="border-t border-line-soft first:border-t-0">
                  {/* UAT-50: a test with no price is not offered from our lab; it can still be asked for by name below. */}
                  <button type="button" className="w-full px-3 py-2 text-left hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={!x.orderable} title={x.orderable ? undefined : t("picker.needsPrice")} onClick={() => add("lab", x.name, x.id)}>
                    <span className="text-sm font-semibold text-brand-hover">{t("notes.exam.ourLab")}</span> · {x.name}
                    <span className="text-sm text-muted"> · {x.orderable ? price(x) : t("picker.needsPrice")}</span>
                  </button>
                </li>
              ))}
              {hits.map((h) => {
                const label = locale === "fr" ? h.fr : h.en;
                return (
                  <li key={h.en} className="border-t border-line-soft first:border-t-0">
                    <button type="button" className="w-full px-3 py-2 text-left hover:bg-canvas" onClick={() => add(h.category, label)}>
                      <span className="text-sm text-muted">{t(`notes.exam.${h.category}`)}</span> · {label}
                    </button>
                  </li>
                );
              })}
              {(["lab", "imaging"] as const).map((c) => (
                <li key={c} className="border-t border-line-soft first:border-t-0">
                  <button type="button" className="w-full px-3 py-2 text-left font-semibold text-brand-hover hover:bg-canvas" onClick={() => add(c, typed)}>
                    {t(c === "lab" ? "notes.exam.addLab" : "notes.exam.addImaging", { label: typed })}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** 05.11: at most one referral. */
export function ReferralEditor({ value, onChange }: { value: Referral | null; onChange: (v: Referral | null) => void }) {
  const { t } = useI18n();
  const set = (p: Partial<Referral>) => onChange({ ...(value ?? { to: "", specialty: null, reason: "", urgent: false }), ...p });
  return (
    <section className="flex flex-col gap-3" aria-label={t("notes.ref.title")}>
      <h3 className="text-[15px] font-bold">{t("notes.ref.title")}</h3>
      {!value ? (
        <Button variant="secondary" size="sm" className="self-start" onClick={() => set({})}>{t("notes.ref.start")}</Button>
      ) : (
        <div className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t("notes.ref.to")} value={value.to} maxLength={200} onChange={(e) => set({ to: e.target.value })}
              hint={t("notes.ref.toHint")} />
            <TextField label={t("notes.ref.specialty")} value={value.specialty ?? ""} maxLength={100}
              onChange={(e) => set({ specialty: e.target.value || null })} />
          </div>
          <TextAreaField label={t("notes.ref.reason")} value={value.reason} rows={3} maxLength={1000} onChange={(e) => set({ reason: e.target.value })} />
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" className="size-5 accent-brand" checked={value.urgent} onChange={(e) => set({ urgent: e.target.checked })} />
            {t("notes.ref.urgent")}
          </label>
          <Button variant="secondary" size="sm" className="self-start" onClick={() => onChange(null)}>{t("notes.ref.remove")}</Button>
        </div>
      )}
    </section>
  );
}

const CERT_BLANK = { kind: "sick_leave" as CertificateKind, start_on: "", days: "", purpose: "", remarks: "" };

/** 05.12: up to 3 certificates. They never show the diagnosis. */
export function CertificatesEditor({ value, onChange, today }: { value: Certificate[]; onChange: (v: Certificate[]) => void; today: string }) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ ...CERT_BLANK, start_on: today });
  const [error, setError] = useState(false);

  function add() {
    const days = Number(f.days);
    const sick = f.kind === "sick_leave";
    if ((sick && (!f.start_on || !Number.isInteger(days) || days < 1 || days > 365)) || (f.kind === "fitness" && !f.purpose.trim())) {
      setError(true);
      return;
    }
    onChange([...value, { kind: f.kind, start_on: sick ? f.start_on : null, days: sick ? days : null,
      purpose: f.kind === "fitness" ? f.purpose.trim() : null, remarks: f.remarks.trim() || null }]);
    setF({ ...CERT_BLANK, start_on: today });
    setError(false);
    setAdding(false);
  }

  return (
    <section className="flex flex-col gap-3" aria-label={t("notes.cert.title")}>
      <h3 className="text-[15px] font-bold">{t("notes.cert.title")}</h3>
      <p className="text-sm text-muted">{t("notes.cert.noDiagnosis")}</p>
      {value.length > 0 && (
        <ul className="flex flex-col gap-2">
          {value.map((c, i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-2" data-testid="cert-item">
              <span>{certificateLine(t, c)}{c.remarks && <span className="text-muted"> · {c.remarks}</span>}</span>
              <Button variant="secondary" size="sm" onClick={() => onChange(value.filter((_, j) => j !== i))}>{t("notes.remove")}</Button>
            </li>
          ))}
        </ul>
      )}
      {value.length < 3 && !adding && (
        <Button variant="secondary" size="sm" className="self-start" onClick={() => setAdding(true)}>{t("notes.cert.add")}</Button>
      )}
      {adding && (
        <div className="flex flex-col gap-3 rounded-lg bg-canvas p-3" role="group" aria-label={t("notes.cert.add")}>
          <SelectField label={t("notes.cert.kindLabel")} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as CertificateKind })}>
            {(["sick_leave", "fitness", "attendance"] as const).map((k) => <option key={k} value={k}>{t(`notes.cert.kind.${k}`)}</option>)}
          </SelectField>
          {f.kind === "sick_leave" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label={t("notes.cert.startOn")} type="date" value={f.start_on} onChange={(e) => setF({ ...f, start_on: e.target.value })} />
              <TextField label={t("notes.cert.days")} inputMode="numeric" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} />
            </div>
          )}
          {f.kind === "fitness" && (
            <TextField label={t("notes.cert.purpose")} value={f.purpose} maxLength={200} hint={t("notes.cert.purposeHint")}
              onChange={(e) => setF({ ...f, purpose: e.target.value })} />
          )}
          <TextField label={t("notes.cert.remarks")} value={f.remarks} maxLength={300} onChange={(e) => setF({ ...f, remarks: e.target.value })} />
          {error && <p className="text-[13px] text-danger" role="alert">{t("notes.cert.incomplete")}</p>}
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => { setAdding(false); setError(false); }}>{t("common.cancel")}</Button>
            <Button size="sm" onClick={add}>{t("notes.rx.addConfirm")}</Button>
          </div>
        </div>
      )}
    </section>
  );
}
