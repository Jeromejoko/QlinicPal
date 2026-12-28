/* Shared looks of the screen standard (ADR 0012, 0015), for elements that are not the component itself (e.g. a link styled as a button). */

export type Variant = "primary" | "secondary" | "danger" | "solid" | "soft" | "quiet";
export type Size = "md" | "sm";

/*
 * One solid button per screen (primary), soft on a ticket, quiet for the rest: 1px lines, no edge underneath.
 */
const solid = "bg-brand text-white hover:bg-brand-hover disabled:bg-line-strong";
const quiet = "border border-line bg-surface text-ink hover:border-line-strong hover:bg-line-soft disabled:text-muted";
const variants: Record<Variant, string> = {
  primary: solid,
  secondary: quiet,
  danger: "border border-danger bg-surface text-danger hover:bg-danger-soft disabled:border-line-strong disabled:text-muted",
  solid,
  soft: "bg-brand-soft text-brand hover:bg-brand hover:text-white disabled:bg-line-soft disabled:text-muted",
  quiet,
};

const sizes: Record<Size, string> = {
  md: "min-h-11 px-5 text-[15px]",
  sm: "min-h-9 px-3 text-[13px]",
};

/** The button look, for a link that acts as a button (e.g. "Register a patient"). */
export function buttonClass(variant: Variant = "primary", size: Size = "md") {
  return `inline-flex items-center justify-center gap-2 rounded-[10px] font-semibold transition motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed ${variants[variant]} ${sizes[size]}`;
}

/** A white panel with a 1px line and 14px corners. */
export const panelClass = "rounded-card border border-line bg-surface";
export const cardClass = panelClass;
