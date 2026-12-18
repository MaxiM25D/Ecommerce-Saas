"use client";

import { Bell, ChevronLeft, ChevronRight, Download, Eye, EyeOff, FileSpreadsheet, FolderOpen, PackagePlus, Search, SlidersHorizontal, TriangleAlert, Upload, X } from "lucide-react";
import { nanoid } from "nanoid";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { ProductImage } from "@/components/product-photo";
import { ApiError, apiRequest } from "@/lib/api";
import { confirmAction } from "@/lib/confirm-action";
import { findProductImageFrame, isProductImageFrame, type ProductImageFrame } from "@/lib/product-image-frame";
import { CategoryOptions, categoryLabel } from "./category-options";
import { CategoryManagementDialog } from "./categories-view";
import type { Category, Product, Role } from "./types";
import { EmptyState, Field as GuidedField, GuideLink, Tip, panelStyles as styles } from "./guided-panel";
import { ProductCategoryField } from "./product-category-field";
import { type ProductPhoto, ProductPhotoGallery } from "./product-photo-gallery";
import { ProductSkuField, type SkuDraft } from "./product-sku-field";
import { RestockRequestsDialog } from "./restock-requests-dialog";

const money = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
});

type ProductListResponse = {
  products: Product[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  summary: { total: number; active: number; lowStock: number; limit: number };
};
type ImportMode = "CREATE_ONLY" | "UPSERT";
type ImportPreview = {
  valid: boolean; totalRows: number; validRows: number; creates: number; updates: number; availableSlots: number;
  categoriesToCreate: string[];
  errors: Array<{ row: number; field: string; message: string }>;
  sample: Array<{ row: number; sku: string; name: string; priceInCents: number; stock: number; action: "CREATE" | "UPDATE" }>;
};

type ProductDraft = { fields: Record<string, string>; open: boolean; hadFiles: boolean; imageFrames?: ProductImageFrame[] };
type DraftChanges = { categoryId?: string; photos?: ProductPhoto[]; needsFiles?: boolean; sku?: SkuDraft };

function photosFromUrls(urls: string[], frames?: ProductImageFrame[]): ProductPhoto[] {
  return urls.map((url, index) => ({
    id: nanoid(), url, frame: findProductImageFrame(frames, urls, index),
  }));
}

function draftPhotos(draft: ProductDraft | null): ProductPhoto[] {
  const urls = draft?.fields.images?.split("\n").map((url) => url.trim()).filter(Boolean) ?? [];
  return photosFromUrls(urls.slice(0, 8), Array.isArray(draft?.imageFrames) ? draft.imageFrames.filter(isProductImageFrame) : undefined);
}

function readDraft(key: string): ProductDraft | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const draft = JSON.parse(raw) as ProductDraft | null;
    return draft && typeof draft.open === "boolean" && typeof draft.hadFiles === "boolean" && draft.fields &&
      !Array.isArray(draft.fields) && typeof draft.fields === "object" && Object.values(draft.fields).every((value) => typeof value === "string")
      ? draft : null;
  } catch {
    return null;
  }
}

