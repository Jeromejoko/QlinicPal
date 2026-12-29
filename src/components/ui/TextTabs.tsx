import type { ReactNode } from "react";
import { Link } from "react-router";

export interface TextTab { to: string; label: ReactNode; current: boolean; testId?: string }

/** The parts of a page as small text links under its title (Laboratory, Today); the one that is open is dark and bold. */
export function TextTabs({ label, tabs }: { label: string; tabs: TextTab[] }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-x-5">
      {tabs.map((tab) => (
        <Link key={tab.to} to={tab.to} aria-current={tab.current ? "page" : undefined} data-testid={tab.testId}
          className={`inline-flex min-h-11 items-center text-sm ${tab.current ? "font-semibold text-ink" : "text-brand hover:underline"}`}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
