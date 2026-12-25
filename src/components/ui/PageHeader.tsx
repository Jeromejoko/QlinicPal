import type { ReactNode } from "react";

/**
 * UAT-38: the one header of every page in the menu.
 * - Line 1: the title on the left and the one main button on the right, always on the same line (on a phone the
 *   title and a long button label wrap between words).
 * - Line 2: filters and controls (site, tabs, secondary links).
 *
 * `title` is the page's h1. `heading` replaces what is shown in its place (the date button of the calendar); the h1 is
 * then kept for screen readers only.
 */
export function PageHeader({ title, heading, eyebrow, action, children, className = "" }: {
  title: ReactNode; heading?: ReactNode; eyebrow?: ReactNode; action?: ReactNode; children?: ReactNode; className?: string;
}) {
  return (
    <header className={`flex flex-col gap-3 ${className}`} data-testid="page-header">
      <div className="flex items-center gap-3" data-testid="page-header-line">
        <div className="min-w-28 flex-1">
          {heading ? (
            <>
              <h1 className="sr-only">{title}</h1>
              {heading}
            </>
          ) : (
            <h1 className="text-[22px] font-bold leading-tight sm:text-[26px]" data-testid="page-title">
              {eyebrow && <span className="block text-sm font-semibold text-brand">{eyebrow}</span>}
              {title}
            </h1>
          )}
        </div>
        {/* On a phone a long button label wraps onto two lines rather than leave the title's line, or break a word of the title. */}
        {action && <div className="flex max-w-[62%] items-center justify-end gap-2 text-center" data-testid="page-action">{action}</div>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="page-controls">{children}</div>}
    </header>
  );
}
