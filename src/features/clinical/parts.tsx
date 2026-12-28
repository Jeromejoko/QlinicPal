import { useId, type ReactNode, type TextareaHTMLAttributes } from "react";

/** Small pieces of the consultation page (docs/design/screen-standard/4-consultation.png). */

export const textLink = "inline-flex min-h-11 items-center font-semibold text-brand hover:underline";
export const box = "w-full rounded-[10px] border border-line-strong bg-surface text-[15px] text-ink focus:border-ink focus:outline-2 focus:outline-offset-1 focus:outline-brand";

/** A box to write in, with a bold label. */
export function WriteBox({ label, ...props }: { label: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-bold">{label}</label>
      <textarea id={id} className={`${box} px-3.5 py-3 leading-relaxed`} {...props} />
    </div>
  );
}

/** "Tests" or "Medicines": the title and what is there on the left, one soft button on the right, a line underneath. */
export function Row({ title, action, empty, children, testId }: {
  title: string; action: ReactNode; empty: string | null; children?: ReactNode; testId: string;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-b border-line py-3" data-testid={testId}>
      <div className="flex min-h-11 items-center justify-between gap-4">
        <div>
          <h2 className="font-bold">{title}</h2>
          {empty && <p className="text-[15px] text-muted">{empty}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A part of the side column: a title, a small link beside it. */
export function SidePart({ title, action, children, testId }: { title: string; action?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5" data-testid={testId}>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h2 className="text-lg font-bold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