export function ProductsView({ onOpenCategories, role, tenantSlug, userEmail }: {
  onOpenCategories: () => void;
  role: Role;
  tenantSlug: string;
  userEmail: string;
}) {
  const canManage = role !== "STAFF";
  const draftKey = "infinityshop:product-draft:" + JSON.stringify([tenantSlug, userEmail]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 25, total: 0, totalPages: 1 });
  const [summary, setSummary] = useState({ total: 0, active: 0, lowStock: 0, limit: 0 });
  const [editing, setEditing] = useState<Product | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [showCategories, setShowCategories] = useState(false);
  const [showRestockRequests, setShowRestockRequests] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [serverSearch, setServerSearch] = useState("");
  const [page, setPage] = useState(1);
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [visibilityFilter, setVisibilityFilter] = useState("ALL");
  const [photos, setPhotos] = useState<ProductPhoto[]>([]);
  const [draft, setDraft] = useState<ProductDraft | null>(null);
  const [draftError, setDraftError] = useState(false);
  const [missingFiles, setMissingFiles] = useState(false);
  const [editingDirty, setEditingDirty] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importMode, setImportMode] = useState<ImportMode>("CREATE_ONLY");
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState("");
  const [notice, setNotice] = useState("");
  const requestSequence = useRef(0);
  const photoObjectUrls = useRef(new Set<string>());
  const uploadedPhotos = useRef(new WeakMap<File, string>());
  const hasFiles = photos.some(({ file }) => Boolean(file));

  const replacePhotos = useCallback((nextPhotos: ProductPhoto[]) => {
    const nextUrls = new Set(nextPhotos.map(({ url }) => url));
    for (const url of photoObjectUrls.current) {
      if (nextUrls.has(url)) continue;
      URL.revokeObjectURL(url);
      photoObjectUrls.current.delete(url);
    }
    setPhotos(nextPhotos);
  }, []);

  const loadProducts = useCallback(async () => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    setError("");
    const query = new URLSearchParams({ search: serverSearch, category: categoryFilter, visibility: visibilityFilter, page: String(page), pageSize: "25" });
    try {
      const response = await apiRequest<ProductListResponse>(`/admin/products?${query}`);
      if (sequence !== requestSequence.current) return;
      setProducts(response.products); setPagination(response.pagination); setSummary(response.summary);
    } catch (caught) {
      if (sequence === requestSequence.current) setError(caught instanceof ApiError ? caught.message : "No se pudo cargar el catálogo");
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [serverSearch, categoryFilter, visibilityFilter, page]);

  useEffect(() => {
    let active = true;
    void apiRequest<{ categories: Category[] }>("/admin/categories").then((response) => { if (active) setCategories(response.categories); }).catch((caught) => { if (active) setError(caught instanceof ApiError ? caught.message : "No se pudieron cargar las categorías"); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const timeout = window.setTimeout(() => { setPage(1); setServerSearch(search.trim()); }, 300);
    return () => window.clearTimeout(timeout);
  }, [search]);
  useEffect(() => {
    const timeout = window.setTimeout(() => { void loadProducts(); }, 0);
    return () => window.clearTimeout(timeout);
  }, [loadProducts]);
  useEffect(() => {
    if (!canManage) return;
    const timeout = window.setTimeout(() => {
      const saved = readDraft(draftKey);
      if (!saved) return;
      setDraft(saved);
      if (saved.open) {
        setPhotos(draftPhotos(saved));
        setMissingFiles(saved.hadFiles);
        setShowForm(true);
      }
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [canManage, draftKey]);

  useEffect(() => {
    const urls = photoObjectUrls.current;
    return () => { urls.forEach((url) => URL.revokeObjectURL(url)); urls.clear(); };
  }, []);

  useEffect(() => {
    if (!showForm || !(busy || editingDirty || draftError || hasFiles)) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [showForm, busy, editingDirty, draftError, hasFiles]);

  const saveDraft = useCallback((value: ProductDraft | null) => {
    setDraft(value);
    try {
      if (value) sessionStorage.setItem(draftKey, JSON.stringify(value));
      else sessionStorage.removeItem(draftKey);
      setDraftError(false);
    } catch {
      setDraftError(true);
    }
  }, [draftKey]);

  const closeForm = useCallback(async () => {
    if (busy) return;
    if (editingDirty || hasFiles) {
      const confirmed = await confirmAction({
        title: "¿Cerrar el formulario?",
        description: editing
          ? "Se perderán los cambios que todavía no guardaste."
          : "El borrador conserva los campos. Vas a tener que volver a elegir las imágenes de tu equipo.",
        confirmLabel: "Cerrar formulario",
      });
      if (!confirmed) return;
    }
    if (!editing && draft) saveDraft({ ...draft, open: false });
    replacePhotos([]);
    setShowForm(false);
  }, [busy, draft, editing, editingDirty, hasFiles, replacePhotos, saveDraft]);

  useEffect(() => {
    if (!showForm) return;
    const previous = document.body.style.overflow;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) void closeForm(); };
    document.body.style.overflow = "hidden"; document.addEventListener("keydown", close);
    return () => { document.body.style.overflow = previous; document.removeEventListener("keydown", close); };
  }, [showForm, closeForm]);

  function openForm(product: Product | null) {
    setEditing(product);
    setError("");
    setShowForm(true);
    replacePhotos(product ? photosFromUrls(product.images, product.imageFrames) : draftPhotos(draft));
    setEditingDirty(false);
    setMissingFiles(!product && Boolean(draft?.hadFiles));
    if (!product && draft) saveDraft({ ...draft, open: true });
  }

  function formChanged(element: HTMLFormElement, changes: DraftChanges = {}) {
    if (editing) {
      setEditingDirty(true);
      return;
    }
    const form = new FormData(element);
    if (changes.categoryId !== undefined) form.set("categoryId", changes.categoryId);
    if (changes.sku) {
      form.set("skuMode", changes.sku.mode);
      form.set("sku", changes.sku.value);
    }
    if (form.get("skuMode") === "automatic") form.delete("sku");
    const fields = Object.fromEntries(Array.from(form).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    const nextPhotos = changes.photos ?? photos;
    const linkedPhotos = nextPhotos.filter(({ file }) => !file);
    fields.images = linkedPhotos.map(({ url }) => url).join("\n");
    const imageFrames = linkedPhotos.flatMap(({ frame, url }, index) => frame ? [{ ...frame, url, index }] : []);
    saveDraft({ fields, imageFrames, open: true, hadFiles: nextPhotos.some(({ file }) => Boolean(file)) || (changes.needsFiles ?? missingFiles) });
  }

  function updateGallery(nextPhotos: ProductPhoto[], form: HTMLFormElement) {
    const needsFiles = missingFiles && !nextPhotos.some(({ file }) => Boolean(file));
    setMissingFiles(needsFiles);
    replacePhotos(nextPhotos);
    formChanged(form, { photos: nextPhotos, needsFiles });
  }

  function addPhotoFiles(files: File[], form: HTMLFormElement) {
    if (!files.length) return;
    const added = files.map((file) => {
      const url = URL.createObjectURL(file);
      photoObjectUrls.current.add(url);
      return { id: nanoid(), url, file };
    });
    updateGallery([...photos, ...added], form);
  }

  async function discardDraft() {
    if (busy || !(await confirmAction({
      title: "¿Descartar el borrador?",
      description: "Se eliminarán los datos guardados en esta pestaña.",
      confirmLabel: "Descartar borrador",
      tone: "danger",
    }))) return;
    saveDraft(null);
    setMissingFiles(false);
    replacePhotos([]);
    setShowForm(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const pendingFiles = photos.flatMap(({ file }) => file && !uploadedPhotos.current.has(file) ? [file] : []);
      if (pendingFiles.length) {
        const upload = new FormData();
        pendingFiles.forEach((file) => upload.append("images", file));
        const uploadResult = await apiRequest<{ images: string[] }>("/admin/uploads/products", { method: "POST", body: upload });
        if (uploadResult.images.length !== pendingFiles.length) throw new Error("La galería quedó incompleta");
        pendingFiles.forEach((file, index) => uploadedPhotos.current.set(file, uploadResult.images[index]!));
      }
      const urls = photos.map(({ file, url }) => file ? uploadedPhotos.current.get(file)! : url);
      const imageFrames = photos.flatMap(({ frame }, index) => frame ? [{ ...frame, url: urls[index]!, index }] : []);
      const name = String(form.get("name") ?? "");
      const rawSlug = String(form.get("slug") ?? "").trim();
      const categoryId = String(form.get("categoryId") ?? "") || null;
      const body = {
        categoryId,
        sku: !editing && categoryId && form.get("skuMode") === "automatic" ? undefined : form.get("sku"),
        slug: rawSlug || createSlug(name),
        name,
        description: form.get("description") || null,
        priceInCents: Math.round(Number(form.get("price")) * 100),
        bankTransferPriceInCents: form.get("bankTransferPrice") ? Math.round(Number(form.get("bankTransferPrice")) * 100) : null,
        cashPriceInCents: form.get("cashPrice") ? Math.round(Number(form.get("cashPrice")) * 100) : null,
        stock: Number(form.get("stock")),
        images: urls,
        imageFrames,
        active: form.get("active") === "on",
        brand: form.get("brand") || null,
        tags: String(form.get("tags") ?? "")
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        featured: form.get("featured") === "on",
        featuredOrder: Number(form.get("featuredOrder") || 0),
        weightInGrams: form.get("weightKg") ? Math.round(Number(form.get("weightKg")) * 1000) : null,
        widthInMm: form.get("widthCm") ? Math.round(Number(form.get("widthCm")) * 10) : null,
        heightInMm: form.get("heightCm") ? Math.round(Number(form.get("heightCm")) * 10) : null,
        lengthInMm: form.get("lengthCm") ? Math.round(Number(form.get("lengthCm")) * 10) : null,
      };

      await apiRequest(editing ? `/admin/products/${editing.id}` : "/admin/products", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(body),
      });
      if (!editing) saveDraft(null);
      setShowForm(false);
      setEditing(null);
      replacePhotos([]);
      await loadProducts();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo guardar el producto");
    } finally {
      setBusy(false);
    }
  }

  async function remove(product: Product) {
    if (!(await confirmAction({ title: `¿Eliminar “${product.name}”?`, description: "El producto desaparecerá del catálogo y esta acción no se puede deshacer.", confirmLabel: "Eliminar producto", tone: "danger" }))) return;
    try {
      await apiRequest(`/admin/products/${product.id}`, { method: "DELETE" });
      if (products.length === 1 && page > 1) setPage(page - 1);
      else await loadProducts();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "No se pudo eliminar el producto");
    }
  }

  function openImport() {
    setImportFile(null); setImportPreview(null); setImportMode("CREATE_ONLY"); setImportError(""); setShowImport(true);
  }
  async function previewImport() {
    if (!importFile) { setImportError("Seleccioná un archivo CSV o XLSX."); return; }
    setImportBusy(true); setImportError(""); setImportPreview(null);
    const body = new FormData(); body.append("file", importFile); body.append("mode", importMode);
    try { setImportPreview(await apiRequest<ImportPreview>("/admin/products/import/preview", { method: "POST", body })); }
    catch (caught) { setImportError(caught instanceof ApiError ? caught.message : "No se pudo validar el archivo"); }
    finally { setImportBusy(false); }
  }
  async function confirmImport() {
    if (!importFile || !importPreview?.valid) return;
    setImportBusy(true); setImportError("");
    const body = new FormData(); body.append("file", importFile); body.append("mode", importMode);
    try {
      const result = await apiRequest<{ created: number; updated: number; categoriesCreated: number }>("/admin/products/import", { method: "POST", body });
      setShowImport(false); setNotice(`Importación completada: ${result.created} creados y ${result.updated} actualizados.`);
      if (page === 1) await loadProducts();
      else setPage(1);
      const categoryResponse = await apiRequest<{ categories: Category[] }>("/admin/categories"); setCategories(categoryResponse.categories);
    } catch (caught) { setImportError(caught instanceof ApiError ? caught.message : "No se pudo importar el catálogo"); }
    finally { setImportBusy(false); }
  }
  function downloadTemplate() {
    const csv = "SKU;Nombre;Precio lista;Precio transferencia;Precio efectivo;Stock;Slug;Descripción;Categoría;Marca;Etiquetas;Imágenes;Activo;Destacado;Orden destacado;Peso kg;Ancho cm;Alto cm;Largo cm\r\nREM-001;Remera clásica;25000;22500;21500;20;remera-clasica;Algodón peinado;Remeras;Mi marca;algodón|unisex;https://ejemplo.com/remera.jpg;Sí;No;0;0,3;25;3;35\r\n";
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "plantilla-productos-infinityshop.csv"; anchor.click(); URL.revokeObjectURL(url);
  }

  return (
    <div className={`${styles.surface} mx-auto max-w-7xl`}>
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#6E3482]">Productos</p>
          <h2 className="mt-2 text-2xl font-semibold tracking-tight">Tu catálogo, fácil de mantener</h2>
          <p className="mt-2 text-sm text-[#807384]">Buscá, filtrá y actualizá precio, stock, imágenes y visibilidad.</p>
        </div>
        {canManage && <div className="flex flex-wrap gap-2">
          <button className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#d9cfe0] bg-white px-4 py-3 text-sm font-semibold text-[#6E3482]" onClick={() => setShowRestockRequests(true)} type="button"><Bell aria-hidden="true" size={17} /> Solicitudes de reposición</button>
          <button className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#d9cfe0] bg-white px-4 py-3 text-sm font-semibold text-[#6E3482]" onClick={openImport} type="button"><FileSpreadsheet aria-hidden="true" size={17} /> Importar archivo</button>
          <button className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#d9cfe0] bg-white px-4 py-3 text-sm font-semibold text-[#6E3482]" onClick={() => setShowCategories(true)} type="button"><FolderOpen aria-hidden="true" size={17} /> Editar categorías</button>
          <button className={styles.button} onClick={() => openForm(null)} type="button"><PackagePlus aria-hidden="true" size={17} /> {draft ? "Continuar borrador" : "Nuevo producto"}</button>
        </div>}
      </div>

      {error && !showForm && <p role="alert" className="mb-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{notice}</p>}

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <Summary label="Productos cargados" value={summary.total} help={`Usaste ${summary.total} de ${summary.limit || 1_000} lugares.`} />
        <Summary label="Visibles en la tienda" value={summary.active} help="Son los que pueden comprar tus clientes." />
        <Summary label="Stock bajo" value={summary.lowStock} help="Productos con menos de 5 unidades." alert={summary.lowStock > 0} />
      </div>

      <section className="mb-5 rounded-2xl border border-[#e6dfe8] bg-white p-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold"><SlidersHorizontal size={16} className="text-[#6E3482]" /> Encontrá un producto</div>
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_15rem_13rem]">
          <label className="relative"><span className="sr-only">Buscar producto</span><Search className="absolute left-3.5 top-3.5 h-4 w-4 text-[#918495]" /><input className="control pl-10!" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nombre, SKU o marca" /></label>
          <label><span className="sr-only">Filtrar por categoría</span><select className="control" value={categoryFilter} onChange={(event) => { setCategoryFilter(event.target.value); setPage(1); }}><option value="ALL">Todas las categorías</option><option value="NONE">Sin categoría</option><CategoryOptions categories={categories} /></select></label>
          <label><span className="sr-only">Filtrar por visibilidad</span><select className="control" value={visibilityFilter} onChange={(event) => { setVisibilityFilter(event.target.value); setPage(1); }}><option value="ALL">Visibles y ocultos</option><option value="ACTIVE">Solo visibles</option><option value="HIDDEN">Solo ocultos</option><option value="STOCK_ARCHIVED">Ocultos por falta de stock</option></select></label>
        </div>
        <p className="mt-3 text-xs text-[#918495]">Mostrando {products.length} de {pagination.total} resultados. Los filtros se procesan en el servidor.</p>
      </section>

      {loading ? <div className="h-56 animate-pulse rounded-2xl bg-[#eee9ef]" /> : summary.total === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-24 text-center">
          <p className="text-lg font-semibold">Tu catálogo está vacío</p>
          <p className="mt-2 text-sm text-stone-500">Podés elegir o crear una categoría al cargar tu primer producto, o <GuideLink onClick={() => canManage ? setShowCategories(true) : onOpenCategories()}>gestionar las categorías</GuideLink>.</p>
        </div>
      ) : products.length === 0 ? <EmptyState title="No encontramos coincidencias">Probá otra búsqueda o limpiá los filtros de categoría y visibilidad.</EmptyState> : (
        <div>
        <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[58rem] text-left text-sm">
              <thead className="border-b border-stone-100 bg-stone-50 text-xs uppercase tracking-wider text-stone-400">
                <tr>
                  <th className="px-5 py-3">Producto</th>
                  <th className="px-5 py-3">Categoría</th>
                  <th className="px-5 py-3">Precio</th>
                  <th className="px-5 py-3">Stock</th>
                  <th className="px-5 py-3">Estado</th>
                  <th className="px-5 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {products.map((product) => (
                  <tr className="hover:bg-stone-50/60" key={product.id}>
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-3">
                        <ProductImage className="size-12 shrink-0 rounded-xl" frame={findProductImageFrame(product.imageFrames, product.images, 0)} image={product.images[0]} name={product.name} />
                        <div className="min-w-0">
                          <p className="truncate font-semibold">{product.name}</p>
                          <p className="mt-0.5 text-xs text-stone-400">{product.sku}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-4 text-stone-500">{product.category ? categoryLabel(product.category, categories) : "Sin categoría"}</td>
                    <td className="px-5 py-4 font-semibold">{money.format(product.priceInCents / 100)}</td>
                    <td className="px-5 py-4">
                      <span className={product.stock < 5 ? "font-semibold text-red-600" : "text-stone-600"}>{product.stock}</span>
                    </td>
                    <td className="px-5 py-4">
                      <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${product.active ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600"}`}>
                        {product.active ? "Activo" : product.stockArchivedAt ? "Oculto por falta de stock" : "Oculto"}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-right">
                      {canManage ? (
                        <div className="flex justify-end gap-2">
                          <button className="rounded-lg border border-stone-200 px-3 py-2 text-xs font-semibold hover:bg-stone-50" onClick={() => openForm(product)} type="button">
                            Editar
                          </button>
                          <button className="rounded-lg px-3 py-2 text-xs font-semibold text-red-600 hover:bg-red-50" onClick={() => remove(product)} type="button">
                            Eliminar
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-stone-400">Solo lectura</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <Pagination page={pagination.page} totalPages={pagination.totalPages} onChange={setPage} />
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/35" role="dialog" aria-modal="true" aria-labelledby="product-form-title">
          <button aria-label="Cerrar formulario" className="absolute inset-0" disabled={busy} onClick={() => void closeForm()} type="button" />
          <aside className="relative h-full w-full max-w-xl overflow-y-auto bg-white p-6 shadow-2xl sm:p-8">
            <div className="mb-7 flex items-start justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#6E3482]">Catálogo</p>
                <h2 className="mt-1 text-2xl font-semibold" id="product-form-title">{editing ? "Editar producto" : "Nuevo producto"}</h2>
              </div>
              <button aria-label="Cerrar" className="grid h-10 w-10 place-items-center rounded-xl bg-[#f5eff8] text-[#6E3482]" disabled={busy} onClick={() => void closeForm()} type="button">
                <X size={19} />
              </button>
            </div>
            {!editing && (
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#f5eff8] px-4 py-3 text-xs text-[#4b3a50]">
                <p role="status">{draftError ? "El navegador no pudo guardar el borrador." : draft ? "Borrador guardado en esta pestaña." : "El borrador se guarda en esta pestaña."}</p>
                {draft && <button className="font-semibold underline disabled:opacity-50" disabled={busy} onClick={() => void discardDraft()} type="button">Descartar borrador</button>}
              </div>
            )}
            <ProductForm
              key={editing?.id ?? "new"}
              categories={categories}
              draftFields={editing ? undefined : draft?.fields}
              editing={editing}
              error={error}
              busy={busy}
              photos={photos}
              missingFiles={missingFiles}
              onChange={formChanged}
              onCategoryCreated={(category) => setCategories((current) => [...current, category].sort((a, b) => a.name.localeCompare(b.name, "es")))}
              onAddFiles={addPhotoFiles}
              onAddUrls={(urls, form) => updateGallery([...photos, ...urls.map((url) => ({ id: nanoid(), url }))], form)}
              onPhotosChange={updateGallery}
              onSubmit={submit}
            />
          </aside>
        </div>
      )}

      {showCategories && (
        <CategoryManagementDialog onClose={() => setShowCategories(false)} onUpdated={(updated) => {
          setCategories(updated);
          if (categoryFilter !== "ALL" && categoryFilter !== "NONE" && !updated.some(({ id }) => id === categoryFilter)) {
            setCategoryFilter("ALL");
            setPage(1);
          } else {
            void loadProducts();
          }
        }} role={role} />
      )}

      {showRestockRequests && <RestockRequestsDialog onClose={() => setShowRestockRequests(false)} />}

      {showImport && (
        <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="import-title">
          <button aria-label="Cerrar importación" className="absolute inset-0" onClick={() => !importBusy && setShowImport(false)} type="button" />
          <section className="relative my-6 w-full max-w-3xl rounded-[1.75rem] bg-white p-6 shadow-2xl sm:p-8">
            <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#6E3482]">Importación masiva</p><h2 className="mt-1 text-2xl font-semibold" id="import-title">Importar productos</h2><p className="mt-2 text-sm text-[#807384]">Validamos el archivo antes de modificar el catálogo. Máximo 1.000 filas por importación.</p></div><button aria-label="Cerrar" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#f5eff8] text-[#6E3482]" disabled={importBusy} onClick={() => setShowImport(false)} type="button"><X size={19} /></button></div>

            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <button className="flex items-center justify-center gap-2 rounded-xl border border-[#d9cfe0] px-4 py-3 text-sm font-semibold text-[#6E3482]" onClick={downloadTemplate} type="button"><Download size={16} /> Descargar plantilla CSV</button>
              <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-[#bca9c5] bg-[#fbf8fc] px-4 py-3 text-sm font-semibold text-[#4b3a50]"><Upload size={16} /><span>{importFile?.name ?? "Elegir CSV o XLSX"}</span><input accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" disabled={importBusy} onChange={(event) => { setImportFile(event.target.files?.[0] ?? null); setImportPreview(null); setImportError(""); }} type="file" /></label>
            </div>

            <fieldset className="mt-5"><legend className="text-sm font-semibold">Qué hacer con SKU existentes</legend><div className="mt-2 grid gap-3 sm:grid-cols-2"><label className={`rounded-xl border p-4 text-sm ${importMode === "CREATE_ONLY" ? "border-[#8f45a8] bg-[#fbf6fd]" : "border-[#e6dfe8]"}`}><input checked={importMode === "CREATE_ONLY"} className="mr-2 accent-[#6E3482]" name="importMode" onChange={() => { setImportMode("CREATE_ONLY"); setImportPreview(null); }} type="radio" />Solo crear nuevos<span className="mt-1 block pl-6 text-xs text-[#807384]">Los SKU existentes se informan como error.</span></label><label className={`rounded-xl border p-4 text-sm ${importMode === "UPSERT" ? "border-[#8f45a8] bg-[#fbf6fd]" : "border-[#e6dfe8]"}`}><input checked={importMode === "UPSERT"} className="mr-2 accent-[#6E3482]" name="importMode" onChange={() => { setImportMode("UPSERT"); setImportPreview(null); }} type="radio" />Crear y actualizar<span className="mt-1 block pl-6 text-xs text-[#807384]">Actualiza productos comparando el SKU.</span></label></div></fieldset>

            <Tip title="Columnas y formato">Obligatorias: SKU, Nombre, Precio y Stock. Para cotizar por peso agregá Peso kg, Ancho cm, Alto cm y Largo cm. También podés incluir categoría, marca, etiquetas, URLs de imágenes, visibilidad y destacados. Separá varias etiquetas o imágenes con |.</Tip>
            {importError && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{importError}</p>}

            {importPreview && <ImportPreviewPanel preview={importPreview} />}

            <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end"><button className="rounded-xl border border-[#d9cfe0] px-5 py-3 text-sm font-semibold" disabled={importBusy} onClick={() => setShowImport(false)} type="button">Cancelar</button>{importPreview?.valid ? <button className={styles.button} disabled={importBusy} onClick={() => void confirmImport()} type="button">{importBusy ? "Importando…" : `Importar ${importPreview.validRows} productos`}</button> : <button className={styles.button} disabled={importBusy || !importFile} onClick={() => void previewImport()} type="button">{importBusy ? "Validando…" : "Validar archivo"}</button>}</div>
          </section>
        </div>
      )}
    </div>
  );
}

function ProductForm({ categories, draftFields, editing, error, busy, photos, missingFiles, onCategoryCreated, onChange, onAddFiles, onAddUrls, onPhotosChange, onSubmit }: {
  categories: Category[];
  draftFields?: ProductDraft["fields"];
  editing: Product | null;
  error: string;
  busy: boolean;
  photos: ProductPhoto[];
  missingFiles: boolean;
  onCategoryCreated: (category: Category) => void;
  onChange: (form: HTMLFormElement, changes?: DraftChanges) => void;
  onAddFiles: (files: File[], form: HTMLFormElement) => void;
  onAddUrls: (urls: string[], form: HTMLFormElement) => void;
  onPhotosChange: (photos: ProductPhoto[], form: HTMLFormElement) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [initial] = useState(draftFields);
  const initialValue = (name: string, fallback?: string) => initial?.[name] ?? fallback;
  const [categoryId, setCategoryId] = useState(initialValue("categoryId", editing?.categoryId ?? "") ?? "");
  const [categorySaving, setCategorySaving] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form className="space-y-7" onChange={(event) => {
      if (event.target instanceof HTMLElement && !event.target.closest("[data-product-photo-gallery]")) onChange(event.currentTarget);
    }} onSubmit={(event) => {
      if (categorySaving) event.preventDefault();
      else onSubmit(event);
    }} ref={formRef}>
      <fieldset className="min-w-0 space-y-7" disabled={busy}>
      <FormSection title="1. Información básica" help="Estos datos identifican el producto en el panel y en tu tienda.">
      <ProductField defaultValue={initialValue("name", editing?.name)} label="Nombre del producto" help="Es el título principal que verá tu cliente." example="Ejemplo: Cinturón Toro" name="name" placeholder="Cinturón Toro" />
      <ProductCategoryField categories={categories} onChange={setCategoryId} onSaving={setCategorySaving} value={categoryId} onCreated={(category) => {
        onCategoryCreated(category);
        setCategoryId(category.id);
        if (formRef.current) onChange(formRef.current, { categoryId: category.id });
      }} />
      <ProductSkuField categoryId={categoryId} defaultMode={initial?.skuMode} defaultValue={initialValue("sku", editing?.sku)} productId={editing?.id} onDraftChange={(sku) => {
        if (formRef.current) onChange(formRef.current, { sku });
      }} />
      <ProductField defaultValue={initialValue("slug", editing?.slug)} label="Dirección del producto (opcional)" help="Es la parte final de la URL. Si la dejás vacía, se genera desde el nombre." example="Ejemplo: /producto/cinturon-toro" name="slug" placeholder="cinturon-toro" required={false} />
      <GuidedField label="Descripción" help="Explicá materiales, medidas, beneficios o cuidados. Ayuda al cliente a decidir." example="Ejemplo: Cuero vacuno, hebilla metálica y ancho de 3 cm."><textarea defaultValue={initialValue("description", editing?.description ?? "")} name="description" placeholder="Describí el producto con información útil" /></GuidedField>
      </FormSection>

      <FormSection title="2. Precio e inventario" help="Indicá cuánto cuesta y cuántas unidades hay disponibles.">
      <div className="grid gap-5 sm:grid-cols-2">
        <ProductField defaultValue={initialValue("price", editing ? String(editing.priceInCents / 100) : undefined)} label="Precio de lista" help="Se usa para Mercado Pago, tarjetas y como precio principal." example="Ejemplo: 45000" min="0" name="price" placeholder="45000" step="0.01" type="number" />
        <ProductField defaultValue={initialValue("stock", editing ? String(editing.stock) : undefined)} label="Unidades disponibles" help="El sistema descuenta stock cuando se reserva o confirma una compra." example="Ejemplo: 10" min="0" name="stock" placeholder="10" step="1" type="number" />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <ProductField defaultValue={initialValue("brand", editing?.brand ?? "")} label="Marca (opcional)" help="Permite identificar el fabricante o la línea del producto." example="Ejemplo: InfinityDev" name="brand" placeholder="InfinityDev" required={false} />
        <ProductField defaultValue={initialValue("tags", editing?.tags.join(", ") ?? "")} label="Etiquetas (opcional)" help="Separalas con comas. Sirven para destacar características." example="Ejemplo: cuero, negro, artesanal" name="tags" placeholder="cuero, negro, artesanal" required={false} />
      </div>
      <div className="mt-5 rounded-2xl border border-[#ddcfe3] bg-[#fbf8fc] p-5">
        <h4 className="text-sm font-semibold text-[#4b3a50]">Precios especiales opcionales</h4>
        <p className="mt-1 text-xs leading-5 text-[#807384]">Dejalos vacíos para usar el porcentaje general configurado en Mi tienda → Cobros.</p>
        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <ProductField defaultValue={initialValue("bankTransferPrice", editing?.bankTransferPriceInCents != null ? String(editing.bankTransferPriceInCents / 100) : undefined)} label="Precio por transferencia" help="Debe ser igual o menor al precio de lista." example="Ejemplo: 42000" min="0" name="bankTransferPrice" placeholder="Usar descuento general" required={false} step="0.01" type="number" />
          <ProductField defaultValue={initialValue("cashPrice", editing?.cashPriceInCents != null ? String(editing.cashPriceInCents / 100) : undefined)} label="Precio en efectivo" help="Se aplica en Gestión y al retirar, si está habilitado." example="Ejemplo: 40000" min="0" name="cashPrice" placeholder="Usar descuento general" required={false} step="0.01" type="number" />
        </div>
      </div>
      </FormSection>

      <FormSection title="3. Datos para el envío" help="Cargá las medidas del producto ya embalado. Se usan para calcular tarifas y validar qué transportistas pueden llevarlo.">
      <Tip title="Cómo medirlo">Indicá el peso real en kilogramos y las medidas exteriores del paquete en centímetros. Si el producto tiene variantes, más adelante podrás sobrescribir estos valores en cada variante.</Tip>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <ProductField defaultValue={initialValue("weightKg", editing?.weightInGrams ? String(editing.weightInGrams / 1000) : undefined)} label="Peso embalado (kg)" help="Incluí caja y protección." example="Ejemplo: 0,5" min="0.001" name="weightKg" placeholder="0.5" required={false} step="0.001" type="number" />
        <ProductField defaultValue={initialValue("lengthCm", editing?.lengthInMm ? String(editing.lengthInMm / 10) : undefined)} label="Largo (cm)" help="Lado más largo del paquete." example="Ejemplo: 30" min="0.1" name="lengthCm" placeholder="30" required={false} step="0.1" type="number" />
        <ProductField defaultValue={initialValue("widthCm", editing?.widthInMm ? String(editing.widthInMm / 10) : undefined)} label="Ancho (cm)" help="Medida exterior del paquete." example="Ejemplo: 20" min="0.1" name="widthCm" placeholder="20" required={false} step="0.1" type="number" />
        <ProductField defaultValue={initialValue("heightCm", editing?.heightInMm ? String(editing.heightInMm / 10) : undefined)} label="Alto (cm)" help="Medida exterior del paquete." example="Ejemplo: 10" min="0.1" name="heightCm" placeholder="10" required={false} step="0.1" type="number" />
      </div>
      </FormSection>

      <FormSection title="4. Fotos" help="La primera foto se usa como portada del producto. Elegí una foto para ajustar su encuadre.">
        <ProductPhotoGallery
          disabled={busy}
          missingFiles={missingFiles}
          onAddFiles={(files) => { if (formRef.current) onAddFiles(files, formRef.current); }}
          onAddUrl={(urls) => { if (formRef.current) onAddUrls(urls, formRef.current); }}
          onChange={(nextPhotos) => { if (formRef.current) onPhotosChange(nextPhotos, formRef.current); }}
          photos={photos}
        />
      </FormSection>

      <FormSection title="5. Publicación" help="Elegí si ya puede verse y si querés mostrarlo en lugares destacados.">
      {editing?.stockArchivedAt && !editing.active && <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">Este producto se ocultó después de 30 días sin stock. Cuando lo repongas, marcá Producto activo para volver a publicarlo.</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <ProductField defaultValue={initialValue("featuredOrder", String(editing?.featuredOrder ?? 0))} label="Orden entre destacados" help="Los números menores aparecen primero. 0 es la primera posición." example="Ejemplo: 0" min="0" name="featuredOrder" placeholder="0" type="number" />
        <label className="flex items-center justify-between rounded-xl border border-[#e6dfe8] bg-[#fdfcfe] px-4 py-3">
          <span><span className="text-sm font-semibold">Producto destacado</span><span className="mt-1 block text-xs text-[#807384]">Mostralo con mayor visibilidad.</span></span>
          <input className="accent-[#6E3482]" defaultChecked={initial ? initial.featured === "on" : (editing?.featured ?? false)} name="featured" type="checkbox" />
        </label>
      </div>
      <label className="flex items-center justify-between rounded-xl border border-[#e6dfe8] bg-[#fdfcfe] px-4 py-3">
        <span>
          <span className="block text-sm font-semibold">Producto activo</span>
          <span className="text-xs text-[#807384]">Si lo desactivás, queda guardado pero tus clientes no pueden verlo.</span>
        </span>
        <input className="h-5 w-5 accent-[#6E3482]" defaultChecked={initial ? initial.active === "on" : (editing?.active ?? true)} name="active" type="checkbox" />
      </label>
      </FormSection>
      </fieldset>
      {error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      <button className={`${styles.button} w-full`} disabled={busy || categorySaving} type="submit">
        {busy ? "Guardando…" : "Guardar producto"}
      </button>
    </form>
  );
}

function ProductField({ label, help, example, name, placeholder, defaultValue, type = "text", min, step, required = true }: { label: string; help: string; example: string; name: string; placeholder: string; defaultValue?: string; type?: string; min?: string; step?: string; required?: boolean }) {
  return (
    <GuidedField label={label} help={help} example={example}><input defaultValue={defaultValue} min={min} name={name} placeholder={placeholder} required={required} step={step} type={type} /></GuidedField>
  );
}

function FormSection({ title, help, children }: { title: string; help: string; children: React.ReactNode }) {
  return <section className="space-y-5 rounded-2xl border border-[#e6dfe8] bg-white p-5"><div><h3 className="text-sm font-semibold text-[#4b3a50]">{title}</h3><p className="mt-1 text-xs leading-5 text-[#807384]">{help}</p></div>{children}</section>;
}

function Summary({ label, value, help, alert = false }: { label: string; value: number; help: string; alert?: boolean }) {
  const Icon = alert ? TriangleAlert : value ? Eye : EyeOff;
  return <article className={styles.card}><div className="flex items-start justify-between gap-3"><div><p className="text-xs text-[#807384]">{label}</p><p className="mt-2 text-2xl font-semibold">{value}</p><p className="mt-2 text-xs leading-5 text-[#918495]">{help}</p></div><span className={`rounded-lg p-2 ${alert ? "bg-amber-50 text-amber-700" : "bg-[#f5eff8] text-[#6E3482]"}`}><Icon size={17} /></span></div></article>;
}

function Pagination({ page, totalPages, onChange }: { page: number; totalPages: number; onChange: (page: number) => void }) {
  if (totalPages <= 1) return null;
  const pages = Array.from(new Set([1, page - 1, page, page + 1, totalPages].filter((value) => value >= 1 && value <= totalPages))).sort((a, b) => a - b);
  return <nav aria-label="Paginación de productos" className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-[#807384]">Página {page} de {totalPages}</p><div className="flex items-center gap-1"><button aria-label="Página anterior" className="grid h-9 w-9 place-items-center rounded-lg border border-[#e6dfe8] disabled:opacity-40" disabled={page <= 1} onClick={() => onChange(page - 1)} type="button"><ChevronLeft size={16} /></button>{pages.map((value, index) => <span className="flex items-center" key={value}>{index > 0 && value - pages[index - 1] > 1 && <span className="px-1 text-[#918495]">…</span>}<button aria-current={value === page ? "page" : undefined} className={`h-9 min-w-9 rounded-lg px-2 text-sm font-semibold ${value === page ? "bg-[#6E3482] text-white" : "border border-[#e6dfe8]"}`} onClick={() => onChange(value)} type="button">{value}</button></span>)}<button aria-label="Página siguiente" className="grid h-9 w-9 place-items-center rounded-lg border border-[#e6dfe8] disabled:opacity-40" disabled={page >= totalPages} onClick={() => onChange(page + 1)} type="button"><ChevronRight size={16} /></button></div></nav>;
}

function ImportPreviewPanel({ preview }: { preview: ImportPreview }) {
  return <div className="mt-5 space-y-4"><div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><ImportMetric label="Filas" value={preview.totalRows} /><ImportMetric label="Nuevos" value={preview.creates} /><ImportMetric label="Actualizaciones" value={preview.updates} /><ImportMetric label="Lugares disponibles" value={preview.availableSlots} /></div>{preview.categoriesToCreate.length > 0 && <p className="rounded-xl bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-800"><strong>Categorías nuevas:</strong> {preview.categoriesToCreate.join(", ")}.</p>}{preview.errors.length > 0 ? <div className="max-h-48 overflow-y-auto rounded-xl border border-red-200 bg-red-50 p-4"><p className="text-sm font-semibold text-red-800">Corregí {preview.errors.length} error{preview.errors.length === 1 ? "" : "es"}</p><ul className="mt-2 space-y-1 text-xs text-red-700">{preview.errors.map((issue, index) => <li key={`${issue.row}-${issue.field}-${index}`}>{issue.row ? `Fila ${issue.row}` : "Archivo"} · {issue.field}: {issue.message}</li>)}</ul></div> : <div className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800"><strong>Archivo listo para importar.</strong> Ningún producto se guardó todavía.</div>}{preview.sample.length > 0 && <div className="overflow-x-auto rounded-xl border border-[#e6dfe8]"><table className="w-full min-w-[36rem] text-left text-xs"><thead className="bg-[#fbfafc] text-[#807384]"><tr><th className="px-3 py-2">Fila</th><th className="px-3 py-2">SKU</th><th className="px-3 py-2">Producto</th><th className="px-3 py-2">Precio</th><th className="px-3 py-2">Stock</th><th className="px-3 py-2">Acción</th></tr></thead><tbody className="divide-y divide-[#eee9ef]">{preview.sample.map((row) => <tr key={row.row}><td className="px-3 py-2">{row.row}</td><td className="px-3 py-2 font-medium">{row.sku}</td><td className="px-3 py-2">{row.name}</td><td className="px-3 py-2">{money.format(row.priceInCents / 100)}</td><td className="px-3 py-2">{row.stock}</td><td className="px-3 py-2">{row.action === "CREATE" ? "Crear" : "Actualizar"}</td></tr>)}</tbody></table></div>}</div>;
}

function ImportMetric({ label, value }: { label: string; value: number }) {
  return <div className="rounded-xl bg-[#fbfafc] p-3"><p className="text-xs text-[#918495]">{label}</p><p className="mt-1 text-xl font-semibold">{value}</p></div>;
}

function createSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
