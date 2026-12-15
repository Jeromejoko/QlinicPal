import type { ReactNode } from "react";

type Tone = "brand" | "success" | "neutral" | "danger" | "warning";

const tones: Record<Tone, string> = {
  brand: "bg-brand-soft text-brand-hover",
  success: "bg-success-soft text-success",
  neutral: "bg-line-soft text-muted",
  danger: "bg-danger-soft text-danger",
  warning: "bg-warning-soft text-warning",
};

export function Badge({ tone = "brand", children, "data-testid": testId }: { tone?: Tone; children: ReactNode; "data-testid"?: string }) {
  return <span data-testid={testId} className={`inline-block rounded-full px-2.5 py-0.5 text-[13px] font-medium ${tones[tone]}`}>{children}</span>;
}
