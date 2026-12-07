import { LabWorklistPage } from "@/features/lab/LabWorklistPage";
import { CategoriesPage } from "@/features/finance/CategoriesPage";
import { ExpensesPage } from "@/features/finance/ExpensesPage";
import { TransactionsPage } from "@/features/finance/TransactionsPage";
import { SuppliersPage } from "@/features/finance/SuppliersPage";
import { ReportsPage } from "@/features/finance/ReportsPage";
import { AdjustmentsPage } from "@/features/stock/AdjustmentsPage";
import { AlertsPage } from "@/features/stock/AlertsPage";
import { ConsumptionPage } from "@/features/stock/ConsumptionPage";
import { CountsPage } from "@/features/stock/CountsPage";
import { MovePage } from "@/features/stock/MovePage";
import { OrdersPage } from "@/features/stock/OrdersPage";
import { MovementsPage } from "@/features/stock/MovementsPage";
import { ReagentsPage } from "@/features/stock/ReagentsPage";
import { SetupPage } from "@/features/stock/SetupPage";
import { StockPage } from "@/features/stock/StockPage";
import { ValuationPage } from "@/features/stock/ValuationPage";
import { CashRegisterPage } from "@/features/finance/CashRegisterPage";
import { CashSessionPage } from "@/features/finance/CashSessionPage";
import { CashSessionsPage } from "@/features/finance/CashSessionsPage";
import { DiscrepanciesPage } from "@/features/finance/DiscrepanciesPage";
import { FinanceIndex } from "@/features/finance/FinanceIndex";
import { LabOrderPage } from "@/features/lab/LabOrderPage";
import { LabReportPage } from "@/features/lab/LabReportPage";
import { LabRevenuePage } from "@/features/lab/LabRevenuePage";
import { LabTestPage } from "@/features/lab/LabTestPage";
import { LabTestsPage } from "@/features/lab/LabTestsPage";
import { ChronicDuePage } from "@/features/clinical/ChronicDuePage";
import { Navigate, Outlet, Route, Routes } from "react-router";
import { Card } from "@/components/ui/Card";
import { LanguageSelect } from "@/components/ui/LanguageSelect";
import { Logo } from "@/components/ui/Logo";
import { AppointmentsPage, BookPage } from "@/features/appointments/AppointmentsPage";
import { ForgotPasswordPage } from "@/features/auth/ForgotPasswordPage";
import { ResetPasswordPage } from "@/features/auth/ResetPasswordPage";
import { SignInPage } from "@/features/auth/SignInPage";
import { SignUpPage } from "@/features/auth/SignUpPage";
import { InvitationsPage } from "@/features/invitations/InvitationsPage";
import { SuspendedPage } from "@/features/invitations/SuspendedPage";
import { WelcomePage } from "@/features/invitations/WelcomePage";
import { CreateClinicPage } from "@/features/onboarding/CreateClinicPage";
import { AppShell } from "@/features/shell/AppShell";
import { DepartmentsPage } from "@/features/settings/DepartmentsPage";
import { BillingDeskPage } from "@/features/billing/BillingDeskPage";
import { PatientBillingPage } from "@/features/billing/PatientBillingPage";
import { ReceiptPage } from "@/features/billing/ReceiptPage";
import { ServicesPage } from "@/features/billing/ServicesPage";
import { VisitBillingPage } from "@/features/billing/VisitBillingPage";
import { DuplicatesPage, MergePage } from "@/features/patients/MergePages";
import { PatientProfilePage } from "@/features/patients/PatientProfilePage";
import { QueuePage } from "@/features/visits/QueuePage";
import { ConsultationPage } from "@/features/clinical/ConsultationPage";
import { PrescriptionPage } from "@/features/clinical/PrescriptionPage";
import { DocumentPage } from "@/features/clinical/DocumentPage";
import { PatientsPage } from "@/features/patients/PatientsPage";
import { RegisterPatientPage } from "@/features/patients/RegisterPatientPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { StaffPage } from "@/features/staff/StaffPage";
import { DashboardPage } from "@/features/dashboard/DashboardPage";
import { ReportsPage as OperationalReportsPage } from "@/features/reports/ReportsPage";
import { useAuth } from "@/lib/auth-context";
import { AuthProvider } from "@/lib/AuthProvider";
import { useClinic } from "@/lib/clinic-context";
import { ClinicProvider } from "@/lib/ClinicProvider";
import { useI18n } from "@/lib/i18n/context";
import { isSupabaseConfigured } from "@/lib/supabase";

