/* Shared looks for direction B (ADR 0005), for elements that are not the component itself (e.g. a link styled as a button). */

export type Variant = "primary" | "secondary" | "danger" | "solid" | "soft" | "quiet";
export type Size = "md" | "sm";

/*
 * Direction B (ADR 0005): the primary button is navy with a blue edge underneath that it presses into when hovered
 * or clicked. Secondary and danger buttons have a 2px outline. The edge is decoration only; the label carries meaning.
 */
const variants: Record<Variant, string> = {
  primary: "border-2 border-brand bg-brand text-white shadow-[0_4px_0_var(--color-accent)] hover:translate-y-0.5 hover:shadow-[0_2px_0_var(--color-accent)] active:translate-y-1 active:shadow-none disabled:translate-y-0 disabled:border-line-strong disabled:bg-line-strong disabled:text-white disabled:shadow-none",
  secondary: "border-2 border-ink bg-surface text-ink hover:bg-brand-soft disabled:border-line-strong disabled:text-muted disabled:hover:bg-surface",
  danger: "border-2 border-danger bg-surface text-danger hover:bg-danger-soft disabled:border-line-strong disabled:text-muted",
  // Screen standard (ADR 0012), page by page: one solid button per screen, soft on a ticket, quiet for the rest.
  solid: "bg-brand text-white hover:bg-brand-hover disabled:bg-line-strong",
  soft: "bg-brand-soft text-brand hover:bg-brand hover:text-white disabled:bg-line-soft disabled:text-muted",
  quiet: "border border-line bg-surface text-ink hover:border-line-strong hover:bg-line-soft disabled:text-muted",
};

const sizes: Record<Size, string> = {
  md: "min-h-11 px-5 text-[15px]",
  sm: "min-h-9 px-3 text-[13px]",
};

/** The button look, for a link that acts as a button (e.g. "Register a patient"). */
export function buttonClass(variant: Variant = "primary", size: Size = "md") {
  return `inline-flex items-center justify-center gap-2 rounded-[10px] font-semibold transition motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed ${variants[variant]} ${sizes[size]}`;
}

/** Direction B (ADR 0005): white card with a 2px navy outline and 20px corners. */
export const cardClass = "rounded-card border-2 border-ink bg-surface";

/** Screen standard (ADR 0012): a white panel with a 1px line. Pages move to it phase by phase. */
export const panelClass = "rounded-[14px] border border-line bg-surface";
