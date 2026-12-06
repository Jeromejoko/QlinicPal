import { Button } from "@/components/ui/Button";
import { AuthLayout } from "@/features/auth/AuthLayout";
import { useAuth } from "@/lib/auth-context";
import { useI18n } from "@/lib/i18n/context";

/** A suspended person keeps their account but cannot see the clinic until an admin reactivates them. */
export function SuspendedPage() {
  const { t } = useI18n();
  const { signOut } = useAuth();
  return (
    <AuthLayout title={t("suspended.title")} intro={t("suspended.body")}>
      <Button variant="secondary" onClick={() => void signOut()}>{t("common.signOut")}</Button>
    </AuthLayout>
  );
}