export default function App() {
  if (!isSupabaseConfigured()) return <NotConfigured />;
  return (
    <AuthProvider>
      <ClinicProvider>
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
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/patients" element={<PatientsPage />} />
                <Route path="/patients/new" element={<RegisterPatientPage />} />
                <Route path="/patients/duplicates" element={<DuplicatesPage />} />
                <Route path="/patients/merge" element={<MergePage />} />
                <Route path="/patients/:patientId" element={<PatientProfilePage />} />
                <Route path="/visits" element={<QueuePage />} />
                <Route path="/chronic" element={<ChronicDuePage />} />
                <Route path="/lab" element={<LabWorklistPage />} />
                <Route path="/lab/orders/:orderId" element={<LabOrderPage />} />
                <Route path="/lab/orders/:orderId/report" element={<LabReportPage />} />
                <Route path="/lab/revenue" element={<LabRevenuePage />} />
                <Route path="/lab/tests" element={<LabTestsPage />} />
                <Route path="/lab/tests/new" element={<LabTestPage />} />
                <Route path="/lab/tests/:testId" element={<LabTestPage />} />
                <Route path="/visits/:visitId/notes" element={<ConsultationPage />} />
                <Route path="/visits/:visitId/notes/:noteId/prescription" element={<PrescriptionPage />} />
                <Route path="/visits/:visitId/notes/:noteId/print/:document" element={<DocumentPage />} />
                <Route path="/appointments" element={<AppointmentsPage />} />
                <Route path="/appointments/book" element={<BookPage />} />
                <Route path="/billing" element={<BillingDeskPage />} />
                <Route path="/billing/visits/:visitId" element={<VisitBillingPage />} />
                <Route path="/billing/receipts/:receiptId" element={<ReceiptPage />} />
                <Route path="/billing/patients/:patientId" element={<PatientBillingPage />} />
                <Route path="/billing/services" element={<ServicesPage />} />
                <Route path="/finance" element={<FinanceIndex />} />
                <Route path="/finance/cash" element={<CashRegisterPage />} />
                <Route path="/finance/sessions" element={<CashSessionsPage />} />
                <Route path="/finance/sessions/:sessionId" element={<CashSessionPage />} />
                <Route path="/finance/discrepancies" element={<DiscrepanciesPage />} />
                <Route path="/finance/expenses" element={<ExpensesPage />} />
                <Route path="/finance/expenses/categories" element={<CategoriesPage />} />
                <Route path="/finance/transactions" element={<TransactionsPage />} />
                <Route path="/finance/suppliers" element={<SuppliersPage />} />
                <Route path="/finance/reports" element={<ReportsPage />} />
                <Route path="/stock" element={<StockPage />} />
                <Route path="/stock/move" element={<MovePage />} />
                <Route path="/stock/movements" element={<MovementsPage />} />
                <Route path="/stock/adjustments" element={<AdjustmentsPage />} />
                <Route path="/stock/counts" element={<CountsPage />} />
                <Route path="/stock/consumption" element={<ConsumptionPage />} />
                <Route path="/stock/reagents" element={<ReagentsPage />} />
                <Route path="/stock/alerts" element={<AlertsPage />} />
                <Route path="/stock/orders" element={<OrdersPage />} />
                <Route path="/stock/value" element={<ValuationPage />} />
                <Route path="/stock/setup" element={<SetupPage />} />
                <Route path="/reports" element={<OperationalReportsPage />} />
                <Route path="/staff" element={<StaffPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/settings/departments" element={<DepartmentsPage />} />
              </Route>
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </ClinicProvider>
    </AuthProvider>
  );
}

function SignedOutOnly() {
  const { session, loading } = useAuth();
  if (loading) return <FullPageLoading />;
  return session ? <Navigate to="/dashboard" replace /> : <Outlet />;
}

function SignedInOnly() {
  const { session, loading } = useAuth();
  if (loading) return <FullPageLoading />;
  return session ? <Outlet /> : <Navigate to="/sign-in" replace />;
}

/**
 * People without an active clinic see their invitations if they have any, a notice if they were
 * suspended, and otherwise are asked to create a clinic.
 */
function WithClinic() {
  const { clinic, invitations, suspended, loading } = useClinic();
  if (loading) return <FullPageLoading />;
  if (clinic) return <Outlet />;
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
