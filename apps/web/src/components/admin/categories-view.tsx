"use client";

import { CornerDownRight, FolderOpen, Pencil, Plus, Trash2, X } from "lucide-react";
import { FormEvent, useEffect, useId, useRef, useState } from "react";

import { ApiError, apiRequest } from "@/lib/api";
import { confirmAction } from "@/lib/confirm-action";
import { categorySlug } from "./category-options";
import type { Category, Role } from "./types";
import { EmptyState, Field, GuideLink, panelStyles as styles } from "./guided-panel";

function removalReason(category: Category) {
  const hasChildren = Boolean(category._count?.children);
  const hasProducts = Boolean(category._count?.products);
  if (hasChildren && hasProducts) return "Mové las subcategorías y reasigná los productos primero.";
  if (hasChildren) return "Mové o eliminá las subcategorías primero.";
  if (hasProducts) return "Reasigná los productos antes de eliminarla.";
  return "";
}

export function CategoryManagementDialog({ onClose, onUpdated, role }: {
  onClose: () => void;
  onUpdated: (categories: Category[]) => void;
  role: Role;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog aria-labelledby={title} className="fixed inset-0 m-auto max-h-[min(90dvh,48rem)] w-[min(94vw,54rem)] overflow-y-auto rounded-2xl border border-[#e6dfe8] bg-[#fbf9fc] p-0 text-[#302433] shadow-2xl backdrop:bg-[#211826]/50" onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }} ref={dialog}>
      <header className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-[#e6dfe8] bg-white px-5 py-4 sm:px-6">
        <h2 className="text-lg font-semibold" id={title}>Editar categorías</h2>
        <button aria-label="Cerrar categorías" className="grid size-9 place-items-center rounded-lg bg-[#f5eff8] text-[#6E3482] disabled:opacity-50" disabled={saving} onClick={onClose} type="button"><X aria-hidden="true" size={17} /></button>
      </header>
      <div className="p-4 sm:p-6"><CategoriesView compact onSaving={setSaving} onUpdated={onUpdated} role={role} /></div>
    </dialog>
  );
}

