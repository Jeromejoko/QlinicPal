// Which reports there are and who may open them. No imports: the menu uses this on every screen.

/** 09.06-09.12: read-only reports for a period and a site (or all sites). Counts and amounts only. */
export type ReportKind = "patients" | "volume" | "consultations" | "laboratory" | "money" | "revenue" | "expenses" | "outstanding"
  | "inventory";
export const REPORT_KINDS: ReportKind[] = ["patients", "volume", "money", "revenue", "expenses", "outstanding", "consultations",
  "laboratory", "inventory"];

/** Backlog task 21: the reports in three groups. */
export type ReportGroup = "patients" | "money" | "clinic";
export const REPORT_GROUPS: Record<ReportGroup, ReportKind[]> = {
  patients: ["patients", "volume"],
  money: ["money", "revenue", "expenses", "outstanding"],
  clinic: ["consultations", "laboratory", "inventory"],
};
export const groupOf = (kind: ReportKind): ReportGroup =>
  (Object.keys(REPORT_GROUPS) as ReportGroup[]).find((g) => REPORT_GROUPS[g].includes(kind)) ?? "patients";

/** Reports in the main menu: for the owner and the clinic admin only (backlog 14 Dec, task 1). */
export function canOpenReportsMenu(p: Set<string> | undefined): boolean {
  return !!p && (p.has("clinic.settings.manage") || p.has("finance.reports.read")) && allowedReports(p).length > 0;
}

/** Which reports a person may open; the server checks the same rules (docs/04 §5s). */
export function allowedReports(p: Set<string> | undefined): ReportKind[] {
  if (!p) return [];
  const ops = p.has("reports.operational.read");
  const full = ops && p.has("clinic.settings.manage");
  const finance = p.has("finance.reports.read");
  const can: Record<ReportKind, boolean> = {
    patients: full,
    money: finance,
    // Backlog task 23 (roles grid): reception and the lab have no reports.
    volume: full,
    consultations: full || (ops && p.has("clinical.write")),
    laboratory: full,
    revenue: finance,
    expenses: finance,
    outstanding: finance,
    inventory: full || (ops && p.has("procurement.manage")),
  };
  return REPORT_KINDS.filter((k) => can[k]);
}
