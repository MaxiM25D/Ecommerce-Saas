"use client";

import { BarChart3, Minus, PackageOpen, Plus, Printer, ReceiptText, RotateCcw, Search, ShoppingCart, SlidersHorizontal, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiRequest } from "@/lib/api";
import { confirmAction } from "@/lib/confirm-action";
import { EmptyState, Tip, panelStyles as styles } from "./guided-panel";
import { PurchaseReceiptActions } from "./purchase-receipt-actions";
import type { Role } from "./types";

type Variant = { id: string; name: string; sku: string; priceInCents: number; bankTransferPriceInCents: number | null; cashPriceInCents: number | null; stock: number };
type CategoryOption = { id: string; name: string; parent: { name: string } | null };
type Product = { id: string; name: string; sku: string; priceInCents: number; bankTransferPriceInCents: number | null; cashPriceInCents: number | null; stock: number; images: string[]; category: CategoryOption | null; variants: Variant[] };
type CartLine = { key: string; productId: string; variantId: string | null; name: string; sku: string; priceInCents: number; bankTransferPriceInCents: number | null; cashPriceInCents: number | null; stock: number; quantity: number };
type Pricing = { bankTransferDiscountPercentage: number; cashDiscountPercentage: number; paymentDiscountsCombinableWithCoupons: boolean };
type CatalogFilter = "SUGGESTED" | "ALL" | string;
type CatalogResponse = { products: Product[]; categories: CategoryOption[]; pricing: Pricing; mode: "SUGGESTED" | "ALL"; pagination: { page: number; pageSize: number; total: number; totalPages: number; hasMore: boolean } };
type SalesChannel = "ONLINE" | "LOCAL";
type SalesFilter = "ALL" | SalesChannel;
type SaleListItem = { id: string; number: number; channel: SalesChannel; customerName: string; totalInCents: number; currency: string; paymentMethod: string; paymentStatus: string; stockStatus: string; status: string; createdAt: string; paidAt: string | null };
type Sale = SaleListItem & { customerPhone: string | null; subtotalInCents: number; discountInCents: number; paymentDiscountInCents: number; shippingInCents: number; soldBy: { firstName: string; lastName: string } | null; items: Array<{ id: string; productName: string; variantName: string | null; sku: string; quantity: number; subtotalInCents: number }> };
type Receipt = { sale: Sale; store: { name: string; logoUrl: string | null; contactEmail: string | null; whatsapp: string | null } };
type Movement = { id: string; type: string; quantityDelta: number; stockAfter: number; createdAt: string; product: { name: string; sku: string } | null; variant: { name: string; sku: string } | null };
type ChannelPayment = { channel: SalesChannel; paymentMethod: string; _count: number; _sum: { totalInCents: number | null } };
type Overview = {
  store: { name: string; currency: string };
  today: { sales: number; revenueInCents: number; channelBreakdown: ChannelPayment[] };
  recentSales: Array<SaleListItem & { _count: { items: number } }>;
  salesPagination: { page: number; total: number; totalPages: number };
  recentMovements: Movement[];
  lowStock: Array<{ id: string; name: string; sku: string; stock: number }>;
};
type Section = "sale" | "history" | "inventory" | "summary";

const money = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 });
const paymentLabels: Record<string, string> = { CASH: "Efectivo", CARD_EXTERNAL: "Tarjeta / posnet", BANK_TRANSFER: "Transferencia", MERCADO_PAGO: "Mercado Pago", MERCADO_PAGO_EXTERNAL: "Mercado Pago (externo)", OTHER: "Otro" };
const channelLabels = { ONLINE: "Online", LOCAL: "Local" };
const movementLabels: Record<string, string> = { LOCAL_SALE: "Venta local", LOCAL_SALE_CANCELLED: "Anulación", MANUAL_ADJUSTMENT: "Ajuste manual" };

function dayRange() { const from = new Date(); from.setHours(0, 0, 0, 0); const to = new Date(from); to.setDate(to.getDate() + 1); return `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`; }
function errorMessage(error: unknown) { return error instanceof ApiError ? error.message : "No pudimos completar la operación. Volvé a intentarlo."; }
function saleAmount(cents: number, currency: string) { return new Intl.NumberFormat("es-AR", { style: "currency", currency }).format(cents / 100); }
function saleStatus(sale: SaleListItem) {
  if (sale.status === "CANCELLED") return "Anulada";
  if (sale.paymentStatus === "REFUNDED") return "Reembolsada";
  return sale.paymentStatus === "APPROVED" ? "Cobrada" : "En revisión";
}
function pricedUnit(line: CartLine, paymentMethod: string, pricing: Pricing) { const explicit = paymentMethod === "CASH" ? line.cashPriceInCents : paymentMethod === "BANK_TRANSFER" ? line.bankTransferPriceInCents : null; const percentage = paymentMethod === "CASH" ? pricing.cashDiscountPercentage : paymentMethod === "BANK_TRANSFER" ? pricing.bankTransferDiscountPercentage : 0; return Math.min(line.priceInCents, explicit ?? Math.floor(line.priceInCents * (100 - percentage) / 100)); }

