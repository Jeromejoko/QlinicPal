import type { TranslationKey } from "@/lib/i18n";
import { titleCaseName } from "@/features/patients/format";
import { normalizePhone } from "@/lib/phone";
import { call } from "./api";
import { listCounterSales, listDispensations, listPharmacyQueue, type Rx, type Sale } from "./pharmacy-api";

/** The Pharmacy board (docs/feature-specs/screen-standard-phase-4.md, ADR 0014): To pay → To give → Done. */
export const PHARMACY_STAGES = ["pay", "give", "done"] as const;
export type PharmacyStage = (typeof PHARMACY_STAGES)[number];

export interface PharmacyTicket {
  kind: "rx" | "sale"; id: string; visitId: string | null; invoiceId: string | null;
  /** The patient's number for the day (C-009); a sale's bill number. */
  code: string | null; ticketNumber: number | null; name: string | null;
  stage: PharmacyStage;
  /** At "To pay": false while the pharmacist still has to choose the medicines from the stock (nothing to pay yet). */
  prepared: boolean;
  urgent: boolean; paid: boolean; medicines: number;
  /** Asked for at; when finished, done at. */
  at: string;
}
export interface PharmacyBoard { timezone: string; tickets: PharmacyTicket[]; earlier: number }

type TicketJson = { kind: "rx" | "sale"; id: string; visit_id: string | null; invoice_id: string | null; code: string | null;
  ticket_number: number | null; family_name: string | null; given_names: string | null; buyer_name: string | null; stage: PharmacyStage;
  prepared: boolean; urgent: boolean; paid: boolean; medicines: number | string; at: string };

const toTicket = (j: TicketJson): PharmacyTicket => ({ kind: j.kind, id: j.id, visitId: j.visit_id, invoiceId: j.invoice_id, code: j.code,
  ticketNumber: j.ticket_number, stage: j.stage, prepared: j.prepared, urgent: j.urgent, paid: j.paid, medicines: Number(j.medicines), at: j.at,
  name: j.kind === "sale" ? j.buyer_name : titleCaseName({ familyName: j.family_name ?? "", givenNames: j.given_names ?? "" }) });

/** "Sale 012": the last digits of the bill number (choice B). */
export const saleDigits = (invoiceNumber: string) => (/(\d+)$/.exec(invoiceNumber)?.[1] ?? "").replace(/^0+/, "").padStart(3, "0");
export const ticketCode = (t: (key: TranslationKey, params?: Record<string, string | number>) => string,
  x: Pick<PharmacyTicket, "kind" | "code" | "ticketNumber">) =>
  (x.kind === "sale" ? t("pharmacy.saleCode", { n: saleDigits(x.code ?? "") }) : x.code ?? t("queue.ticket", { n: x.ticketNumber ?? "" }));

/** The step of a prescription; the same rule as private.rx_board_stage. */
export function rxStage(rx: Pick<Rx, "lines" | "bills" | "payFirst">): { stage: PharmacyStage; prepared: boolean } {
  const open = rx.lines.filter((l) => l.state === "open" || l.state === "partial");
  if (open.length === 0) return { stage: "done", prepared: true };
  if (!rx.payFirst) return { stage: "give", prepared: true };
  const bill = (index: number) => rx.bills.find((b) => b.index === index);
  if (open.some((l) => bill(l.index)?.settled === false)) return { stage: "pay", prepared: true };
  if (open.some((l) => l.state === "partial" || bill(l.index)?.settled)) return { stage: "give", prepared: true };
  return { stage: "pay", prepared: false };
}

const dayIn = (timeZone: string, iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(iso));

const rxTicket = (rx: Rx): PharmacyTicket => ({ kind: "rx", id: rx.noteId, visitId: rx.visitId, invoiceId: null, code: rx.serviceLabel,
  ticketNumber: rx.ticketNumber, name: titleCaseName(rx.patient), ...rxStage(rx), urgent: false,
  paid: rx.bills.length > 0 && rx.bills.every((b) => b.settled), medicines: rx.lines.length, at: rx.signedAt });
const saleTicket = (s: Sale): PharmacyTicket => ({ kind: "sale", id: s.saleId, visitId: null, invoiceId: s.invoiceId, code: s.invoiceNumber,
  ticketNumber: null, name: s.buyerName, stage: s.state === "to_pay" ? "pay" : s.state === "paid" ? "give" : "done", prepared: true, urgent: false,
  paid: s.state !== "to_pay", medicines: s.lines.length, at: s.handedOverAt ?? s.createdAt });

const missingFunction = (caught: unknown) => (caught as { code?: unknown } | null)?.code === "PGRST202";

/** TD-319: a database older than this app has no board; it is put together from the lists the pharmacy already had. */
async function boardFromLists(organizationId: string, facilityId: string, earlier: boolean, query: string): Promise<PharmacyBoard> {
  const timezone = "Africa/Douala";
  const today = dayIn(timezone, new Date().toISOString());
  const [queue, given, sales] = await Promise.all([listPharmacyQueue(organizationId, facilityId),
    listDispensations(organizationId, facilityId, today, today), listCounterSales(organizationId, facilityId, today, today)]);
  const isToday = (rx: Rx) => dayIn(timezone, rx.signedAt) === today || given.some((d) => d.noteId === rx.noteId);
  const waiting = queue.filter((rx) => !isToday(rx));
  const open = new Set(queue.map((rx) => rx.noteId));
  const done = [...new Map(given.filter((d) => !open.has(d.noteId)).map((d): [string, PharmacyTicket] => [d.noteId, { kind: "rx",
    id: d.noteId, visitId: null, invoiceId: null, code: d.patient.patientNumber, ticketNumber: null, name: titleCaseName(d.patient), stage: "done",
    prepared: true, urgent: false, paid: false, medicines: d.lines.length, at: d.dispensedAt }])).values()];
  const all = [...queue.filter(isToday).map(rxTicket), ...done,
    ...sales.filter((s) => s.state !== "cancelled" && s.state !== "refunded").map(saleTicket)];
  const plain = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const term = plain(query);
  const tickets = term ? [...waiting.map(rxTicket), ...all].filter((x) => plain(`${x.code ?? ""} ${x.name ?? ""}`).includes(term))
    : earlier ? waiting.map(rxTicket) : all;
  return { timezone, tickets, earlier: waiting.length };
}

/**
 * Today's tickets, or with `earlier` the unfinished ones of the days before. A `query` looks through the last 30 days by
 * name, ticket or bill number, or a whole phone number (compared by the server, never sent back).
 */
export async function listPharmacyBoard(organizationId: string, facilityId: string, earlier: boolean, query: string):
  Promise<PharmacyBoard> {
  const typed = query.trim();
  // Only something typed as a phone number is read as one: "C-009" and "012" are ticket numbers.
  const phone = typed.replace(/\D/g, "").length >= 8 ? normalizePhone(typed) : null;
  try {
    const r = await call<{ timezone: string; tickets: TicketJson[]; earlier: number }>("list_pharmacy_board", {
      p_organization_id: organizationId, p_facility_id: facilityId, p_earlier: earlier, p_query: (phone ?? typed) || null });
    return { timezone: r.timezone, tickets: r.tickets.map(toTicket), earlier: r.earlier };
  } catch (caught) {
    if (!missingFunction(caught)) throw caught;
    return boardFromLists(organizationId, facilityId, earlier, typed);
  }
}
