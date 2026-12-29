import type { UnpaidReason } from "./stages";

/** What the check-in sheet answers, the same on Today and Laboratory (ADR 0018, 0019): the payment taken, or why it goes on unpaid. */
export interface TakenPayment { amountMinor: number; method: string; provider: string | null; reference: string | null }
export interface CheckInChoice { payment?: TakenPayment; reason?: UnpaidReason; note?: string | null }
