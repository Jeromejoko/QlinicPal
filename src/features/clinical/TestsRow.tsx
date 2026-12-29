import { useState } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { SearchField, type SearchOption } from "@/components/ui/Search";
import { buttonClass } from "@/components/ui/styles";
import { TextField } from "@/components/ui/Field";
import type { LabTest } from "@/features/lab/api";
import { FlagBadge } from "@/features/lab/FlagBadge";
import { rankLabTests, useLabPrice } from "@/features/lab/lab-picker";
import { cancelLabItem, type LabOrder } from "@/features/lab/orders-api";
import { ResultValueText, ValuesTable } from "@/features/lab/ResultValues";
import { ReasonDialog } from "@/features/board/ReasonDialog";
import { labStageOf } from "@/features/board/stages";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { searchExams } from "./exam-starter";
import type { ExamRequest } from "./notes-api";
import { Row, textLink } from "./parts";
import { toLines, type Line } from "./test-lines";

/** "Tests": each test with where it is and its result, and "Add test". */
export function TestsRow({ value, onChange, orders, onOrder, organizationId, labTests, currency, canRequest, adding, onAdding }: {
  /** Null: no note is being written, only the visit's tests are shown. */
  value: ExamRequest[] | null; onChange: (v: ExamRequest[]) => void; orders: LabOrder[]; onOrder: (o: LabOrder) => void;
  organizationId: string; labTests: LabTest[]; currency: string; canRequest: boolean; adding: boolean; onAdding: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const [cancelling, setCancelling] = useState<Line | null>(null);
  const requests = value ?? [];
  const lines = toLines(requests, orders);
  const remove = (i: number) => onChange(requests.filter((_, j) => j !== i));
  return (
    <Row title={t("cons.tests")} testId="tests-row" empty={lines.length === 0 ? t("cons.none") : null}
      action={canRequest && value ? (
        <button type="button" className={buttonClass("soft")} aria-expanded={adding} onClick={() => onAdding(!adding)}>
          {t(adding ? "cons.closeAdd" : "cons.addTest")}</button>
      ) : null}>
      {lines.length > 0 && (
        <ul className="flex flex-col gap-1">
          {lines.map((l) => (
            <TestLine key={l.key} line={l} editable={canRequest && l.index !== null}
              onPatch={(p) => onChange(requests.map((x, j) => (j === l.index ? { ...x, ...p } : x)))}
              onRemove={() => remove(l.index!)} onCancel={() => setCancelling(l)} />
          ))}
        </ul>
      )}
      {adding && value && <TestPicker value={value} onChange={onChange} labTests={labTests} currency={currency} />}
      {cancelling?.item && (
        <ReasonDialog title={t("labOrder.cancelOne", { test: cancelling.name })} help={t("labOrder.cancelReason")} confirm={t("labOrder.confirmCancel")}
          testId="cancel-test" danger onClose={() => setCancelling(null)}
          onSubmit={async (reason) => {
            const changed = await cancelLabItem(organizationId, cancelling.item!, reason, newIdempotencyKey());
            onOrder(changed);
            // Off the note too, so signing does not say it was asked for.
            if (cancelling.index !== null) remove(cancelling.index);
            setCancelling(null);
          }} />
      )}
    </Row>
  );
}

const itemState = (l: Line): { key: TranslationKey; tone: "success" | "neutral" } => {
  if (!l.item) return { key: l.request?.test_id ? "cons.test.new" : "cons.test.elsewhere", tone: "neutral" };
  if (l.item.status === "cancelled") return { key: "labOrder.status.cancelled", tone: "neutral" };
  if (l.item.status === "validated") return { key: "followUp.results.ready", tone: "success" };
  return { key: labStageOf(l.order?.boardStage) === "requested" ? "lab.stage.requested" : "stage.atLab", tone: "neutral" };
};

function TestLine({ line, editable, onPatch, onRemove, onCancel }: {
  line: Line; editable: boolean; onPatch: (p: Partial<ExamRequest>) => void; onRemove: () => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { request, item, result, order } = line;
  const state = itemState(line);
  const cancelled = item?.status === "cancelled";
  const urgent = item ? order?.urgent && request?.urgent !== false : request?.urgent;
  const single = result?.values.length === 1 ? result.values[0]! : null;
  const mayCancel = item?.status === "requested" && !!order?.requestedByMe;
  const more = !!result || (editable && !item) || mayCancel;
  return (
    <li className="flex flex-col gap-2 text-[15px]" data-testid="test-line">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={cancelled ? "text-muted line-through" : ""}>
          {line.name}{single && <>: <span className="font-semibold"><ResultValueText value={single} /></span></>}
        </span>
        <FlagBadge flag={result?.flag ?? (cancelled ? null : item?.resultFlag) ?? null} />
        <Badge tone={state.tone}>{t(state.key)}</Badge>
        {urgent && !cancelled && <Badge tone="danger">{t("notes.urgent")}</Badge>}
        {result?.correcting && <span className="text-sm text-muted">{t("labReport.correcting")}</span>}
        {more && (
          <button type="button" className={`${textLink} text-sm`} aria-expanded={open} aria-label={`${t(result ? "cons.seeResult" : "cons.change")} · ${line.name}`}
            onClick={() => setOpen(!open)}>{t(result ? "cons.seeResult" : "cons.change")}</button>
        )}
      </div>
      {(item?.note ?? request?.note) && !open && <p className="text-sm text-muted">{item?.note ?? request?.note}</p>}
      {cancelled && item.cancelReason && <p className="text-sm text-muted">{t("labOrder.cancelledBecause", { reason: item.cancelReason })}</p>}
      {open && (
        <div className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
          {result && (
            <div role="group" aria-label={t("labResult.formFor", { test: line.name })} className="flex flex-col gap-1" data-testid="visit-lab-results">
              <ValuesTable values={result.values} />
              {result.comment && <p className="text-sm"><span className="text-muted">{t("labResult.comment")} : </span>{result.comment}</p>}
              <Link to={`/lab/orders/${order!.id}/report`} className={`${textLink} text-sm`}>{t("labReport.open")}</Link>
            </div>
          )}
          {editable && !item && request && (
            <>
              <label className="flex min-h-11 items-center gap-2 font-semibold">
                <input type="checkbox" className="size-5 accent-brand" checked={request.urgent} onChange={(e) => onPatch({ urgent: e.target.checked })} />
                {t("notes.urgent")}
              </label>
              <TextField label={t("notes.exam.noteFor", { test: line.name })} value={request.note ?? ""} maxLength={300}
                onChange={(e) => onPatch({ note: e.target.value || null })} />
              <button type="button" className={buttonClass("quiet", "sm")} onClick={onRemove}>{t("notes.remove")}</button>
            </>
          )}
          {mayCancel && <button type="button" className={buttonClass("quiet", "sm")} onClick={onCancel}>{t("labOrder.cancel")}</button>}
        </div>
      )}
    </li>
  );
}

/** 05.10: the clinic's own lab tests first (most asked for before typing), then the starter list, then as typed. */
function TestPicker({ value, onChange, labTests, currency }: {
  value: ExamRequest[]; onChange: (v: ExamRequest[]) => void; labTests: LabTest[]; currency: string;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const typed = query.trim();
  // UAT-51: a test already asked for is not offered again.
  const taken = value.map((r) => r.test_id).filter((id): id is string => !!id);
  const price = useLabPrice(currency as CurrencyCode);
  const add = (category: ExamRequest["category"], test: string, testId?: string) => {
    onChange([...value, { category, test, urgent: false, note: null, ...(testId ? { test_id: testId } : {}) }]);
    setQuery("");
  };
  if (value.length >= 20) return null;
  const ours = !typed ? rankLabTests(labTests, "", taken, 8) : typed.length < 2 ? [] : rankLabTests(labTests, query, taken, 6);
  // UAT-50: a test with no price is not offered from our lab; it can still be asked for by name.
  const options = ours.map((x): SearchOption => ({
    key: x.id, disabled: !x.orderable, title: x.orderable ? undefined : t("picker.needsPrice"), onPick: () => add("lab", x.name, x.id),
    content: (
      <span className="flex w-full flex-wrap items-center justify-between gap-2 text-sm">
        <span className="font-semibold">{x.name}</span>
        <span className="text-muted tabular-nums">{x.orderable ? price(x) : t(typed ? "picker.needsPrice" : "picker.noPrice")}</span>
      </span>
    ),
  }));
  if (typed.length >= 2) {
    options.push(...searchExams(query).map((h): SearchOption => {
      const label = locale === "fr" ? h.fr : h.en;
      return { key: `starter-${h.en}`, onPick: () => add(h.category, label),
        content: <span><span className="text-sm text-muted">{t(`notes.exam.${h.category}`)}</span> · {label}</span> };
    }), ...(["lab", "imaging"] as const).map((c): SearchOption => ({
      key: `typed-${c}`, onPick: () => add(c, typed),
      content: <span className="font-semibold text-brand-hover">{t(c === "lab" ? "notes.exam.addLab" : "notes.exam.addImaging", { label: typed })}</span>,
    })));
  }
  return (
    <SearchField label={t("notes.exam.search")} value={query} maxLength={200} autoFocus onChange={(e) => setQuery(e.target.value)}
      listLabel={t(typed ? "notes.exam.results" : "picker.popular")} listTestId={typed ? "exam-results" : "exam-popular"}
      status={!typed && ours.length > 0 ? <h4 className="text-sm font-semibold text-muted">{t("picker.popular")}</h4> : null} options={options} />
  );
}
