/**
 * Backlog 14 Dec 2026, tasks 14-23 (lab stock, appointment calendar, patient messaging, reports, roles): texts of those
 * screens. A separate file per language, downloaded with those screens only, so the main language file stays within its
 * size budget (TD-201). Same rules as en.ts: French must exist for every key (tests/unit/i18n.test.ts).
 */
export const opsEn = {
  "reagents.missingTests": "{count} lab test(s) do not say which stock they use: saving their result takes nothing out of stock.",
  "reagents.noneBadge": "No reagents",
  "extraUse.button": "Record extra use",
  "extraUse.buttonFor": "Record extra use · {test}",
  "extraUse.title": "Reagents used again for {test}",
  "extraUse.intro": "For a rerun or a failed test. These quantities leave the laboratory stock:",
  "extraUse.reason": "Why",
  "extraUse.rerun": "Rerun",
  "extraUse.failed": "Failed test",
  "extraUse.note": "Note (optional)",
  "extraUse.save": "Record use",
  "extraUse.cancel": "Cancel",
  "extraUse.done": "Recorded: {items}.",
  "extraUse.short": "{item}: {missing} missing",
  "extraUse.noLab": "No laboratory location: what was used is listed as missing.",
  "cal.span": "Calendar view",
  "cal.day": "Day",
  "cal.week": "Week",
  "cal.month": "Month",
  "cal.who": "Doctor or nurse",
  "cal.done": "Done",
  "cal.legend": "Colours",
  "cal.outside": "Outside working hours",
  "cal.dragHint": "Click a free slot to book. Drag a booked appointment to a free slot to move it.",
  "cal.moveTitle": "Move this appointment?",
  "cal.moveText": "{patient}: from {from} to {to}, with {name}.",
  "cal.moveConfirm": "Move it",
  "cal.moveCancel": "Keep it",
  "cal.moved": "Appointment moved.",
  "cal.count": "{count} appt.",
  "cal.cancelledCount": "{count} cancelled",
  "cal.weekOf": "Week of {date}",
  "cal.nobody": "Nobody has working hours at this site yet.",
} as const;

export type OpsKey = keyof typeof opsEn;