export function CategoriesView({ onOpenProducts, role, compact = false, onUpdated, onSaving }: {
  onOpenProducts?: () => void;
  role: Role;
  compact?: boolean;
  onUpdated?: (categories: Category[]) => void;
  onSaving?: (saving: boolean) => void;
}) {
  const canManage = role !== "STAFF";
  const [categories, setCategories] = useState<Category[]>([]);
  const [editing, setEditing] = useState<Category | null>(null);
  const [error, setError] = useState("");
  const [removalError, setRemovalError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const nameInput = useRef<HTMLInputElement>(null);
  const roots = categories.filter((category) => !category.parentId);
  const ordered = roots.flatMap((root) => [root, ...categories.filter(({ parentId }) => parentId === root.id)]);

  async function load() {
    const response = await apiRequest<{ categories: Category[] }>("/admin/categories");
    setCategories(response.categories);
    onUpdated?.(response.categories);
  }

  useEffect(() => {
    let active = true;
    void apiRequest<{ categories: Category[] }>("/admin/categories").then((response) => {
      if (active) setCategories(response.categories);
    }).catch(() => { if (active) setError("No se pudieron cargar las categorías."); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setBusy(true);
    onSaving?.(true);
    setError("");
    const form = new FormData(formElement);

    try {
      const name = String(form.get("name") ?? "").trim();
      const parentId = String(form.get("parentId") ?? "") || null;
      const parent = roots.find(({ id }) => id === parentId);
      const slug = compact && editing ? editing.slug : String(form.get("slug") ?? "").trim() || categorySlug(name, parent);
      await apiRequest(editing ? `/admin/categories/${editing.id}` : "/admin/categories", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify({ name, slug, parentId }),
      });
      formElement.reset();
      setEditing(null);
      await load();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo guardar la categoría");
    } finally {
      setBusy(false);
      onSaving?.(false);
    }
  }

  async function remove(category: Category, trigger: HTMLButtonElement) {
    setBusy(true);
    onSaving?.(true);
    setRemovalError("");
    try {
      const confirmed = await confirmAction({
        title: `¿Eliminar “${category.name}”?`,
        description: "Se quitará de la jerarquía del catálogo.",
        confirmLabel: category.parentId ? "Eliminar subcategoría" : "Eliminar categoría",
        tone: "danger",
        target: trigger.closest("dialog") ?? undefined,
      });
      if (!confirmed) return;
      await apiRequest(`/admin/categories/${category.id}`, { method: "DELETE" });
      setEditing((current) => current?.id === category.id ? null : current);
      await load();
    } catch (caught) {
      setRemovalError(caught instanceof ApiError ? caught.message : "No se pudo eliminar la categoría.");
    } finally {
      setBusy(false);
      onSaving?.(false);
    }
  }

  return (
    <div className={`${styles.surface} mx-auto max-w-7xl`}>
      {!compact && <header className="mb-6"><h2 className="text-2xl font-semibold tracking-tight">Categorías y subcategorías</h2><p className="mt-2 text-sm text-[#807384]">Organizá el catálogo en dos niveles, como Aros › Acero dorado.</p></header>}
      <div className={compact ? "grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(15rem,.9fr)]" : "mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]"}>
      <section className="overflow-hidden rounded-2xl border border-[#e6dfe8] bg-white">
        <div className={`flex items-center justify-between gap-4 border-b border-[#eee9ef] ${compact ? "px-4 py-3" : "px-6 py-5"}`}>
          <div><h3 className="font-semibold">{compact ? "Categorías y subcategorías" : "Categorías creadas"}</h3>{!compact && <p className="mt-1 text-xs text-[#807384]">{categories.length} categoría{categories.length === 1 ? "" : "s"} · {categories.reduce((total, category) => total + (category._count?.products ?? 0), 0)} productos organizados</p>}</div>
          {!compact && <span className="rounded-xl bg-[#f5eff8] p-2.5 text-[#6E3482]"><FolderOpen aria-hidden="true" size={19} /></span>}
        </div>
        {removalError && <p className="border-b border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">{removalError}</p>}
        {loading ? <p className="px-4 py-5 text-sm text-[#807384]" role="status">Cargando categorías…</p> : categories.length === 0 ? (
          <div className="p-4"><EmptyState title="Todavía no hay categorías">Creá la primera desde el formulario.{onOpenProducts && <> Después asignala desde <GuideLink onClick={onOpenProducts}>Productos</GuideLink>.</>}</EmptyState></div>
        ) : (
          <div className="divide-y divide-stone-100">
            {ordered.map((category) => {
              const reason = canManage ? removalReason(category) : "";
              return (
                <article className={compact ? `flex items-center justify-between gap-2 px-4 py-2.5 ${category.parentId ? "pl-7" : ""}` : `flex flex-col justify-between gap-4 px-6 py-4 sm:flex-row sm:items-center ${category.parentId ? "bg-stone-50/60 pl-10 sm:pl-14" : ""}`} key={category.id}>
                  <div className={`flex min-w-0 items-center ${compact ? "gap-2" : "gap-4"}`}>
                    {compact ? (category.parentId ? <CornerDownRight aria-hidden="true" className="shrink-0 text-[#918495]" size={15} /> : <FolderOpen aria-hidden="true" className="shrink-0 text-[#6E3482]" size={16} />) : <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#f5eff8] font-semibold text-[#6E3482]">{category.name[0]}</span>}
                    <div className="min-w-0">
                      <p className={compact ? `break-words text-sm ${category.parentId ? "" : "font-semibold"}` : "truncate font-semibold"}>{!compact && category.parentId && <span aria-hidden="true" className="mr-2 text-stone-400">↳</span>}{category.name}</p>
                      {!compact && <p className="mt-0.5 text-xs text-[#807384]">/categoria/{category.slug} · {category._count?.products ?? 0} producto{(category._count?.products ?? 0) === 1 ? "" : "s"}</p>}
                      {reason && <p className="mt-0.5 text-xs text-[#807384]">{reason}</p>}
                    </div>
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 gap-1 sm:gap-2">
                      <button aria-label={`Editar ${category.name}`} className="inline-flex items-center gap-1.5 rounded-lg border border-[#e6dfe8] px-3 py-2 text-xs font-semibold text-[#6E3482] hover:bg-[#fdfafe] disabled:opacity-40" disabled={busy} onClick={() => { setEditing(category); setError(""); requestAnimationFrame(() => nameInput.current?.focus()); }} type="button"><Pencil aria-hidden="true" size={13} /> Editar</button>
                      <button
                        aria-label={`Eliminar ${category.name}`}
                        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-40"
                        disabled={busy || Boolean(reason)}
                        onClick={(event) => void remove(category, event.currentTarget)}
                        title={reason || "Eliminar"}
                        type="button"
                      >
                        <Trash2 aria-hidden="true" size={14} /> Eliminar
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <aside className={compact ? "order-first rounded-2xl border border-[#e6dfe8] bg-white p-4 sm:order-none" : "h-fit rounded-[1.5rem] border border-[#e6dfe8] bg-white p-6 shadow-[0_20px_50px_rgba(52,31,59,.05)]"}>
        <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold">{editing ? (editing.parentId ? "Editar subcategoría" : "Editar categoría") : "Nueva categoría"}</h3>{!compact && <p className="mt-1 text-xs leading-5 text-[#807384]">{canManage ? "Completá el nombre. La dirección web puede generarse sola." : "Tu rol permite consultar, no editar."}</p>}</div>{!compact && <span className="rounded-lg bg-[#f5eff8] p-2 text-[#6E3482]"><Plus size={17} /></span>}</div>
        {canManage && (
          <form className={compact ? "mt-4 space-y-4" : "mt-6 space-y-5"} key={editing?.id ?? "new"} onSubmit={submit}>
            <Field label="Nombre de la categoría"><input defaultValue={editing?.name} disabled={busy} maxLength={80} minLength={2} name="name" placeholder="Acero dorado" ref={nameInput} required /></Field>
            <Field label="Categoría principal" help={editing?._count?.children ? "Mové las subcategorías antes de cambiar este nivel." : undefined}>
              <select defaultValue={editing?.parentId ?? ""} disabled={busy || Boolean(editing?._count?.children)} name="parentId">
                <option value="">Ninguna · categoría principal</option>
                {roots.filter(({ id }) => id !== editing?.id).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </Field>
            {!compact && <Field label="Dirección web (opcional)" help="Es la parte final de la URL. Dejala vacía para generarla desde el nombre." example="Ejemplo: /categoria/cinturones"><input defaultValue={editing?.slug} disabled={busy} name="slug" placeholder="cinturones" /></Field>}
            {error && <p className="rounded-xl bg-red-50 px-3 py-2.5 text-xs text-red-700" role="alert">{error}</p>}
            <div className="flex gap-2">
              <button className={`${styles.button} flex-1`} disabled={busy || loading} type="submit">{busy ? "Guardando…" : editing ? "Guardar cambios" : "Crear categoría"}</button>
              {editing && <button className="rounded-xl border border-[#e6dfe8] px-4 text-sm text-[#6E3482]" disabled={busy} onClick={() => { setEditing(null); setError(""); }} type="button">Cancelar</button>}
            </div>
          </form>
        )}
      </aside>
      </div>
    </div>
  );
}
