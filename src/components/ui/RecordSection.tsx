import type { ReactNode } from "react";
import { Card } from "./Card";

/**
 * UAT-34: one row at the top of every section of a patient record: title on the left, status in the middle, actions on
 * the right (they wrap, still on the right, on a phone). An empty section is that row alone: the status says "none".
 * `plain`: a part inside a card (the medical information), with a line above it instead of its own box.
 */
export function RecordSection({ title, status, action, children, plain = false, tone, headingId, level = 2, ...rest }: {
  title: ReactNode; status?: ReactNode; action?: ReactNode; children?: ReactNode; plain?: boolean;
  /** danger: allergies on file (red box). */
  tone?: "danger"; headingId?: string; level?: 2 | 3;
  "data-testid"?: string; id?: string;
}) {
  const Heading = level === 2 ? "h2" : "h3";
  const head = (
    // On a phone: title and actions on the first line, the status under the title. From sm up: one line.
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:flex sm:flex-wrap" data-testid="section-head">
      <Heading id={headingId} className={`col-start-1 row-start-1 font-bold sm:shrink-0 ${level === 2 ? "text-base" : "text-[15px]"} ${tone === "danger" ? "text-danger" : ""}`}>
        {title}
      </Heading>
      {status !== null && status !== undefined && (
        <div className="col-span-2 col-start-1 row-start-2 min-w-0 text-[15px] sm:flex-1" data-testid="section-status">{status}</div>
      )}
      {(status === null || status === undefined) && <div className="hidden sm:block sm:flex-1" />}
      {action && (
        <div className="col-start-2 row-start-1 flex flex-wrap items-center justify-end gap-2 sm:ml-auto" data-testid="section-action">
          {action}
        </div>
      )}
    </div>
  );
  const box = tone === "danger" ? "rounded-lg border-2 border-danger bg-danger-soft p-3" : "";
  if (plain) {
    return (
      <section aria-labelledby={headingId} className={`flex flex-col gap-2 ${box || "border-t border-line-soft pt-4 first:border-t-0 first:pt-0"}`} {...rest}>
        {head}
        {children}
      </section>
    );
  }
  return (
    <Card className={`flex flex-col gap-3 p-4 sm:p-5 ${tone === "danger" ? "border-danger" : ""}`} {...rest}>
      {head}
      {children}
    </Card>
  );
}
