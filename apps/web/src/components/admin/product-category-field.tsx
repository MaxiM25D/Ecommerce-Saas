import { Plus } from "lucide-react";
import { useState } from "react";

import { apiRequest } from "@/lib/api";
import { CategoryOptions, categorySlug } from "./category-options";
import { Field } from "./guided-panel";
import type { Category } from "./types";

export function ProductCategoryField({ categories, value, onChange, onCreated, onSaving }: {
  categories: Category[];
  value: string;
  onChange: (value: string) => void;
  onCreated: (category: Category) => void;
  onSaving: (saving: boolean) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function open() {
    const selected = categories.find(({ id }) => id === value);
    setParentId(selected?.parentId ?? selected?.id ?? "");
    setIsOpen(true);
  }

  async function create() {
    if (saving || name.trim().length < 2) return;
    setSaving(true);
    onSaving(true);
    setError("");
    const parent = categories.find(({ id }) => id === parentId);
    try {
      const { category } = await apiRequest<{ category: Category }>("/admin/categories", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), slug: categorySlug(name, parent), parentId: parentId || null }),
      });
      onCreated(category);
      setName("");
      setIsOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo crear la categoría.");
    } finally {
      setSaving(false);
      onSaving(false);
    }
  }

  return (
    <div className="space-y-2">
      <Field label="Categoría o subcategoría">
        <select name="categoryId" onChange={(event) => onChange(event.target.value)} value={value}>
          <option value="">Sin categoría</option>
          {value && !categories.some((category) => category.id === value) && <option value={value}>Categoría guardada</option>}
          <CategoryOptions categories={categories} />
        </select>
      </Field>
      {!isOpen ? (
        <button className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#6E3482] hover:underline" onClick={open} type="button">
          <Plus size={16} aria-hidden="true" /> Crear categoría o subcategoría
        </button>
      ) : (
        <fieldset className="space-y-3 rounded-xl border border-[#e6dfe8] bg-[#fbf8fc] p-4" disabled={saving}>
          <Field label="Nombre de la nueva categoría">
            <input maxLength={80} onChange={(event) => { event.stopPropagation(); setName(event.target.value); }} onKeyDown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); void create(); }
            }} value={name} />
          </Field>
          <Field label="Categoría principal">
            <select onChange={(event) => { event.stopPropagation(); setParentId(event.target.value); }} value={parentId}>
              <option value="">Ninguna · categoría principal</option>
              {categories.filter((category) => !category.parentId).map((category) => (
                <option key={category.id} value={category.id}>{category.name}</option>
              ))}
            </select>
          </Field>
          {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
          <div className="flex flex-wrap gap-3">
            <button className="rounded-lg bg-[#6E3482] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={name.trim().length < 2} onClick={() => void create()} type="button">
              {saving ? "Creando…" : parentId ? "Crear subcategoría" : "Crear categoría"}
            </button>
            <button className="text-sm font-semibold text-[#6E3482]" onClick={() => { setIsOpen(false); setName(""); setError(""); }} type="button">Cancelar</button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
