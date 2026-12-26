import { PageHeader } from "@/components/ui/PageHeader";
import { Link, Navigate } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { roleLabel } from "./roleLabel";
import { RoleSummary } from "./RoleSummary";

/**
 * Backlog task 23: the roles grid, read-only. It describes the built-in roles as the database grants them
 * (migration 20270209000001_roles_grid.sql); docs/04-Roles-and-Permissions.md holds the permission keys.
 */
const ROLES = ["owner", "clinic_admin", "receptionist", "cashier", "nurse", "doctor", "lab_technician", "pharmacist",
  "inventory_officer"] as const;
const ADD_ONS = ["discount_approver", "refund_approver", "lab_payments", "lab_prices", "register_import"] as const;

/** y: can do it; v: can only look; n: cannot; c: cannot unless also given a clinical role; otherwise a short text key. */
type Cell = "y" | "v" | "n" | "c" | `roles.cell.${string}`;
const GRID: [row: string, cells: Cell[]][] = [
  ["register", ["y", "y", "y", "n", "y", "y", "roles.cell.labWalkIn", "n", "n"]],
  ["vitals", ["c", "n", "n", "n", "y", "y", "n", "n", "n"]],
  ["notes", ["c", "n", "n", "n", "v", "y", "n", "n", "n"]],
  ["prescriptions", ["c", "n", "n", "n", "v", "y", "n", "v", "n"]],
  ["labResults", ["c", "n", "n", "n", "v", "v", "y", "n", "n"]],
  ["labTests", ["y", "y", "v", "v", "v", "v", "y", "v", "v"]],
  ["dispense", ["y", "n", "n", "n", "n", "n", "n", "y", "n"]],
  ["bills", ["y", "v", "n", "y", "n", "n", "n", "roles.cell.counterSales", "n"]],
  ["prices", ["y", "y", "n", "n", "n", "n", "n", "roles.cell.medicinePrices", "n"]],
  ["stock", ["y", "v", "n", "n", "roles.cell.recordUse", "n", "roles.cell.labItems", "roles.cell.medicines", "y"]],
  ["reports", ["y", "y", "n", "roles.cell.ownRegister", "n", "roles.cell.ownPatients", "n", "n", "roles.cell.stock"]],
  ["staff", ["y", "y", "n", "n", "n", "n", "n", "n", "n"]],
  ["messages", ["y", "y", "roles.cell.remindersOnly", "n", "n", "n", "n", "n", "n"]],
];

export function RolesPage() {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const { clinic } = useClinic();
  if (clinic && !clinic.permissions.has("staff.manage")) return <Navigate to="/today" replace />;
  if (!ready) return null;

  const cell = (c: Cell) => {
    const symbol = { y: ["✓", "roles.yes"], v: ["👁", "roles.view"], n: ["✗", "roles.no"], c: ["✗ *", "roles.noClinical"] } as const;
    if (c in symbol) {
      const [mark, label] = symbol[c as keyof typeof symbol];
      return <><span aria-hidden className={c === "y" ? "font-bold text-success" : c === "v" ? "" : "text-muted"}>{mark}</span>
        <span className="sr-only">{t(label)}</span></>;
    }
    return <span className="text-[12px] font-semibold leading-tight">{t(c as TranslationKey)}</span>;
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("roles.title")}
        back={<Link to="/staff" className="inline-flex min-h-11 items-center text-sm text-brand-hover underline underline-offset-2">{t("staff.title")}</Link>}>
        <p className="w-full text-muted">{t("roles.intro")}</p>
      </PageHeader>
      <p className="text-sm text-muted">{t("roles.legend")}</p>
      <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
        <table className="w-full text-[15px]" data-testid="roles-grid">
          <thead>
            <tr className="border-b border-line text-[13px] text-muted">
              <th scope="col" className="sticky left-0 bg-surface px-3 py-2 text-left font-semibold">{t("roles.area")}</th>
              {ROLES.map((r) => <th key={r} scope="col" className="px-1 py-2 text-center font-semibold">{roleLabel(t, r)}</th>)}
            </tr>
          </thead>
          <tbody>
            {GRID.map(([row, cells]) => (
              <tr key={row} className="border-b border-line-soft">
                <th scope="row" className="sticky left-0 min-w-32 bg-surface px-3 py-2 text-left text-sm font-semibold">{t(`roles.row.${row}` as TranslationKey)}</th>
                {cells.map((c, i) => <td key={ROLES[i]} className="px-1 py-2 text-center">{cell(c)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-sm text-muted">{t("roles.ownerNote")}</p>
      <section className="grid gap-3 md:grid-cols-2" aria-label={t("roles.title")}>
        {ROLES.map((r) => (
          <div key={r} className="rounded-card border-2 border-ink bg-surface p-4" data-testid={`role-${r}`}>
            <h2 className="font-bold">{roleLabel(t, r)}</h2>
            <RoleSummary roleKey={r} ready className="mt-1 flex flex-col gap-1 text-[15px]" />
          </div>
        ))}
      </section>
      <h2 className="text-lg font-bold">{t("roles.addOns")}</h2>
      <section className="grid gap-3 md:grid-cols-2">
        {ADD_ONS.map((r) => (
          <div key={r} className="rounded-card border-2 border-ink bg-surface p-4" data-testid={`role-${r}`}>
            <h3 className="font-bold">{roleLabel(t, r)}</h3>
            <RoleSummary roleKey={r} ready className="mt-1 flex flex-col gap-1 text-[15px]" />
          </div>
        ))}
      </section>
    </div>
  );
}
