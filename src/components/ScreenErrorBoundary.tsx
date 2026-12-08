import { Component, type ReactNode } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { reportError } from "@/lib/error-report";
import { useI18n } from "@/lib/i18n/context";

/**
 * 10.06: a screen is downloaded the first time it is opened (10.07). If the connection drops at that moment, or a new
 * version has replaced the files, the download fails. Instead of a blank page, this says what happened and offers a
 * reload; the menu stays usable. `resetKey` (the address) clears the message when the person goes elsewhere.
 */
export class ScreenErrorBoundary extends Component<{ resetKey: string; children: ReactNode }, { failedAt: string | null }> {
  state = { failedAt: null as string | null };

  static getDerivedStateFromError(): Partial<{ failedAt: string | null }> {
    return { failedAt: "pending" };
  }

  componentDidCatch(error: unknown): void {
    reportError("screen", error);
    // Remember where it failed, so moving to another address gives that screen a fresh try.
    this.setState({ failedAt: this.props.resetKey });
  }

  render() {
    const { failedAt } = this.state;
    if (failedAt !== null && (failedAt === "pending" || failedAt === this.props.resetKey)) return <ScreenFailed />;
    return this.props.children;
  }
}

function ScreenFailed() {
  const { t } = useI18n();
  return (
    <div className="flex max-w-xl flex-col items-start gap-3">
      <Alert>{t("connection.screenFailed")}</Alert>
      <Button variant="secondary" onClick={() => window.location.reload()}>{t("connection.reload")}</Button>
    </div>
  );
}
