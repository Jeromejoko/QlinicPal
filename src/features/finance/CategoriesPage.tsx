import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TextField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { listCategories, saveCategory, type Category } from "./expenses-api";

/** 07.02: the clinic's expense categories. Archived ones stay on old expenses but cannot be chosen. */
export function CategoriesPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("clinic.settings.manage") ?? false;
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    listCategories(organizationId).then(setCategories, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/finance/expenses" replace />;

  async function save(c: { id?: string; rowVersion?: number; name: string; archived?: boolean }) {
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await saveCategory(organizationId, c, newIdempotencyKey());
      setCategories((list) => (c.id ? (list ?? []).map((x) => (x.id === saved.id ? saved : x)) : [...(list ?? []), saved]));
      if (!c.id) setName("");
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2) return setError("expense.categoryNameRequired");
    void save({ name });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <PageHeader title={t("expense.categoriesTitle")}
        back={<Link to="/finance/expenses" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("expense.tab")}</Link>}>
        <p className="w-full text-muted">{t("expense.categoriesIntro")}</p>
      </PageHeader>
      <form onSubmit={add} className="flex flex-wrap items-end gap-3" aria-label={t("expense.addCategory")}>
        <div className="w-72"><TextField label={t("expense.categoryName")} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></div>
        <Button type="submit" disabled={busy}>{t("expense.addCategory")}</Button>
      </form>
      {error && <Alert>{t(error)}</Alert>}
      {categories && (
        <Card className="divide-y divide-line-soft" data-testid="categories">
          {categories.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-3 px-5 py-3">
              <p className={c.archived ? "text-muted" : "font-semibold"}>
                {c.name} {c.archived && <Badge tone="neutral">{t("expense.archived")}</Badge>}
              </p>
              <Button size="sm" variant="secondary" disabled={busy} aria-label={`${t(c.archived ? "expense.restore" : "expense.archive")} ${c.name}`}
                onClick={() => void save({ id: c.id, rowVersion: c.rowVersion, name: c.name, archived: !c.archived })}>
                {t(c.archived ? "expense.restore" : "expense.archive")}
              </Button>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
