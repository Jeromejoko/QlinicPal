import { lazy, Suspense } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useSearchParams } from "react-router";
import { AreaTexts } from "@/components/AreaTexts";
import { Card } from "@/components/ui/Card";
import { LanguageSelect } from "@/components/ui/LanguageSelect";
import { Logo } from "@/components/ui/Logo";
import { IdleSignOut } from "@/features/auth/IdleSignOut";
import { SignInPage } from "@/features/auth/SignInPage";
import { AppShell } from "@/features/shell/AppShell";
import { HomeStart, StartPage } from "@/features/shell/StartPage";
import { useAuth } from "@/lib/auth-context";
import { AuthProvider } from "@/lib/AuthProvider";
import { useClinic } from "@/lib/clinic-context";
import { ClinicProvider } from "@/lib/ClinicProvider";
import { useI18n } from "@/lib/i18n/context";
import { isSupabaseConfigured } from "@/lib/supabase";

// 10.07: each screen is downloaded when first opened, so the first load on a slow connection stays small.
const LabWorklistPage = lazy(() => import("@/features/lab/LabWorklistPage").then((m) => ({ default: m.LabWorklistPage })));
const CategoriesPage = lazy(() => import("@/features/finance/CategoriesPage").then((m) => ({ default: m.CategoriesPage })));
const ExpensesPage = lazy(() => import("@/features/finance/ExpensesPage").then((m) => ({ default: m.ExpensesPage })));
const TransactionsPage = lazy(() => import("@/features/finance/TransactionsPage").then((m) => ({ default: m.TransactionsPage })));
const SuppliersPage = lazy(() => import("@/features/finance/SuppliersPage").then((m) => ({ default: m.SuppliersPage })));
const ReportsPage = lazy(() => import("@/features/finance/ReportsPage").then((m) => ({ default: m.ReportsPage })));
const AdjustmentsPage = lazy(() => import("@/features/stock/AdjustmentsPage").then((m) => ({ default: m.AdjustmentsPage })));
const AlertsPage = lazy(() => import("@/features/stock/AlertsPage").then((m) => ({ default: m.AlertsPage })));
const ConsumptionPage = lazy(() => import("@/features/stock/ConsumptionPage").then((m) => ({ default: m.ConsumptionPage })));
const CountsPage = lazy(() => import("@/features/stock/CountsPage").then((m) => ({ default: m.CountsPage })));
const MovePage = lazy(() => import("@/features/stock/MovePage").then((m) => ({ default: m.MovePage })));
const OrdersPage = lazy(() => import("@/features/stock/OrdersPage").then((m) => ({ default: m.OrdersPage })));
const MovementsPage = lazy(() => import("@/features/stock/MovementsPage").then((m) => ({ default: m.MovementsPage })));
const ReagentsPage = lazy(() => import("@/features/stock/ReagentsPage").then((m) => ({ default: m.ReagentsPage })));
const SetupPage = lazy(() => import("@/features/stock/SetupPage").then((m) => ({ default: m.SetupPage })));
const StockPage = lazy(() => import("@/features/stock/StockPage").then((m) => ({ default: m.StockPage })));
const ValuationPage = lazy(() => import("@/features/stock/ValuationPage").then((m) => ({ default: m.ValuationPage })));
const CashRegisterPage = lazy(() => import("@/features/finance/CashRegisterPage").then((m) => ({ default: m.CashRegisterPage })));
const CashSessionPage = lazy(() => import("@/features/finance/CashSessionPage").then((m) => ({ default: m.CashSessionPage })));
const CashSessionsPage = lazy(() => import("@/features/finance/CashSessionsPage").then((m) => ({ default: m.CashSessionsPage })));
const DiscrepanciesPage = lazy(() => import("@/features/finance/DiscrepanciesPage").then((m) => ({ default: m.DiscrepanciesPage })));
const FinanceIndex = lazy(() => import("@/features/finance/FinanceIndex").then((m) => ({ default: m.FinanceIndex })));
const BillingRedirect = lazy(() => import("@/features/finance/FinanceIndex").then((m) => ({ default: m.BillingRedirect })));
const LabOrderPage = lazy(() => import("@/features/lab/LabOrderPage").then((m) => ({ default: m.LabOrderPage })));
const LabReportPage = lazy(() => import("@/features/lab/LabReportPage").then((m) => ({ default: m.LabReportPage })));
const LabRevenuePage = lazy(() => import("@/features/lab/LabRevenuePage").then((m) => ({ default: m.LabRevenuePage })));
const LabTestPage = lazy(() => import("@/features/lab/LabTestPage").then((m) => ({ default: m.LabTestPage })));
const PharmacyPage = lazy(() => import("@/features/stock/PharmacyPage").then((m) => ({ default: m.PharmacyPage })));
const NewSalePage = lazy(() => import("@/features/stock/PharmacyPage").then((m) => ({ default: m.NewSalePage })));
const PharmacyHistoryPage = lazy(() => import("@/features/stock/PharmacyPage").then((m) => ({ default: m.PharmacyHistoryPage })));
const PharmacyRxPage = lazy(() => import("@/features/stock/PharmacyPage").then((m) => ({ default: m.PharmacyRxPage })));
const PharmacySalePage = lazy(() => import("@/features/stock/PharmacyPage").then((m) => ({ default: m.PharmacySalePage })));
const LabTestsRedirect = lazy(() => import("@/features/finance/FinanceIndex").then((m) => ({ default: m.LabTestsRedirect })));
const LabCatalogPage = lazy(() => import("@/features/lab/LabTestsPage").then((m) => ({ default: m.LabCatalogPage })));
const LabHistoryPage = lazy(() => import("@/features/lab/LabHistoryPage").then((m) => ({ default: m.LabHistoryPage })));
const LabConfirmPage = lazy(() => import("@/features/lab/LabConfirmPage").then((m) => ({ default: m.LabConfirmPage })));
const LabWalkInPage = lazy(() => import("@/features/lab/LabWalkInPage").then((m) => ({ default: m.LabWalkInPage })));
const LabTestsPage = lazy(() => import("@/features/lab/LabTestsPage").then((m) => ({ default: m.LabTestsPage })));
const AppointmentsPage = lazy(() => import("@/features/appointments/AppointmentsPage").then((m) => ({ default: m.AppointmentsPage })));
const BookPage = lazy(() => import("@/features/appointments/AppointmentsPage").then((m) => ({ default: m.BookPage })));
const ForgotPasswordPage = lazy(() => import("@/features/auth/ForgotPasswordPage").then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => import("@/features/auth/ResetPasswordPage").then((m) => ({ default: m.ResetPasswordPage })));
const SignUpPage = lazy(() => import("@/features/auth/SignUpPage").then((m) => ({ default: m.SignUpPage })));
const InvitationsPage = lazy(() => import("@/features/invitations/InvitationsPage").then((m) => ({ default: m.InvitationsPage })));
const SuspendedPage = lazy(() => import("@/features/invitations/SuspendedPage").then((m) => ({ default: m.SuspendedPage })));
const WelcomePage = lazy(() => import("@/features/invitations/WelcomePage").then((m) => ({ default: m.WelcomePage })));
const CreateClinicPage = lazy(() => import("@/features/onboarding/CreateClinicPage").then((m) => ({ default: m.CreateClinicPage })));
const DepartmentsPage = lazy(() => import("@/features/settings/DepartmentsPage").then((m) => ({ default: m.DepartmentsPage })));
const BillingDeskPage = lazy(() => import("@/features/billing/BillingDeskPage").then((m) => ({ default: m.BillingDeskPage })));
const PatientBillingPage = lazy(() => import("@/features/billing/PatientBillingPage").then((m) => ({ default: m.PatientBillingPage })));
const CounterBillPage = lazy(() => import("@/features/billing/CounterBillPage").then((m) => ({ default: m.CounterBillPage })));
const PatientBillPage = lazy(() => import("@/features/billing/PatientBillPage").then((m) => ({ default: m.PatientBillPage })));
const NewPatientBillPage = lazy(() => import("@/features/billing/PatientBillPage").then((m) => ({ default: m.NewPatientBillPage })));
const ReceiptPage = lazy(() => import("@/features/billing/ReceiptPage").then((m) => ({ default: m.ReceiptPage })));
const ServicesPage = lazy(() => import("@/features/billing/ServicesPage").then((m) => ({ default: m.ServicesPage })));
const VisitBillingPage = lazy(() => import("@/features/billing/VisitBillingPage").then((m) => ({ default: m.VisitBillingPage })));
const DuplicatesPage = lazy(() => import("@/features/patients/MergePages").then((m) => ({ default: m.DuplicatesPage })));
const MergePage = lazy(() => import("@/features/patients/MergePages").then((m) => ({ default: m.MergePage })));
const PatientProfilePage = lazy(() => import("@/features/patients/PatientProfilePage").then((m) => ({ default: m.PatientProfilePage })));
const RecordPrintPage = lazy(() => import("@/features/patients/RecordPrintPage").then((m) => ({ default: m.RecordPrintPage })));
const FhirExportPage = lazy(() => import("@/features/interop/FhirExportPage").then((m) => ({ default: m.FhirExportPage })));
const ConsultationPage = lazy(() => import("@/features/clinical/ConsultationPage").then((m) => ({ default: m.ConsultationPage })));
const PrescriptionPage = lazy(() => import("@/features/clinical/PrescriptionPage").then((m) => ({ default: m.PrescriptionPage })));
const DocumentPage = lazy(() => import("@/features/clinical/DocumentPage").then((m) => ({ default: m.DocumentPage })));
const SegmentsPage = lazy(() => import("@/features/patients/SegmentsPage").then((m) => ({ default: m.SegmentsPage })));
const PatientsPage = lazy(() => import("@/features/patients/PatientsPage").then((m) => ({ default: m.PatientsPage })));
const ImportsPage = lazy(() => import("@/features/imports/ImportsPage").then((m) => ({ default: m.ImportsPage })));
const ImportBatchPage = lazy(() => import("@/features/imports/BatchPage").then((m) => ({ default: m.BatchPage })));
const RegisterPatientPage = lazy(() => import("@/features/patients/RegisterPatientPage").then((m) => ({ default: m.RegisterPatientPage })));
const AccountPage = lazy(() => import("@/features/account/AccountPage").then((m) => ({ default: m.AccountPage })));
const MessagingPage = lazy(() => import("@/features/messages/MessagingPage").then((m) => ({ default: m.MessagingPage })));
const SettingsPage = lazy(() => import("@/features/settings/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const AppointmentSettingsPage = lazy(() => import("@/features/settings/SettingsPage").then((m) => ({ default: m.AppointmentSettingsPage })));
const RolesPage = lazy(() => import("@/features/staff/RolesPage").then((m) => ({ default: m.RolesPage })));
const StaffPage = lazy(() => import("@/features/staff/StaffPage").then((m) => ({ default: m.StaffPage })));
const StaffPersonPage = lazy(() => import("@/features/staff/StaffPersonPage").then((m) => ({ default: m.StaffPersonPage })));
const RecordExpensePage = lazy(() => import("@/features/finance/RecordExpensePage").then((m) => ({ default: m.RecordExpensePage })));
const HomePage = lazy(() => import("@/features/home/HomePage").then((m) => ({ default: m.HomePage })));
const HomeFollowUpsPage = lazy(() => import("@/features/home/HomePage").then((m) => ({ default: m.HomeFollowUpsPage })));
const TodayPage = lazy(() => import("@/features/today/TodayPage").then((m) => ({ default: m.TodayPage })));
const TicketPage = lazy(() => import("@/features/today/TicketPage").then((m) => ({ default: m.TicketPage })));
const SecondFactorPage = lazy(() => import("@/features/auth/SecondFactorPage").then((m) => ({ default: m.SecondFactorPage })));
const GovRoutes = lazy(() => import("@/features/dhis2/routes").then((m) => ({ default: m.GovRoutes })));
const OperationalReportsPage = lazy(() => import("@/features/reports/ReportsPage").then((m) => ({ default: m.ReportsPage })));

const PHARMACY_AREAS = ["stock", "queue"] as const;

export default function App() {
  if (!isSupabaseConfigured()) return <NotConfigured />;
  return (
    <AuthProvider>
      <ClinicProvider>
        <Suspense fallback={<FullPageLoading />}>
          <Routes>
            <Route element={<SignedOutOnly />}>
              <Route path="/sign-in" element={<SignInPage />} />
              <Route path="/sign-up" element={<SignUpPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            </Route>
            {/* Open whether or not signed in: the reset link signs the person in, an expired one does not. */}
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route element={<SignedInOnly />}>
              <Route path="/welcome" element={<WelcomePage />} />
              <Route path="/invitations" element={<InvitationsPage />} />
              <Route path="/create-clinic" element={<CreateClinicPage />} />
              <Route element={<WithClinic />}>
                <Route element={<AppShell />}>
                  <Route path="/home" element={<HomeStart><HomePage /></HomeStart>} />
                  <Route path="/home/follow-ups" element={<HomeStart><HomeFollowUpsPage /></HomeStart>} />
                  <Route path="/today" element={<StartPage><TodayPage /></StartPage>} />
                  <Route path="/today/tickets/:ticketKey" element={<TicketPage />} />
                  <Route path="/dashboard" element={<Navigate to="/home" replace />} />
                  <Route path="/account" element={<AccountPage />} />
                  <Route path="/patients" element={<PatientsPage />} />
                  <Route path="/patients/new" element={<RegisterPatientPage />} />
                  <Route path="/patients/from-register" element={<Navigate to="/patients/new?from=register" replace />} />
                  {/* UAT-30, UAT-31: follow-up and segments are filters of the patient list; News keeps its own page. */}
                  <Route path="/patients/chronic" element={<Navigate to="/patients?followup=14" replace />} />
                  <Route path="/patients/news" element={<SegmentsPage />} />
                  <Route path="/patients/segments" element={<KeepSearch to="/patients" />} />
                  <Route path="/patients/duplicates" element={<DuplicatesPage />} />
                  <Route path="/patients/merge" element={<MergePage />} />
                  {/* Typed by hand on production: "import" was read as a patient's id. */}
                  <Route path="/patients/import" element={<Navigate to="/settings/import" replace />} />
                  <Route path="/patients/:patientId" element={<PatientProfilePage />} />
                  <Route path="/patients/:patientId/print" element={<RecordPrintPage />} />
                  <Route path="/patients/:patientId/fhir" element={<AreaTexts areas="fhir"><FhirExportPage /></AreaTexts>} />
                  <Route path="/visits" element={<OldQueueLink />} />
                  <Route path="/chronic" element={<Navigate to="/patients?followup=14" replace />} />
                  <Route path="/lab" element={<LabWorklistPage />} />
                  <Route path="/lab/new" element={<LabWalkInPage />} />
                  <Route path="/lab/catalog" element={<LabCatalogPage />} />
                  <Route path="/lab/catalog/new" element={<LabTestPage />} />
                  <Route path="/lab/catalog/:testId" element={<LabTestPage />} />
                  <Route path="/lab/history" element={<LabHistoryPage />} />
                  <Route path="/lab/confirm" element={<LabConfirmPage />} />
                  <Route path="/lab/orders/:orderId" element={<LabOrderPage />} />
                  <Route path="/lab/orders/:orderId/report" element={<LabReportPage />} />
                  <Route path="/lab/revenue" element={<Navigate to="/finance/lab-revenue" replace />} />
                  <Route path="/lab/tests/*" element={<LabTestsRedirect />} />
                  <Route path="/visits/:visitId/notes" element={<ConsultationPage />} />
                  <Route path="/visits/:visitId/notes/:noteId/prescription" element={<PrescriptionPage />} />
                  <Route path="/visits/:visitId/notes/:noteId/print/:document" element={<DocumentPage />} />
                  <Route path="/appointments" element={<AppointmentsPage />} />
                  <Route path="/appointments/book" element={<BookPage />} />
                  <Route path="/billing/*" element={<BillingRedirect />} />
                  <Route path="/finance" element={<FinanceIndex />} />
                  <Route path="/finance/invoices" element={<BillingDeskPage />} />
                  <Route path="/finance/lab-revenue" element={<LabRevenuePage />} />
                  <Route path="/finance/invoices/visits/:visitId" element={<VisitBillingPage />} />
                  <Route path="/finance/invoices/receipts/:receiptId" element={<ReceiptPage />} />
                  <Route path="/finance/invoices/counter/:invoiceId" element={<CounterBillPage />} />
                  <Route path="/finance/invoices/bills/new" element={<NewPatientBillPage />} />
                  <Route path="/finance/invoices/bills/:invoiceId" element={<PatientBillPage />} />
                  <Route path="/finance/invoices/patients/:patientId" element={<PatientBillingPage />} />
                  <Route path="/finance/cash" element={<CashRegisterPage />} />
                  <Route path="/finance/sessions" element={<CashSessionsPage />} />
                  <Route path="/finance/sessions/:sessionId" element={<CashSessionPage />} />
                  <Route path="/finance/discrepancies" element={<DiscrepanciesPage />} />
                  <Route path="/finance/expenses" element={<AreaTexts areas="finance"><ExpensesPage /></AreaTexts>} />
                  <Route path="/finance/expenses/new" element={<AreaTexts areas="finance"><RecordExpensePage /></AreaTexts>} />
                  <Route path="/finance/expenses/categories" element={<AreaTexts areas="finance"><CategoriesPage /></AreaTexts>} />
                  <Route path="/finance/transactions" element={<TransactionsPage />} />
                  <Route path="/finance/suppliers" element={<AreaTexts areas="finance"><SuppliersPage /></AreaTexts>} />
                  <Route path="/finance/reports" element={<AreaTexts areas="finance"><ReportsPage /></AreaTexts>} />
                  <Route path="/pharmacy" element={<AreaTexts areas={PHARMACY_AREAS}><PharmacyPage /></AreaTexts>} />
                  <Route path="/pharmacy/new" element={<AreaTexts areas={PHARMACY_AREAS}><NewSalePage /></AreaTexts>} />
                  <Route path="/pharmacy/history" element={<AreaTexts areas={PHARMACY_AREAS}><PharmacyHistoryPage /></AreaTexts>} />
                  <Route path="/pharmacy/rx/:noteId" element={<AreaTexts areas={PHARMACY_AREAS}><PharmacyRxPage /></AreaTexts>} />
                  <Route path="/pharmacy/sales/:saleId" element={<AreaTexts areas={PHARMACY_AREAS}><PharmacySalePage /></AreaTexts>} />
                  <Route path="/stock" element={<AreaTexts areas="stock"><StockPage /></AreaTexts>} />
                  <Route path="/stock/move" element={<AreaTexts areas="stock"><MovePage /></AreaTexts>} />
                  <Route path="/stock/movements" element={<AreaTexts areas="stock"><MovementsPage /></AreaTexts>} />
                  <Route path="/stock/adjustments" element={<AreaTexts areas="stock"><AdjustmentsPage /></AreaTexts>} />
                  <Route path="/stock/counts" element={<AreaTexts areas="stock"><CountsPage /></AreaTexts>} />
                  <Route path="/stock/consumption" element={<AreaTexts areas="stock"><ConsumptionPage /></AreaTexts>} />
                  <Route path="/stock/reagents" element={<AreaTexts areas="stock"><ReagentsPage /></AreaTexts>} />
                  <Route path="/stock/alerts" element={<AreaTexts areas="stock"><AlertsPage /></AreaTexts>} />
                  <Route path="/stock/orders" element={<AreaTexts areas="stock"><OrdersPage /></AreaTexts>} />
                  <Route path="/stock/value" element={<AreaTexts areas="stock"><ValuationPage /></AreaTexts>} />
                  <Route path="/stock/setup" element={<AreaTexts areas="stock"><SetupPage /></AreaTexts>} />
                  <Route path="/reports" element={<OperationalReportsPage />} />
                  <Route path="/reports/government/*" element={<GovRoutes part="reports" />} />
                  <Route path="/staff" element={<StaffPage />} />
                  <Route path="/staff/roles" element={<RolesPage />} />
                  <Route path="/staff/:memberId" element={<StaffPersonPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/settings/departments" element={<DepartmentsPage />} />
                  <Route path="/settings/appointments" element={<AppointmentSettingsPage />} />
                  <Route path="/settings/messages" element={<MessagingPage />} />
                  <Route path="/settings/import" element={<AreaTexts areas={["ops", "imports"]}><ImportsPage /></AreaTexts>} />
                  <Route path="/settings/import/:batchId" element={<AreaTexts areas={["ops", "imports"]}><ImportBatchPage /></AreaTexts>} />
                  <Route path="/settings/government/*" element={<GovRoutes part="settings" />} />
                  <Route path="/settings/services" element={<ServicesPage />} />
                  <Route path="/settings/lab-tests" element={<LabTestsPage />} />
                  <Route path="/settings/lab-tests/new" element={<LabTestPage />} />
                  <Route path="/settings/lab-tests/:testId" element={<LabTestPage />} />
                </Route>
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/home" replace />} />
          </Routes>
        </Suspense>
      </ClinicProvider>
    </AuthProvider>
  );
}

/** An old address that moved: same filters, new place (a report link to the old Segments page). */
function KeepSearch({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

function SignedOutOnly() {
  const { session, loading } = useAuth();
  if (loading) return <FullPageLoading />;
  return session ? <Navigate to="/home" replace /> : <Outlet />;
}

function SignedInOnly() {
  const { session, loading } = useAuth();
  if (loading) return <FullPageLoading />;
  if (!session) return <Navigate to="/sign-in" replace />;
  return (
    <>
      <IdleSignOut />
      <Outlet />
    </>
  );
}

/**
 * People without an active clinic see their invitations if they have any, a notice if they were
 * suspended, and otherwise are asked to create a clinic.
 */
function WithClinic() {
  const { clinic, invitations, suspended, loading } = useClinic();
  const { secondFactorConfirmed, secondFactorEnrolled } = useAuth();
  if (loading) return <FullPageLoading />;
  // 01.05 (ADR 0004): the code is asked for when the person turned the app on, or when the clinic requires it of
  // people with sensitive permissions. Otherwise a password is enough.
  if (clinic) return (clinic.needsSecondFactor || secondFactorEnrolled) && !secondFactorConfirmed ? <SecondFactorPage /> : <Outlet />;
  if (invitations.length > 0) return <Navigate to="/invitations" replace />;
  if (suspended) return <SuspendedPage />;
  return <Navigate to="/create-clinic" replace />;
}

function FullPageLoading() {
  const { t } = useI18n();
  return (
    <div role="status" className="flex min-h-screen items-center justify-center text-muted">
      {t("common.loading")}
    </div>
  );
}

function NotConfigured() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <Logo />
        <LanguageSelect />
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pt-14">
        <Card className="w-full max-w-md p-8">
          <h1 className="text-[26px] font-bold">{t("config.missingTitle")}</h1>
          <p className="mt-2 text-[15px] text-muted">{t("config.missingBody")}</p>
        </Card>
      </main>
    </div>
  );
}

/** The Queue became Today (ADR 0012): saved links and emails still open the right place. */
function OldQueueLink() {
  const [old] = useSearchParams();
  if (old.get("tab") === "lab") return <Navigate to="/lab" replace />;
  const to = new URLSearchParams();
  for (const k of ["focus", "arrive", "column"]) if (old.get(k)) to.set(k, old.get(k)!);
  if (old.get("view") === "backlog" || old.has("earlier")) to.set("view", "backlog");
  return <Navigate to={{ pathname: "/today", search: to.toString() }} replace />;
}