export function ManagementView({ role }: { role: Role }) {
  const canManage = role !== "STAFF";
  const [section, setSection] = useState<Section>("sale");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [salesFilter, setSalesFilter] = useState<SalesFilter>("ALL");
  const [salesPage, setSalesPage] = useState(1);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>("SUGGESTED");
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [catalogHasMore, setCatalogHasMore] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [pricing, setPricing] = useState<Pricing>({ bankTransferDiscountPercentage: 0, cashDiscountPercentage: 0, paymentDiscountsCombinableWithCoupons: true });
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [discountType, setDiscountType] = useState<"NONE" | "PERCENTAGE" | "FIXED">("NONE");
  const [discountValue, setDiscountValue] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const pendingOperationId = useRef<string | null>(null);

  const loadOverview = useCallback((signal?: AbortSignal) => apiRequest<Overview>(
    `/admin/management/overview?${dayRange()}&channel=${salesFilter}&page=${salesPage}`, { signal },
  ), [salesFilter, salesPage]);
  const refreshOverview = async () => setOverview(await loadOverview());
  const refreshProducts = useCallback(async (term: string, filter: CatalogFilter, page = 1, append = false) => {
    if (!append) setCatalogLoading(true);
    const params = new URLSearchParams({
      search: term,
      mode: filter === "SUGGESTED" && !term ? "SUGGESTED" : "ALL",
      page: String(page),
      pageSize: section === "inventory" ? "40" : "10",
    });
    if (filter !== "SUGGESTED" && filter !== "ALL") params.set("categoryId", filter);
    const catalog = await apiRequest<CatalogResponse>(`/admin/management/catalog?${params}`);
    setProducts((current) => append ? [...current, ...catalog.products] : catalog.products);
    setCategories(catalog.categories);
    setPricing(catalog.pricing);
    setCatalogPage(catalog.pagination.page);
    setCatalogTotal(catalog.pagination.total);
    setCatalogHasMore(catalog.pagination.hasMore);
    setCatalogLoading(false);
  }, [section]);
  useEffect(() => {
    const controller = new AbortController();
    void loadOverview(controller.signal).then((updated) => {
      if (!controller.signal.aborted) setOverview(updated);
    }).catch((caught) => {
      if (!controller.signal.aborted) setError(errorMessage(caught));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [loadOverview, section]);
  useEffect(() => {
    const activeFilter = section === "inventory" ? "ALL" : catalogFilter;
    const timer = window.setTimeout(() => void refreshProducts(search, activeFilter).catch((caught) => { setCatalogLoading(false); setError(errorMessage(caught)); }), 250);
    return () => window.clearTimeout(timer);
  }, [catalogFilter, refreshProducts, search, section]);

  const subtotal = useMemo(() => cart.reduce((sum, item) => sum + item.priceInCents * item.quantity, 0), [cart]);
  const paymentDiscount = useMemo(() => cart.reduce((sum, item) => sum + (item.priceInCents - pricedUnit(item, paymentMethod, pricing)) * item.quantity, 0), [cart, paymentMethod, pricing]);
  const pricedSubtotal = subtotal - paymentDiscount;
  const discount = discountType === "PERCENTAGE" ? Math.round(pricedSubtotal * Math.min(discountValue, 100) / 100) : discountType === "FIXED" ? Math.min(discountValue * 100, pricedSubtotal) : 0;
  function add(product: Product, variant?: Variant) { const item = variant ?? product; if (!item.stock) return; const key = `${product.id}:${variant?.id ?? ""}`; setCart((current) => { const found = current.find((line) => line.key === key); return found ? current.map((line) => line.key === key ? { ...line, quantity: Math.min(line.stock, line.quantity + 1) } : line) : [...current, { key, productId: product.id, variantId: variant?.id ?? null, name: `${product.name}${variant ? ` · ${variant.name}` : ""}`, sku: item.sku, priceInCents: item.priceInCents, bankTransferPriceInCents: item.bankTransferPriceInCents ?? product.bankTransferPriceInCents, cashPriceInCents: item.cashPriceInCents ?? product.cashPriceInCents, stock: item.stock, quantity: 1 }]; }); }
  function quantity(key: string, delta: number) { setCart((current) => current.map((line) => line.key === key ? { ...line, quantity: Math.max(1, Math.min(line.stock, line.quantity + delta)) } : line)); }

  async function submitSale(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!cart.length) return setError("Agregá al menos un producto a la venta.");
    const formElement = event.currentTarget;
    const form = new FormData(formElement); setBusy(true); setError(""); setNotice("");
    pendingOperationId.current ??= crypto.randomUUID();
    try {
      const result = await apiRequest<Receipt>("/admin/management/sales", { method: "POST", body: JSON.stringify({ operationId: pendingOperationId.current, items: cart.map(({ productId, variantId, quantity: amount }) => ({ productId, variantId, quantity: amount })), discount: { type: discountType, value: discountType === "FIXED" ? discountValue * 100 : discountValue }, paymentMethod: form.get("paymentMethod"), customer: { name: form.get("customerName"), email: form.get("customerEmail"), phone: form.get("customerPhone") }, notes: form.get("notes") }) });
      pendingOperationId.current = null; setReceipt(result); setCart([]); setDiscountType("NONE"); setDiscountValue(0); formElement.reset(); setNotice(`Venta #${result.sale.number} registrada. El stock ya fue descontado.`);
      void Promise.all([refreshOverview(), refreshProducts(search, catalogFilter)]).catch(() => setNotice(`Venta #${result.sale.number} registrada. Actualizá la página si el resumen no cambia.`));
    } catch (caught) { if (!(caught instanceof ApiError) || ![0, 408].includes(caught.status)) pendingOperationId.current = null; setError(errorMessage(caught)); } finally { setBusy(false); }
  }
  async function openReceipt(id: string) { try { setReceipt(await apiRequest<Receipt>(`/admin/management/sales/${id}`)); } catch (caught) { setError(errorMessage(caught)); } }
  async function cancelSale(id: string, number: number) { if (!(await confirmAction({ title: `¿Anular la venta #${number}?`, description: "El stock se repondrá. Si ya cobraste, devolvé el dinero por el mismo medio: InfinityShop no puede revertir efectivo, posnet o aplicaciones externas.", confirmLabel: "Anular y reponer stock", tone: "danger" }))) return; setBusy(true); try { await apiRequest(`/admin/management/sales/${id}/cancel`, { method: "POST" }); setNotice(`Venta #${number} anulada y stock repuesto.`); await Promise.all([refreshOverview(), refreshProducts(search, catalogFilter)]); } catch (caught) { setError(errorMessage(caught)); } finally { setBusy(false); } }

  if (loading) return <div className="grid animate-pulse gap-4 md:grid-cols-3"><div className="h-40 rounded-2xl bg-[#eee9ef] md:col-span-2"/><div className="h-40 rounded-2xl bg-[#eee9ef]"/></div>;
  const tabs = [{ id: "sale", label: "Nueva venta", icon: ShoppingCart }, { id: "history", label: "Historial", icon: ReceiptText }, { id: "inventory", label: "Inventario", icon: SlidersHorizontal }, { id: "summary", label: "Resumen diario", icon: BarChart3 }] as const;
  return <div className={`${styles.surface} mx-auto max-w-7xl space-y-6`}><header><p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#6E3482]">Gestión</p><h2 className="mt-2 text-2xl font-semibold">Ventas del local y stock</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-[#807384]">Registrá ventas presenciales sin duplicar tareas. Cada operación descuenta el stock compartido con tu tienda online.</p></header>
    <nav className="flex gap-2 overflow-x-auto rounded-2xl border border-[#e6dfe8] bg-white p-2" aria-label="Secciones de gestión">{tabs.map((tab) => <button key={tab.id} type="button" onClick={() => setSection(tab.id)} className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold ${section === tab.id ? "bg-[#49225B] text-white" : "text-[#6f6273] hover:bg-[#f8f4fa]"}`}><tab.icon size={16}/>{tab.label}</button>)}</nav>
    {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}{notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div>}
    {section === "sale" && <form className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]" onSubmit={submitSale}><ProductPicker categories={categories} filter={catalogFilter} hasMore={catalogHasMore} loading={catalogLoading} onAdd={add} onFilter={(filter) => { setCatalogFilter(filter); setSearch(""); }} onLoadMore={() => void refreshProducts(search, catalogFilter, catalogPage + 1, true).catch((caught) => setError(errorMessage(caught)))} onSearch={setSearch} products={products} search={search} total={catalogTotal} />
      <aside className="space-y-4 xl:sticky xl:top-6"><section className={styles.card}><h3 className="font-semibold">2. Revisá y cobrá</h3>{!cart.length ? <div className="mt-4"><EmptyState title="La venta está vacía">Agregá productos para calcular el total.</EmptyState></div> : <div className="mt-4 divide-y divide-[#eee9ef]">{cart.map((line) => { const unit = pricedUnit(line, paymentMethod, pricing); return <div className="py-3" key={line.key}><div className="flex justify-between gap-2"><div><p className="text-sm font-semibold">{line.name}</p><p className="text-xs text-[#918495]">{line.sku} · {unit < line.priceInCents && <span className="mr-1 line-through">{money.format(line.priceInCents / 100)}</span>}{money.format(unit / 100)}</p></div><button type="button" onClick={() => setCart((items) => items.filter((item) => item.key !== line.key))} aria-label={`Quitar ${line.name}`} className="text-red-600"><Trash2 size={15}/></button></div><div className="mt-2 flex items-center justify-between"><div className="flex items-center rounded-lg border border-[#e1d9e4]"><button type="button" className="p-2" onClick={() => quantity(line.key, -1)}><Minus size={13}/></button><span className="min-w-8 text-center text-xs font-semibold">{line.quantity}</span><button type="button" className="p-2" onClick={() => quantity(line.key, 1)}><Plus size={13}/></button></div><strong className="text-sm">{money.format(unit * line.quantity / 100)}</strong></div></div>; })}</div>}
        <div className="mt-4 grid grid-cols-[1fr_7rem] gap-2"><select value={discountType} onChange={(event) => { setDiscountType(event.target.value as typeof discountType); setDiscountValue(0); }} className="rounded-xl border border-[#e1d9e4] bg-white px-3 py-2.5 text-sm"><option value="NONE">Sin descuento</option><option value="PERCENTAGE">Descuento %</option><option value="FIXED">Descuento $</option></select><input aria-label="Valor del descuento" disabled={discountType === "NONE"} type="number" min="0" max={discountType === "PERCENTAGE" ? 100 : undefined} value={discountValue} onChange={(event) => setDiscountValue(Number(event.target.value))} className="rounded-xl border border-[#e1d9e4] px-3 text-sm disabled:bg-stone-100"/></div><div className="mt-4 space-y-2 border-t border-[#eee9ef] pt-4 text-sm"><p className="flex justify-between text-[#807384]"><span>Precio de lista</span><span>{money.format(subtotal / 100)}</span></p>{paymentDiscount > 0 && <p className="flex justify-between text-emerald-700"><span>Beneficio por medio de pago</span><span>− {money.format(paymentDiscount / 100)}</span></p>}{discount > 0 && <p className="flex justify-between text-emerald-700"><span>Descuento adicional</span><span>− {money.format(discount / 100)}</span></p>}<p className="flex justify-between text-lg font-bold"><span>Total</span><span>{money.format((pricedSubtotal - discount) / 100)}</span></p></div><label className="mt-4 block text-xs font-semibold">Medio de pago<select name="paymentMethod" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)} className="mt-2 w-full rounded-xl border border-[#e1d9e4] bg-white px-3 py-3 text-sm"><option value="CASH">Efectivo</option><option value="CARD_EXTERNAL">Tarjeta / posnet</option><option value="MERCADO_PAGO_EXTERNAL">Mercado Pago</option><option value="BANK_TRANSFER">Transferencia</option><option value="OTHER">Otro</option></select></label></section>
        <section className={styles.card}><h3 className="text-sm font-semibold">Cliente (opcional)</h3><p className="mt-1 text-xs text-[#807384]">Vacío se registra como Consumidor final.</p><div className="mt-4 space-y-3"><Input name="customerName" placeholder="Nombre y apellido"/><Input name="customerEmail" placeholder="Email" type="email"/><Input name="customerPhone" placeholder="Teléfono"/><textarea name="notes" maxLength={500} rows={2} className="w-full resize-none rounded-xl border border-[#e1d9e4] px-3 py-2.5 text-sm" placeholder="Nota interna (opcional)"/></div><button disabled={busy || !cart.length} className={`${styles.button} mt-4 w-full justify-center disabled:opacity-50`}>{busy ? "Registrando…" : `Registrar venta · ${money.format((pricedSubtotal - discount) / 100)}`}</button><p className="mt-3 text-center text-[11px] leading-5 text-[#918495]">InfinityShop registra el cobro; no procesa dinero de medios externos.</p></section></aside></form>}
    {section === "history" && <History overview={overview} channel={salesFilter} canManage={canManage} busy={busy} onReceipt={openReceipt} onCancel={cancelSale} onChangePage={setSalesPage} onChangeChannel={(channel) => { setSalesFilter(channel); setSalesPage(1); }}/>}
    {section === "inventory" && <div className="space-y-4">{canManage && <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#dccfe2] bg-[#fbf8fc] px-5 py-4"><div><p className="text-sm font-semibold">¿Tenés una planilla con productos o stock?</p><p className="mt-1 text-xs text-[#807384]">Usá la importación CSV/XLSX existente para actualizar muchos registros juntos.</p></div><a href="/admin?tab=products" className="rounded-xl bg-white px-4 py-2.5 text-xs font-semibold text-[#6E3482] shadow-sm">Ir a importar archivo</a></div>}<Inventory products={products} movements={overview?.recentMovements ?? []} canManage={canManage} search={search} onSearch={setSearch} afterChange={async () => { await Promise.all([refreshOverview(), refreshProducts(search, "ALL")]); setNotice("Stock actualizado y movimiento registrado."); }}/></div>}
    {section === "summary" && <Summary overview={overview}/>} {receipt && <ReceiptModal receipt={receipt} onClose={() => setReceipt(null)}/>}</div>;
}

function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) { return <label className="flex w-full items-center gap-2 rounded-xl border border-[#e1d9e4] px-3 sm:w-72"><Search size={16} className="text-[#918495]"/><span className="sr-only">Buscar producto</span><input value={value} onChange={(event) => onChange(event.target.value)} className="w-full bg-transparent py-2.5 text-sm outline-none" placeholder="Nombre o SKU"/></label>; }
function ProductPicker({ categories, filter, hasMore, loading, onAdd, onFilter, onLoadMore, onSearch, products, search, total }: { categories: CategoryOption[]; filter: CatalogFilter; hasMore: boolean; loading: boolean; onAdd: (product: Product, variant?: Variant) => void; onFilter: (filter: CatalogFilter) => void; onLoadMore: () => void; onSearch: (value: string) => void; products: Product[]; search: string; total: number }) {
  const cards = products.flatMap<{ key: string; product: Product; variant?: Variant }>((product) => product.variants.length
    ? product.variants.map((variant) => ({ key: variant.id, product, variant }))
    : [{ key: product.id, product, variant: undefined }]);
  return <section className={styles.card}>
    <div><h3 className="font-semibold">1. Elegí los productos</h3><p className="mt-1 text-xs text-[#807384]">Encontralos visualmente o buscá por nombre, SKU, marca o categoría.</p></div>
    <label className="mt-5 flex w-full items-center gap-3 rounded-xl border border-[#e1d9e4] bg-white px-4 shadow-sm focus-within:border-[#9c64ad] focus-within:ring-2 focus-within:ring-[#eadcf0]"><Search size={17} className="shrink-0 text-[#918495]"/><span className="sr-only">Buscar productos para vender</span><input value={search} onChange={(event) => onSearch(event.target.value)} className="w-full bg-transparent py-3 text-sm outline-none" placeholder="Buscar producto, variante, SKU o categoría"/>{search && <button aria-label="Limpiar búsqueda" className="text-xs font-semibold text-[#6E3482]" onClick={() => onSearch("")} type="button">Limpiar</button>}</label>
    <div className="mt-4 flex gap-2 overflow-x-auto pb-1" aria-label="Filtrar productos">
      <FilterChip active={filter === "SUGGESTED"} icon={<Sparkles size={13}/>} label="Sugeridos" onClick={() => onFilter("SUGGESTED")}/>
      <FilterChip active={filter === "ALL"} label="Todos" onClick={() => onFilter("ALL")}/>
      {categories.map((category) => <FilterChip active={filter === category.id} key={category.id} label={category.parent ? `${category.parent.name} › ${category.name}` : category.name} onClick={() => onFilter(category.id)}/>) }
    </div>
    <div className="mt-4 flex items-center justify-between gap-3 text-xs text-[#807384]"><p>{search ? `${total} resultado${total === 1 ? "" : "s"}` : filter === "SUGGESTED" ? "Más vendidos y ventas recientes" : `${total} producto${total === 1 ? "" : "s"}`}</p>{filter === "SUGGESTED" && !search && <span className="rounded-full bg-[#f5eff8] px-2.5 py-1 font-semibold text-[#6E3482]">Selección automática</span>}</div>
    {loading ? <div className="mt-4 grid grid-cols-2 gap-2.5 md:grid-cols-3">{Array.from({ length: 6 }, (_, index) => <div className="h-40 animate-pulse rounded-xl bg-[#eee9ef]" key={index}/>)}</div> : cards.length ? <div className="mt-4 grid grid-cols-2 gap-2.5 md:grid-cols-3">{cards.map(({ key, product, variant }) => <ProductButton key={key} product={product} variant={variant} onAdd={onAdd}/>)}</div> : <div className="mt-5"><EmptyState title="No encontramos productos">Probá con otra búsqueda o categoría.</EmptyState></div>}
    {hasMore && !loading && <div className="mt-6 text-center"><button className="rounded-xl border border-[#d9cfe0] bg-white px-5 py-2.5 text-sm font-semibold text-[#6E3482] transition hover:bg-[#fbf8fc]" onClick={onLoadMore} type="button">Mostrar más productos</button></div>}
  </section>;
}
function FilterChip({ active, icon, label, onClick }: { active: boolean; icon?: React.ReactNode; label: string; onClick: () => void }) { return <button aria-pressed={active} className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition ${active ? "border-[#6E3482] bg-[#6E3482] text-white shadow-sm" : "border-[#e1d9e4] bg-white text-[#66586a] hover:border-[#b98cca] hover:bg-[#fbf8fc]"}`} onClick={onClick} type="button">{icon}{label}</button>; }
function Input({ name, placeholder, type = "text" }: { name: string; placeholder: string; type?: string }) { return <input name={name} type={type} maxLength={180} className="w-full rounded-xl border border-[#e1d9e4] px-3 py-2.5 text-sm" placeholder={placeholder}/>; }
function ProductButton({ product, variant, onAdd }: { product: Product; variant?: Variant; onAdd: (product: Product, variant?: Variant) => void }) { const item = variant ?? product; const image = product.images[0]; return <button aria-label={`Agregar ${product.name}${variant ? `, ${variant.name}` : ""}`} disabled={item.stock <= 0} type="button" onClick={() => onAdd(product, variant)} className="group min-w-0 overflow-hidden rounded-xl border border-[#e8e1ea] bg-white text-left shadow-sm transition hover:-translate-y-0.5 hover:border-[#b98cca] hover:shadow-md disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0"><div className="relative aspect-[16/9] overflow-hidden bg-[#f5f0f6]">{image ? <div className="h-full w-full bg-cover bg-center transition duration-300 group-hover:scale-[1.03]" style={{ backgroundImage: `url(${image})` }}/> : <div className="grid h-full place-items-center text-[#b7a8bb]"><PackageOpen size={27}/></div>}<span className={`absolute right-1.5 top-1.5 rounded-full px-2 py-0.5 text-[9px] font-bold shadow-sm ${item.stock > 5 ? "bg-white/95 text-emerald-700" : item.stock > 0 ? "bg-amber-50 text-amber-800" : "bg-red-50 text-red-700"}`}>{item.stock > 0 ? `${item.stock} un.` : "Sin stock"}</span></div><div className="p-2.5"><p className="truncate text-xs font-semibold text-[#302433] sm:text-sm">{product.name}</p>{variant && <p className="mt-0.5 truncate text-[10px] font-medium text-[#6E3482] sm:text-xs">{variant.name}</p>}<p className="mt-1 truncate text-[9px] text-[#918495] sm:text-[10px]">{product.category?.name ?? "Sin categoría"} · {item.sku}</p><div className="mt-2 flex items-center justify-between gap-1.5"><strong className="truncate text-xs text-[#302433] sm:text-sm">{money.format(item.priceInCents / 100)}</strong><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#f3eaf6] text-[#6E3482] transition group-hover:bg-[#6E3482] group-hover:text-white"><Plus size={14}/></span></div></div></button>; }

function History({ overview, channel, canManage, busy, onReceipt, onCancel, onChangePage, onChangeChannel }: {
  overview: Overview | null;
  channel: SalesFilter;
  canManage: boolean;
  busy: boolean;
  onReceipt: (id: string) => void;
  onCancel: (id: string, number: number) => void;
  onChangePage: (page: number) => void;
  onChangeChannel: (channel: SalesFilter) => void;
}) {
  const pagination = overview?.salesPagination;
  return (
    <section className="overflow-hidden rounded-[1.5rem] border border-[#e6dfe8] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eee9ef] px-6 py-5">
        <h3 className="font-semibold">Historial de ventas</h3>
        <select aria-label="Canal de venta" className="rounded-lg border border-[#e6dfe8] bg-white px-3 py-2 text-sm" onChange={(event) => onChangeChannel(event.target.value as SalesFilter)} value={channel}>
          <option value="ALL">Todos los canales</option>
          <option value="ONLINE">Online</option>
          <option value="LOCAL">Local</option>
        </select>
      </div>
      {!overview?.recentSales.length ? (
        <div className="p-6"><EmptyState title="Todavía no hay ventas en este historial">Las operaciones aparecen al confirmar el cobro.</EmptyState></div>
      ) : (
        <div className="divide-y divide-[#eee9ef]">
          {overview.recentSales.map((sale) => {
            const status = saleStatus(sale);
            return (
              <article key={sale.id} className="flex flex-col justify-between gap-4 px-6 py-4 sm:flex-row sm:items-center">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <strong>#{sale.number}</strong>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${sale.channel === "ONLINE" ? "bg-sky-50 text-sky-800" : "bg-[#f4edf7] text-[#6E3482]"}`}>{channelLabels[sale.channel]}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${status === "Cobrada" ? "bg-emerald-50 text-emerald-800" : "bg-stone-100 text-stone-700"}`}>{status}</span>
                  </div>
                  <p className="mt-1 text-sm">{sale.customerName} · {sale._count.items} ítems · {paymentLabels[sale.paymentMethod]}</p>
                  <p className="mt-1 text-xs text-[#807384]">{new Date(sale.paidAt ?? sale.createdAt).toLocaleString("es-AR")}</p>
                </div>
                <div className="flex items-center gap-3">
                  <strong>{saleAmount(sale.totalInCents, sale.currency)}</strong>
                  <button aria-label={`Ver comprobante de la venta #${sale.number}`} className="rounded-lg border border-[#ddd3e1] p-2 text-[#6E3482]" onClick={() => onReceipt(sale.id)} title="Ver comprobante" type="button"><ReceiptText size={16} /></button>
                  {canManage && sale.channel === "LOCAL" && sale.status !== "CANCELLED" && (
                    <button aria-label={`Anular venta #${sale.number}`} className="rounded-lg border border-red-200 p-2 text-red-600" disabled={busy} onClick={() => onCancel(sale.id, sale.number)} title="Anular venta" type="button"><RotateCcw size={16} /></button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {pagination && pagination.totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#eee9ef] px-6 py-4 text-sm">
          <span>Página {pagination.page} de {pagination.totalPages}</span>
          <div className="flex gap-2">
            <button className="rounded-lg border border-[#e6dfe8] px-3 py-2 disabled:opacity-40" disabled={pagination.page <= 1} onClick={() => onChangePage(pagination.page - 1)} type="button">Anterior</button>
            <button className="rounded-lg border border-[#e6dfe8] px-3 py-2 disabled:opacity-40" disabled={pagination.page >= pagination.totalPages} onClick={() => onChangePage(pagination.page + 1)} type="button">Siguiente</button>
          </div>
        </div>
      )}
    </section>
  );
}

function Inventory({ products, movements, canManage, search, onSearch, afterChange }: { products: Product[]; movements: Movement[]; canManage: boolean; search: string; onSearch: (value: string) => void; afterChange: () => Promise<void> }) { const [editing, setEditing] = useState<{ product: Product; variant?: Variant } | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState(""); async function submit(event: React.FormEvent<HTMLFormElement>) { event.preventDefault(); if (!editing) return; const form = new FormData(event.currentTarget); setBusy(true); try { await apiRequest("/admin/management/stock-adjustments", { method: "POST", body: JSON.stringify({ productId: editing.product.id, variantId: editing.variant?.id, newStock: form.get("stock"), note: form.get("note") }) }); setEditing(null); await afterChange(); } catch (caught) { setError(errorMessage(caught)); } finally { setBusy(false); } } const rows: Array<{ product: Product; variant?: Variant }> = products.flatMap((product) => product.variants.length ? product.variants.map((variant) => ({ product, variant })) : [{ product }]); return <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]"><section className={styles.card}><div className="flex flex-wrap items-end justify-between gap-3"><div><h3 className="font-semibold">Inventario unificado</h3><p className="mt-1 text-xs text-[#807384]">El mismo stock alimenta el local y la tienda online.</p></div><SearchBox value={search} onChange={onSearch}/></div><div className="mt-5 divide-y divide-[#eee9ef]">{rows.map(({ product, variant }) => <div key={variant?.id ?? product.id} className="flex items-center justify-between gap-3 py-3"><div><p className="text-sm font-semibold">{product.name}{variant ? ` · ${variant.name}` : ""}</p><p className="text-xs text-[#918495]">{(variant ?? product).sku}</p></div><div className="flex items-center gap-3"><strong className={(variant ?? product).stock <= 5 ? "text-amber-700" : ""}>{(variant ?? product).stock} un.</strong>{canManage && <button type="button" onClick={() => setEditing({ product, variant })} className="text-xs font-semibold text-[#6E3482]">Ajustar</button>}</div></div>)}</div></section><aside className={styles.card}><h3 className="font-semibold">Últimos movimientos</h3><div className="mt-4 divide-y divide-[#eee9ef]">{movements.map((item) => <div key={item.id} className="py-3"><div className="flex justify-between gap-2 text-sm"><strong>{item.product?.name}{item.variant ? ` · ${item.variant.name}` : ""}</strong><span className={item.quantityDelta > 0 ? "text-emerald-700" : "text-red-600"}>{item.quantityDelta > 0 ? "+" : ""}{item.quantityDelta}</span></div><p className="mt-1 text-xs text-[#918495]">{movementLabels[item.type]} · saldo {item.stockAfter}</p></div>)}</div></aside>{editing && <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"><form onSubmit={submit} className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"><h3 className="text-lg font-semibold">Ajustar stock</h3><p className="mt-1 text-sm text-[#807384]">{editing.product.name}{editing.variant ? ` · ${editing.variant.name}` : ""}</p>{error && <p className="mt-3 text-sm text-red-700">{error}</p>}<label className="mt-5 block text-xs font-semibold">Nuevo stock<input autoFocus required name="stock" type="number" min="0" defaultValue={(editing.variant ?? editing.product).stock} className="mt-2 w-full rounded-xl border border-[#e1d9e4] px-3 py-3 text-sm"/></label><label className="mt-4 block text-xs font-semibold">Motivo<input required minLength={3} name="note" placeholder="Ej.: recuento físico" className="mt-2 w-full rounded-xl border border-[#e1d9e4] px-3 py-3 text-sm"/></label><div className="mt-6 flex justify-end gap-2"><button type="button" onClick={() => setEditing(null)} className="rounded-xl border border-[#ddd3e1] px-4 py-2.5 text-sm font-semibold">Cancelar</button><button disabled={busy} className={styles.button}>{busy ? "Guardando…" : "Guardar ajuste"}</button></div></form></div>}</div>; }

function Summary({ overview }: { overview: Overview | null }) {
  const sales = overview?.today.sales ?? 0;
  const revenue = overview?.today.revenueInCents ?? 0;
  const currency = overview?.store.currency ?? "ARS";
  const channels = Object.entries(channelLabels) as Array<[SalesChannel, string]>;
  return (
    <div className="space-y-6">
      <section className="grid gap-4 sm:grid-cols-3">
        <Metric label="Ventas cobradas hoy" value={String(sales)} note="Online y local" />
        <Metric label="Ingresos registrados" value={saleAmount(revenue, currency)} note="Todos los medios" />
        <Metric label="Ticket promedio" value={saleAmount(sales ? revenue / sales : 0, currency)} note="Online y local" />
      </section>
      <div className="grid gap-6 lg:grid-cols-2">
        {channels.map(([channel, label]) => {
          const rows = overview?.today.channelBreakdown?.filter((row) => row.channel === channel) ?? [];
          const count = rows.reduce((sum, row) => sum + row._count, 0);
          const total = rows.reduce((sum, row) => sum + (row._sum.totalInCents ?? 0), 0);
          return (
            <section className={styles.card} key={channel}>
              <div className="flex items-start justify-between gap-3">
                <div><h3 className="font-semibold">Ventas {label.toLowerCase()}</h3><p className="mt-1 text-xs text-[#807384]">{count} {count === 1 ? "venta cobrada" : "ventas cobradas"}</p></div>
                <strong>{saleAmount(total, currency)}</strong>
              </div>
              {rows.length > 0 && <div className="mt-4 space-y-3">{rows.map((row) => (
                <div className="flex justify-between gap-3 border-t border-[#eee9ef] pt-3 text-sm" key={row.paymentMethod}>
                  <span>{paymentLabels[row.paymentMethod]} · {row._count}</span>
                  <strong>{saleAmount(row._sum.totalInCents ?? 0, currency)}</strong>
                </div>
              ))}</div>}
            </section>
          );
        })}
        <section className={styles.card}>
          <h3 className="font-semibold">Stock bajo</h3>
          <p className="mt-1 text-xs text-[#807384]">Productos simples con 5 unidades o menos.</p>
          <div className="mt-4 space-y-3">{overview?.lowStock.map((item) => <div className="flex justify-between text-sm" key={item.id}><span>{item.name} <small className="text-[#918495]">{item.sku}</small></span><strong className="text-amber-700">{item.stock}</strong></div>)}</div>
        </section>
      </div>
      <Tip title="Alcance de este resumen">Es un control operativo, no un cierre contable ni fiscal. InfinityGestión podrá sumar caja, compras, proveedores y reportes avanzados.</Tip>
    </div>
  );
}
function Metric({ label, value, note }: { label: string; value: string; note: string }) { return <article className={styles.card}><p className="text-xs font-semibold text-[#807384]">{label}</p><p className="mt-3 text-3xl font-bold">{value}</p><p className="mt-1 text-xs text-[#918495]">{note}</p></article>; }
function ReceiptModal({ receipt, onClose }: { receipt: Receipt; onClose: () => void }) {
  const { sale, store } = receipt;
  const amount = (cents: number) => saleAmount(cents, sale.currency);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/45 p-4 print:block print:bg-white print:p-0">
      <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl print:shadow-none">
        <div className="flex justify-end gap-2 print:hidden">
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-2 rounded-xl bg-[#49225B] px-4 py-2.5 text-sm font-semibold text-white"><Printer size={16} /> Imprimir</button>
          <button type="button" onClick={onClose} className="rounded-xl border border-[#ddd3e1] px-4 py-2.5 text-sm font-semibold">Cerrar</button>
        </div>
        <article className="management-receipt mx-auto mt-5 w-full bg-white font-mono text-[12px] text-black print:mt-0">
          <div className="border-b border-dashed border-black pb-4 text-center">
            <h2 className="font-sans text-xl font-bold">{store.name}</h2>
            <p className="mt-2 font-bold uppercase">Comprobante de compra</p>
            <p>NO VÁLIDO COMO FACTURA</p>
          </div>
          <div className="space-y-1 border-b border-dashed border-black py-4">
            <p>Venta #{sale.number} · {channelLabels[sale.channel]}</p>
            <p>{new Date(sale.paidAt ?? sale.createdAt).toLocaleString("es-AR")}</p>
            {sale.soldBy && <p>Atendió: {sale.soldBy.firstName} {sale.soldBy.lastName}</p>}
            <p>Cliente: {sale.customerName}</p>
            <p>Pago: {paymentLabels[sale.paymentMethod]}</p>
            <p>Estado: {saleStatus(sale)}</p>
          </div>
          <div className="space-y-3 border-b border-dashed border-black py-4">
            {sale.items.map((item) => <div key={item.id}><p>{item.quantity} × {item.productName}{item.variantName ? ` · ${item.variantName}` : ""}</p><p className="flex justify-between"><span>{item.sku}</span><strong>{amount(item.subtotalInCents)}</strong></p></div>)}
          </div>
          <div className="space-y-1 py-4">
            <p className="flex justify-between"><span>Precio de lista</span><span>{amount(sale.subtotalInCents)}</span></p>
            {sale.paymentDiscountInCents > 0 && <p className="flex justify-between"><span>Beneficio por pago</span><span>{amount(-sale.paymentDiscountInCents)}</span></p>}
            {sale.discountInCents > 0 && <p className="flex justify-between"><span>Descuento adicional</span><span>{amount(-sale.discountInCents)}</span></p>}
            {sale.shippingInCents > 0 && <p className="flex justify-between"><span>Envío</span><span>{amount(sale.shippingInCents)}</span></p>}
            <p className="flex justify-between text-base font-bold"><span>TOTAL</span><span>{amount(sale.totalInCents)}</span></p>
          </div>
          <div className="border-t border-dashed border-black pt-4 text-center">
            <p>Gracias por tu compra</p>
            {store.contactEmail && <p>{store.contactEmail}</p>}
            {store.whatsapp && <p>WhatsApp: {store.whatsapp}</p>}
          </div>
        </article>
        <div className="mt-4 border-t border-[#eee9ef] pt-4 print:hidden">
          <PurchaseReceiptActions order={sale} />
        </div>
      </div>
    </div>
  );
}
