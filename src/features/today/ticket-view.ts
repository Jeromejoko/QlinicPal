import type { ReactNode } from "react";
import type { BacklogItem } from "@/features/board/api";
import type { TicketLabel, TicketSignal } from "@/features/board/Board";
import type { InRoom } from "@/features/visits/board";
import type { UndoCheckIn } from "@/features/visits/check-in";

/** What a ticket on Today needs from its page: who is looking, where, and how to answer. */
export interface TicketContext {
  organizationId: string; siteId: string; timeZone: string; currency: string; has: (p: string) => boolean;
  me: { membershipId: string; isDoctor: boolean } | null; inRoom: InRoom[]; now: number; today: string;
  /** A short toast at the bottom of the page (~3 seconds). Tickets never show error text themselves. */
  say: (text: string, tone?: "ok" | "warn") => void;
  reasonOf: (caught: unknown) => string;
  /** Payment is checked at check-in; false on a database older than ADR 0019 (TD-334). */
  checkIn: boolean;
}

/** After any change; `conflict` when a colleague changed the patient first (the board is read again). `stay`: the
 *  ticket's page stays open (vital signs, assignment); otherwise it goes back to Today. `undo`: a check-in to take back. */
export type OnChanged = (conflict: boolean, notice?: string, stay?: boolean, undo?: UndoCheckIn) => void;

export interface TicketAction { key: string; label: string; danger?: boolean; onClick?: () => void; to?: string }

/** One ticket, for the board (the short form) and for its page (everything). */
export interface TicketView {
  /** Its page is /today/tickets/<key>. */
  key: string;
  testId: string; codeTestId?: string;
  code: string; side: string | null; name: string; patientId: string; detail: string | null;
  signals?: TicketSignal[]; labels: TicketLabel[]; done: boolean; busy: boolean;
  main: { label: string; onClick: () => void; testId: string; ariaLabel: string } | null;
  waiting: string | null;
  /** The page only: what is known, line by line, and every other action. */
  step: string; facts: string[]; actions: TicketAction[];
  dialogs: ReactNode;
}
export const ticketPath = (key: string) => `/today/tickets/${encodeURIComponent(key)}`;
/** A follow-up due today that has no visit yet. */
export const dueKey = (item: BacklogItem) => `follow-up:${item.id}`;
