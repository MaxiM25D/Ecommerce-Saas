"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  ArrowRight,
  ArrowUpRight,
  Mail,
  Menu,
  MessageCircle,
  Minus,
  Plus,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import { useState, type CSSProperties } from "react";

import { ProductImage } from "@/components/product-photo";
import { CartProvider, useCart } from "./cart-context";
import { promotionUnitPrice, storewideDiscountPercentage } from "./payment-pricing";
import { SocialIcon } from "./social-icon";
import type { PublicStore } from "./types";

const formatMoney = (amount: number, currency: string) =>
  new Intl.NumberFormat("es-AR", { style: "currency", currency }).format(
    amount / 100,
  );

function readableTextColor(hexColor: string) {
  const match = /^#([0-9A-F]{2})([0-9A-F]{2})([0-9A-F]{2})$/i.exec(hexColor);
  if (!match) return "#FFFFFF";
  const [red, green, blue] = match.slice(1).map((channel) => Number.parseInt(channel, 16));
  const luminance = (red * 299 + green * 587 + blue * 114) / 1000;
  return luminance > 155 ? "#171417" : "#FFFFFF";
}

function relativeLuminance(hexColor: string) {
  const match = /^#([0-9A-F]{2})([0-9A-F]{2})([0-9A-F]{2})$/i.exec(hexColor);
  if (!match) return 0;
  const [red, green, blue] = match.slice(1).map((channel) => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function StorefrontShell({
  store,
  children,
}: {
  store: PublicStore;
  children: React.ReactNode;
}) {
  return (
    <CartProvider storeSlug={store.slug}>
      <StorefrontChrome store={store}>{children}</StorefrontChrome>
    </CartProvider>
  );
}

function StorefrontChrome({
  store,
  children,
}: {
  store: PublicStore;
  children: React.ReactNode;
}) {
  const [cartOpen, setCartOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { itemCount } = useCart();
  const pathname = usePathname();
  const primaryColor = store.settings?.primaryColor ?? "#9A6B43";
  const secondaryColor = store.settings?.secondaryColor ?? "#292524";
  const secondaryForeground = readableTextColor(secondaryColor);
  const secondaryLuminance = relativeLuminance(secondaryColor);
  // Use the stronger contrast on the accent itself and a darker tint on light page surfaces.
  const promotionForeground = secondaryLuminance > 0.179 ? "#000000" : "#ffffff";
  const promotionPriceColor = secondaryLuminance > 0.17
    ? "color-mix(in srgb, var(--store-secondary) 44%, black)"
    : "var(--store-secondary)";
  const promotionPercentage = storewideDiscountPercentage(store.settings);
  const promotionName = store.settings?.storewideDiscountName || "Promoción general";
  const radius =
    store.settings?.borderRadius === "SOFT"
      ? "1.75rem"
      : store.settings?.borderRadius === "SQUARE"
        ? "0.25rem"
        : "1rem";
  const fontFamily =
    store.settings?.fontFamily === "SERIF"
      ? "Georgia, serif"
      : store.settings?.fontFamily === "MODERN"
        ? "Arial, sans-serif"
        : "inherit";
  const whatsappDigits = store.settings?.whatsapp?.replace(/\D/g, "") ?? "";
  const helpContext = pathname.includes("/checkout")
    ? "necesito ayuda para completar mi compra"
    : pathname.includes("/pedido") || pathname.includes("/mis-pedidos")
      ? "necesito ayuda con mi pedido"
      : pathname.includes("/producto/")
        ? "quiero consultar por un producto"
        : "quisiera hacer una consulta";
  const whatsappUrl = whatsappDigits
    ? `https://wa.me/${whatsappDigits}?text=${encodeURIComponent(`Hola ${store.name}, ${helpContext}.`)}`
    : "";
  const socialLinks = ([
    { label: "Instagram", icon: "instagram", url: store.settings?.instagramUrl },
    { label: "Facebook", icon: "facebook", url: store.settings?.facebookUrl },
    { label: "TikTok", icon: "tiktok", url: store.settings?.tiktokUrl },
    { label: "X", icon: "x", url: store.settings?.xUrl },
    { label: "YouTube", icon: "youtube", url: store.settings?.youtubeUrl },
  ] as const).filter((social): social is typeof social & { url: string } => Boolean(social.url));

  return (
    <div
      className="flex min-h-screen flex-col bg-[#fcfbfa] text-[#171417]"
      style={
        {
          "--store-color": primaryColor,
          "--store-secondary": secondaryColor,
          "--store-secondary-foreground": secondaryForeground,
          "--store-secondary-muted": `color-mix(in srgb, ${secondaryForeground} 68%, transparent)`,
          "--store-secondary-border": `color-mix(in srgb, ${secondaryColor} 28%, transparent)`,
          "--store-secondary-soft": `color-mix(in srgb, ${secondaryColor} 10%, white)`,
          "--store-secondary-soft-strong": `color-mix(in srgb, ${secondaryColor} 18%, white)`,
          "--store-radius": radius,
          "--store-promotion-bar-offset": promotionPercentage > 0 ? "3rem" : "0px",
          "--store-promotion-foreground": promotionForeground,
          "--store-promotion-price": promotionPriceColor,
          fontFamily,
        } as CSSProperties
      }
    >
      {store.settings?.announcement && (
        <div
          className="px-4 py-2 text-center text-xs font-semibold"
          style={{ backgroundColor: secondaryColor, color: secondaryForeground }}
        >
          {store.settings.announcement}
        </div>
      )}
      <header className="sticky top-0 z-30 border-b border-black/[0.06] bg-white/90 backdrop-blur-xl">
        {promotionPercentage > 0 && (
          <Link
            className="group flex h-12 items-center justify-center gap-2.5 bg-[var(--store-secondary)] px-4 text-[var(--store-promotion-foreground)] focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-current sm:gap-3.5"
            href={`/tienda/${store.slug}/productos`}
            onClick={() => setMenuOpen(false)}
            title={promotionName}
          >
            <span className="shrink-0 rounded-full bg-[var(--store-promotion-foreground)] px-2.5 py-1 text-xs font-extrabold tabular-nums text-[var(--store-secondary)] sm:px-3 sm:text-sm">
              <span className="sr-only">Descuento del </span>{promotionPercentage}%
            </span>
            <span className="line-clamp-2 min-w-0 text-sm leading-tight font-semibold wrap-anywhere group-hover:underline sm:text-base">{promotionName}</span>
            <span className="hidden shrink-0 border-l border-current pl-3.5 text-xs font-medium sm:inline">En toda la tienda</span>
            <ArrowRight aria-hidden="true" className="shrink-0 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" size={16} />
          </Link>
        )}
        <div className="mx-auto flex h-20 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link
            className="flex min-w-0 items-center gap-3"
            href={`/tienda/${store.slug}`}
          >
            <span
              className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden border border-black/[0.06] bg-stone-950 bg-cover bg-center text-sm font-bold text-white shadow-sm"
              style={{
                borderRadius: "calc(var(--store-radius) * .7)",
                backgroundColor: secondaryColor,
                color: secondaryForeground,
                ...(store.settings?.logoUrl
                  ? { backgroundImage: `url(${store.settings.logoUrl})` }
                  : {}),
              }}
            >
              {!store.settings?.logoUrl && store.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-base font-bold tracking-[-0.02em] sm:text-lg">{store.name}</span>
              <span className="hidden text-[10px] font-semibold uppercase tracking-[0.18em] text-stone-400 sm:block">Tienda online</span>
            </span>
          </Link>
          <nav className="hidden items-center gap-7 text-sm font-medium text-stone-600 md:flex">
            <Link
              className="transition hover:text-stone-950"
              href={`/tienda/${store.slug}`}
            >
              Inicio
            </Link>
            <Link
              className="transition hover:text-stone-950"
              href={`/tienda/${store.slug}/productos`}
            >
              Productos
            </Link>
            <Link
              className="transition hover:text-stone-950"
              href={`/tienda/${store.slug}/mis-pedidos`}
            >
              Mi cuenta
            </Link>
            {whatsappUrl && <a className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-800 transition hover:-translate-y-0.5 hover:bg-emerald-100" href={whatsappUrl} rel="noreferrer" target="_blank"><MessageCircle size={16} /> Ayuda</a>}
          </nav>
          <div className="flex items-center gap-2">
          <button
            aria-label={`Abrir carrito con ${itemCount} productos`}
            className="flex shrink-0 items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold transition hover:-translate-y-0.5 hover:shadow-lg"
            onClick={() => setCartOpen(true)}
            style={{ backgroundColor: secondaryColor, color: secondaryForeground }}
            type="button"
          >
            <ShoppingBag aria-hidden size={17} strokeWidth={1.8} />
            <span className="hidden sm:inline">Carrito</span>
            <span className="grid min-w-5 place-items-center rounded-full px-1.5 py-0.5 text-[11px]" style={{ backgroundColor: secondaryForeground, color: secondaryColor }}>
              {itemCount}
            </span>
          </button>
          <button
            aria-label={menuOpen ? "Cerrar menú" : "Abrir menú"}
            className="grid h-10 w-10 place-items-center rounded-full border md:hidden"
            onClick={() => setMenuOpen((open) => !open)}
            style={{ borderColor: "var(--store-secondary-border)", color: secondaryColor }}
            type="button"
          >
            {menuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
          </div>
        </div>
        {menuOpen && (
          <nav className="border-t border-stone-100 bg-white px-5 py-4 md:hidden">
            <Link className="block py-2 text-sm font-semibold" href={`/tienda/${store.slug}`} onClick={() => setMenuOpen(false)}>Inicio</Link>
            <Link className="block py-2 text-sm font-semibold" href={`/tienda/${store.slug}/productos`} onClick={() => setMenuOpen(false)}>Productos</Link>
            <Link className="block py-2 text-sm font-semibold" href={`/tienda/${store.slug}/mis-pedidos`} onClick={() => setMenuOpen(false)}>Mi cuenta</Link>
            {whatsappUrl && <a className="mt-2 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-3 text-sm font-semibold text-emerald-800" href={whatsappUrl} rel="noreferrer" target="_blank"><MessageCircle size={17} /> Consultar por WhatsApp</a>}
          </nav>
        )}
      </header>

      <div className="flex-1">{children}</div>

      <footer className="border-t" style={{ backgroundColor: secondaryColor, borderColor: "var(--store-secondary-border)", color: secondaryForeground }}>
        <div className="mx-auto grid max-w-7xl gap-10 px-5 py-14 text-sm sm:grid-cols-2 lg:grid-cols-[1.6fr_.8fr_1fr_1fr] lg:px-8" style={{ color: "var(--store-secondary-muted)" }}>
          <div className="sm:col-span-2 lg:col-span-1">
            <div className="flex items-center gap-3"><span className="grid h-11 w-11 place-items-center overflow-hidden rounded-xl border bg-cover bg-center font-bold" style={{ borderColor: "var(--store-secondary-border)", backgroundColor: `color-mix(in srgb, ${secondaryForeground} 10%, transparent)`, color: secondaryForeground, ...(store.settings?.logoUrl ? { backgroundImage: `url(${store.settings.logoUrl})` } : {}) }}>{!store.settings?.logoUrl && store.name.slice(0, 1).toUpperCase()}</span><div><p className="text-xl font-semibold" style={{ color: secondaryForeground }}>{store.name}</p><p className="text-[10px] font-semibold uppercase tracking-[0.18em]" style={{ color: "var(--store-secondary-muted)" }}>Tienda online</p></div></div>
            {store.settings?.description && <p className="mt-4 max-w-md leading-6">{store.settings.description}</p>}
            <Link aria-label="Conocer InfinityShop" className="group mt-5 inline-flex items-center gap-2 rounded-full border px-3 py-2 text-xs font-semibold transition duration-300 hover:-translate-y-0.5 hover:brightness-110" href="/" style={{ borderColor: "var(--store-secondary-border)", backgroundColor: `color-mix(in srgb, ${secondaryForeground} 6%, transparent)`, color: secondaryForeground }}><span className="grid h-6 w-6 place-items-center overflow-hidden rounded-md bg-gradient-to-br from-[#A56ABD] to-[#49225B]"><Image alt="" className="h-6 w-6 object-contain" height={24} sizes="24px" src="/infinityshop-mark.png" width={24} /></span><span>Creada con <strong className="font-bold">InfinityShop</strong></span><ArrowUpRight size={14} /></Link>
          </div>
          <div><p className="text-xs font-bold uppercase tracking-[0.18em]" style={{ color: secondaryForeground }}>Navegación</p><nav className="mt-4 grid gap-3"><Link className="transition hover:brightness-125" href={`/tienda/${store.slug}`}>Inicio</Link><Link className="transition hover:brightness-125" href={`/tienda/${store.slug}/productos`}>Productos</Link><Link className="transition hover:brightness-125" href={`/tienda/${store.slug}/mis-pedidos`}>Mis pedidos</Link><Link className="transition hover:brightness-125" href={`/tienda/${store.slug}/checkout`}>Finalizar compra</Link></nav></div>
          <div><p className="text-xs font-bold uppercase tracking-[0.18em]" style={{ color: secondaryForeground }}>Contacto</p><div className="mt-4 grid gap-3">{store.settings?.contactEmail && <a className="inline-flex items-center gap-2 break-all transition hover:brightness-125" href={`mailto:${store.settings.contactEmail}`}><Mail className="shrink-0" size={15} /> {store.settings.contactEmail}</a>}{whatsappUrl && <a className="inline-flex items-center gap-2 font-semibold text-emerald-300 transition hover:text-emerald-200" href={whatsappUrl} rel="noreferrer" target="_blank"><SocialIcon name="whatsapp" size={16} /> Hablar por WhatsApp</a>}{!store.settings?.contactEmail && !whatsappUrl && <p>Consultá los canales disponibles en la información de tu pedido.</p>}</div></div>
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em]" style={{ color: secondaryForeground }}>
              Seguinos
            </p>
            {socialLinks.length > 0 ? (
              <div className="mt-4 flex flex-wrap gap-2" style={{ color: secondaryForeground }}>
                {socialLinks.map(({ icon, label, url }) => (
                  <a
                    aria-label={`Abrir ${label} de ${store.name}`}
                    className="grid size-11 place-items-center rounded-full border border-current/25 bg-current/10 transition hover:-translate-y-0.5 hover:bg-current/15 focus-visible:outline-2 focus-visible:outline-offset-2"
                    href={url}
                    key={label}
                    rel="noreferrer"
                    target="_blank"
                    title={label}
                  >
                    <SocialIcon name={icon} />
                  </a>
                ))}
              </div>
            ) : (
              <p className="mt-4 leading-6">Próximamente encontrarás acá nuestras redes.</p>
            )}
          </div>
        </div>
        <div className="border-t" style={{ borderColor: "var(--store-secondary-border)" }}><div className="mx-auto flex max-w-7xl flex-col gap-2 px-5 py-5 text-xs sm:flex-row sm:items-center sm:justify-between lg:px-8" style={{ color: "var(--store-secondary-muted)" }}><span>© {new Date().getFullYear()} {store.name}. Todos los derechos reservados.</span><span>Compra segura y atención directa del vendedor.</span></div></div>
      </footer>

      {!cartOpen && whatsappUrl && <a aria-label={`Pedir ayuda a ${store.name} por WhatsApp`} className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#25D366] px-4 py-3.5 text-sm font-bold text-white shadow-[0_14px_40px_rgba(37,211,102,.35)] transition hover:-translate-y-1 hover:bg-[#20bd5a] focus:outline-none focus:ring-4 focus:ring-emerald-200 sm:bottom-7 sm:right-7" href={whatsappUrl} rel="noreferrer" target="_blank"><MessageCircle size={21} /><span className="hidden sm:inline">¿Necesitás ayuda?</span></a>}

      <CartDrawer
        currency={store.settings?.currency ?? "ARS"}
        onClose={() => setCartOpen(false)}
        open={cartOpen}
        primaryColor={primaryColor}
        promotionPercentage={promotionPercentage}
        storeSlug={store.slug}
        whatsappUrl={whatsappUrl}
      />
    </div>
  );
}

function CartDrawer({
  currency,
  onClose,
  open,
  primaryColor,
  promotionPercentage,
  storeSlug,
  whatsappUrl,
}: {
  currency: string;
  onClose: () => void;
  open: boolean;
  primaryColor: string;
  promotionPercentage: number;
  storeSlug: string;
  whatsappUrl: string;
}) {
  const { items, itemCount, subtotalInCents, removeItem, setQuantity, clear } = useCart();
  if (!open) return null;
  const offerSubtotal = items.reduce((total, item) => total + promotionUnitPrice(item.priceInCents, promotionPercentage) * item.quantity, 0);

  return (
    <div
      className="fixed inset-0 z-50"
    >
      <button
        aria-label="Cerrar carrito"
        className="absolute inset-0 bg-black/35"
        onClick={onClose}
        type="button"
      />
      <aside
        aria-labelledby="cart-drawer-title"
        aria-modal="true"
        className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col bg-white shadow-2xl"
        role="dialog"
      >
        <div className="flex items-center justify-between border-b border-stone-100 px-5 py-5 sm:px-7">
          <div>
            <p className="text-lg font-semibold" id="cart-drawer-title">Tu carrito</p>
            <p className="mt-0.5 text-xs text-stone-400">
              {itemCount} {itemCount === 1 ? "producto" : "productos"}
            </p>
          </div>
          <button
            aria-label="Cerrar carrito"
            autoFocus
            className="grid h-10 w-10 place-items-center rounded-full bg-stone-100"
            onClick={onClose}
            type="button"
          >
            <X size={18} />
          </button>
        </div>

        {items.length === 0 ? (
          <div className="grid flex-1 place-items-center px-8 text-center">
            <div>
              <span className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-stone-100 text-3xl">
                ◇
              </span>
              <p className="mt-5 text-lg font-semibold">
                Tu carrito está vacío
              </p>
              <p className="mt-2 text-sm leading-6 text-stone-400">
                Agregá productos del catálogo para verlos acá.
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-6 sm:px-7">
              {items.map((item) => (
                <article className="flex gap-4 border-b border-stone-100 pb-5 last:border-0" key={item.cartKey}>
                  <ProductImage
                    className="h-20 w-20 shrink-0 rounded-2xl"
                    image={item.images[0]}
                    name={item.name}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">
                      {item.name}
                    </p>
                    {item.selectedVariant && (
                      <p className="mt-1 text-xs text-stone-400">
                        {item.selectedVariant.name}
                      </p>
                    )}
                    <p className="mt-1 text-sm text-stone-500">
                      {formatMoney(promotionUnitPrice(item.priceInCents, promotionPercentage), currency)} c/u
                    </p>
                    <div className="mt-3 flex items-center justify-between">
                      <div className="flex items-center rounded-full border border-stone-200">
                        <button
                          aria-label={`Quitar una unidad de ${item.name}`}
                          className="h-8 w-8"
                          onClick={() =>
                            setQuantity(item.cartKey, item.quantity - 1)
                          }
                          type="button"
                        >
                          <Minus className="mx-auto" size={13} />
                        </button>
                        <span className="min-w-7 text-center text-xs font-semibold">
                          {item.quantity}
                        </span>
                        <button
                          aria-label={`Agregar una unidad de ${item.name}`}
                          className="h-8 w-8 disabled:text-stone-300"
                          disabled={item.quantity >= item.stock}
                          onClick={() =>
                            setQuantity(item.cartKey, item.quantity + 1)
                          }
                          type="button"
                        >
                          <Plus className="mx-auto" size={13} />
                        </button>
                      </div>
                      <button
                        className="text-xs font-semibold text-red-600"
                        onClick={() => removeItem(item.cartKey)}
                        type="button"
                      >
                        <span className="inline-flex items-center gap-1"><Trash2 size={13} /> Quitar</span>
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
            <div className="border-t border-stone-100 px-5 py-5 sm:px-7">
              <div className="mb-5 flex items-center justify-between">
                <span className="text-sm text-stone-500">Subtotal</span>
                <strong className="text-xl">
                  {formatMoney(offerSubtotal, currency)}
                </strong>
              </div>
              <p className="mb-4 text-xs leading-5 text-stone-400">
                {offerSubtotal < subtotalInCents && <span className="mb-1 block font-semibold text-emerald-800">Incluye la promoción general del {promotionPercentage}%.</span>}
                El envío y los beneficios por medio de pago se calculan al finalizar la compra.
              </p>
              {whatsappUrl && <a className="mb-4 flex items-center justify-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-5 py-3 text-xs font-bold text-emerald-800 transition hover:bg-emerald-100" href={whatsappUrl} rel="noreferrer" target="_blank"><MessageCircle size={16} /> ¿Tenés una duda? Escribinos</a>}
              <Link
                className="block w-full rounded-full px-5 py-3.5 text-center text-sm font-bold text-white"
                href={`/tienda/${storeSlug}/checkout`}
                onClick={onClose}
                style={{ backgroundColor: primaryColor }}
              >
                Finalizar compra
              </Link>
              <button
                className="mt-3 w-full py-2 text-xs font-semibold text-stone-400"
                onClick={clear}
                type="button"
              >
                Vaciar carrito
              </button>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}

export function PromotionBadge({ percentage }: { percentage: number }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-lg bg-[var(--store-secondary)] px-2.5 py-1.5 text-xs font-extrabold leading-none whitespace-nowrap tabular-nums text-[var(--store-promotion-foreground)] shadow-sm ring-1 ring-white/35 sm:text-sm">
      −{percentage}%
    </span>
  );
}

export { formatMoney, ProductImage };
