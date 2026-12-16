import type { Category } from "./types";

export function categoryLabel(category: Pick<Category, "name" | "id">, categories: Category[]) {
  const parentId = categories.find(({ id }) => id === category.id)?.parentId;
  const parent = categories.find(({ id }) => parentId === id);
  return parent ? `${parent.name} › ${category.name}` : category.name;
}

export function categorySlug(name: string, parent?: Category) {
  const slug = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const base = slug.length < 2 ? "categoria" : slug;
  if (!parent) return base.slice(0, 80).replace(/-$/, "");
  const child = base.slice(0, 55).replace(/-$/, "");
  return `${parent.slug.slice(0, 79 - child.length).replace(/-$/, "")}-${child}`;
}

export function CategoryOptions({ categories }: { categories: Category[] }) {
  const roots = categories.filter((category) => !category.parentId);
  return roots.flatMap((root) => [
    <option key={root.id} value={root.id}>{root.name}</option>,
    ...categories.filter(({ parentId }) => parentId === root.id).map((child) => (
      <option key={child.id} value={child.id}>{root.name} › {child.name}</option>
    )),
  ]);
}
