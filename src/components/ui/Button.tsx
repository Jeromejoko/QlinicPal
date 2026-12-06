import type { ButtonHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "danger";
type Size = "md" | "sm";

const variants: Record<Variant, string> = {
  primary: "bg-brand text-white hover:bg-brand-hover disabled:bg-line-strong disabled:text-muted",
  secondary: "border border-line-strong bg-surface text-ink hover:bg-canvas disabled:text-muted",
  danger: "border border-danger/40 bg-surface text-danger hover:bg-danger-soft disabled:text-muted",
};

const sizes: Record<Size, string> = {
  md: "min-h-11 px-4.5 text-[15px]",
  sm: "min-h-9 px-3 text-[13px]",
};

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed ${variants[variant]} ${sizes[size]} ${className}`}
      {...props}
    />
  );
}
