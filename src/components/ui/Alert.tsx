import type { ReactNode } from "react";

export function Alert({ tone = "danger", children }: { tone?: "danger" | "info"; children: ReactNode }) {
  const style = tone === "danger" ? "border-danger/30 bg-danger-soft text-danger" : "border-brand/30 bg-brand-soft text-brand-hover";
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={`rounded-lg border px-4 py-3 text-sm ${style}`}>
      {children}
    </div>
  );
}
