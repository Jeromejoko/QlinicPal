import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

// Direction B (ADR 0005): rounded fields with a 2px border that turns navy on focus.
const control =
  "min-h-11 w-full rounded-[10px] border-2 bg-surface px-4 text-[15px] text-ink focus:border-ink focus:outline-2 focus:outline-offset-1 focus:outline-brand";

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string | null;
}

/**
 * UAT-11: buttons that go with one field (Save, Confirm…) sit on the field's own line, never level with its hint or
 * error, which go under the whole line. On a phone the buttons fold under the field.
 */
function WithAction({ action, children }: { action?: ReactNode; children: ReactNode }) {
  if (!action) return children;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="field-row">
      <div className="min-w-48 flex-1">{children}</div>
      <div className="flex flex-wrap items-center gap-2">{action}</div>
    </div>
  );
}

export function TextField({ label, hint, error, action, ...props }: FieldProps & { action?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      <WithAction action={action}>
        <input
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={hint || error ? `${id}-help` : undefined}
          className={`${control} ${error ? "border-danger" : "border-line-strong"}`}
          {...props}
        />
      </WithAction>
      {(error || hint) && (
        <p id={`${id}-help`} className={`text-[13px] ${error ? "text-danger" : "text-muted"}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

/** Several lines of text, e.g. a clinical note. */
export function TextAreaField({ label, hint, error, ...props }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      <textarea
        id={id}
        rows={4}
        aria-invalid={error ? true : undefined}
        aria-describedby={hint || error ? `${id}-help` : undefined}
        className={`${control} py-2 leading-relaxed ${error ? "border-danger" : "border-line-strong"}`}
        {...props}
      />
      {(error || hint) && (
        <p id={`${id}-help`} className={`text-[13px] ${error ? "text-danger" : "text-muted"}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

export function SelectField({
  label,
  hint,
  children,
  ...props
}: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      <select id={id} className={`${control} border-line-strong`} {...props}>
        {children}
      </select>
      {hint && <p className="text-[13px] text-muted">{hint}</p>}
    </div>
  );
}
