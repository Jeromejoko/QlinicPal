import type { ReactNode } from "react";
import { Card } from "@/components/ui/Card";
import { LanguageSelect } from "@/components/ui/LanguageSelect";
import { Logo } from "@/components/ui/Logo";

export function AuthLayout({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <Logo />
        <LanguageSelect />
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pt-6 pb-16 sm:pt-14">
        <Card className="w-full max-w-md p-6 sm:p-8">
          <h1 className="text-[26px] font-bold">{title}</h1>
          {intro && <p className="mt-1.5 text-[15px] text-muted">{intro}</p>}
          <div className="mt-6">{children}</div>
        </Card>
      </main>
    </div>
  );
}
