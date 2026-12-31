"use client";

import Link from "next/link";
import {
  ArrowLeft,
  Check,
  CreditCard,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingBag,
} from "lucide-react";
import { useEffect, useState } from "react";

import { ApiError, apiRequest } from "@/lib/api";
import { useCart } from "./cart-context";
import { StorefrontError, StorefrontLoading } from "./catalog-page";
import { formatMoney, ProductImage, PromotionBadge, StorefrontShell } from "./storefront-shell";
import type { PublicStore, StorefrontProduct } from "./types";
import { promotionUnitPrice, specialUnitPrice, storewideDiscountPercentage } from "./payment-pricing";
import { hasProductStock, RestockAlert } from "./restock-alert";
import { findProductImageFrame } from "@/lib/product-image-frame";

export function ProductDetailPage({
  slug,
  productSlug,
}: {
  slug: string;
  productSlug: string;
}) {
  const [data, setData] = useState<{
    store: PublicStore;
    product: StorefrontProduct;
  } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    apiRequest<{ store: PublicStore; product: StorefrontProduct }>(
      `/storefront/${slug}/products/${productSlug}`,
    )
      .then((response) => {
        if (active) setData(response);
      })
      .catch((caught) => {
        if (active)
          setError(
            caught instanceof ApiError
              ? caught.message
              : "No pudimos cargar el producto",
          );
      });
    return () => {
      active = false;
    };
  }, [productSlug, slug]);

  if (error) return <StorefrontError message={error} />;
  if (!data) return <StorefrontLoading />;
  return (
    <StorefrontShell store={data.store}>
      <ProductDetail key={data.product.id} product={data.product} store={data.store} />
    </StorefrontShell>
  );
}

function ProductDetail({
  product,
  store,
}: {
  product: StorefrontProduct;
  store: PublicStore;
}) {
  const [selectedImage, setSelectedImage] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const [variantId, setVariantId] = useState(product.variants.find((variant) => variant.stock > 0)?.id ?? product.variants[0]?.id ?? "");
  const { addItem } = useCart();
  const currency = store.settings?.currency ?? "ARS";
  const selectedVariant = product.variants.find(
    (variant) => variant.id === variantId,
  );
  const availableStock = selectedVariant?.stock ?? product.stock;
  const currentPrice = selectedVariant?.priceInCents ?? product.priceInCents;
  const promotionPercentage = storewideDiscountPercentage(store.settings);
  const offerPrice = promotionUnitPrice(currentPrice, promotionPercentage);
  const onPromotion = offerPrice < currentPrice;
  const priceable = selectedVariant
    ? {
        ...selectedVariant,
        bankTransferPriceInCents: selectedVariant.bankTransferPriceInCents ?? product.bankTransferPriceInCents,
        cashPriceInCents: selectedVariant.cashPriceInCents ?? product.cashPriceInCents,
      }
    : product;
  const transferPrice = specialUnitPrice(priceable, "BANK_TRANSFER", store.settings);
  const cashPrice = specialUnitPrice(priceable, "CASH", store.settings);
  const primaryColor = store.settings?.primaryColor ?? "#9A6B43";

  function addToCart() {
    addItem(product, quantity, selectedVariant);
    setAdded(true);
    window.setTimeout(() => setAdded(false), 1800);
  }

  return (
    <main className="mx-auto max-w-7xl px-5 py-7 sm:px-6 sm:py-12 lg:px-8">
      <Link
        className="inline-flex items-center gap-2 text-sm font-medium text-[var(--store-secondary)] hover:brightness-75"
        href={`/tienda/${store.slug}`}
      >
        <ArrowLeft size={16} /> Volver al catálogo
      </Link>
      <div className="mt-8 grid gap-10 lg:grid-cols-[1.08fr_0.92fr] lg:gap-16">
        <section>
          <ProductImage
            className="aspect-square w-full rounded-[var(--store-radius)] border border-stone-200/70 shadow-[0_18px_60px_rgba(28,20,28,0.07)]"
            frame={findProductImageFrame(product.imageFrames, product.images, selectedImage)}
            image={product.images[selectedImage]}
            name={product.name}
          />
          {product.images.length > 1 && (
            <div className="mt-4 flex gap-3 overflow-x-auto">
              {product.images.map((image, index) => (
                <button
                  aria-label={`Ver imagen ${index + 1} de ${product.name}`}
                  className="shrink-0 overflow-hidden rounded-[calc(var(--store-radius)*.65)] border-2 transition"
                  key={`${index}:${image}`}
                  onClick={() => setSelectedImage(index)}
                  style={{ borderColor: selectedImage === index ? primaryColor : "transparent" }}
                  type="button"
                >
                  <ProductImage
                    className="h-20 w-20"
                    frame={findProductImageFrame(product.imageFrames, product.images, index)}
                    image={image}
                    name={product.name}
                  />
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="self-center lg:py-8">
          {product.category && (
            <p className="text-xs font-bold uppercase tracking-[0.2em]" style={{ color: primaryColor }}>
              {product.category.name}
            </p>
          )}
          {product.brand && (
            <p className="mt-2 text-xs font-semibold uppercase tracking-[0.18em] text-stone-400">
              {product.brand}
            </p>
          )}
          <h1 className="mt-3 text-4xl font-semibold tracking-[-0.04em] sm:text-5xl">
            {product.name}
          </h1>
          <div className="mt-5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className={`text-3xl font-bold tracking-[-0.03em]${onPromotion ? " text-[var(--store-promotion-price)]" : ""}`} style={onPromotion ? undefined : { color: primaryColor }}>
              {formatMoney(offerPrice, currency)}
            </span>
            {onPromotion && (
              <>
                <del className="text-sm text-stone-500"><span className="sr-only">Precio anterior </span>{formatMoney(currentPrice, currency)}</del>
                <PromotionBadge percentage={promotionPercentage} />
              </>
            )}
          </div>
          {(store.paymentMethods.bankTransfer && transferPrice < offerPrice) || (store.paymentMethods.cashOnPickup && cashPrice < offerPrice) ? (
            <div className="mt-3 space-y-1 text-sm">
              {store.paymentMethods.bankTransfer && transferPrice < offerPrice && <p className="font-semibold text-emerald-700">{formatMoney(transferPrice, currency)} con transferencia</p>}
              {store.paymentMethods.cashOnPickup && cashPrice < offerPrice && <p className="font-semibold text-emerald-700">{formatMoney(cashPrice, currency)} en efectivo al retirar</p>}
            </div>
          ) : null}
          <div className="my-7 h-px bg-stone-200" />
          <p className="whitespace-pre-line text-base leading-7 text-stone-600">
            {product.description ||
              "Un producto seleccionado especialmente para vos."}
          </p>
          {product.tags.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-2">
              {product.tags.map((tag) => (
                <span
                  className="rounded-full bg-[var(--store-secondary-soft)] px-3 py-1 text-xs font-medium text-[var(--store-secondary)]"
                  key={tag}
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
          {product.variants.length > 0 && (
            <label className="mt-7 block text-sm font-semibold">
              Variante
              <select
                className="mt-2 h-13 w-full rounded-2xl border border-stone-200 bg-white px-4 text-sm outline-none focus:ring-4 focus:ring-stone-100"
                value={variantId}
                onChange={(event) => {
                  setVariantId(event.target.value);
                  setQuantity(1);
                }}
              >
                {product.variants.map((variant) => (
                  <option
                    disabled={variant.stock === 0}
                    key={variant.id}
                    value={variant.id}
                  >
                    {variant.name} ·{" "}
                    {formatMoney(promotionUnitPrice(variant.priceInCents, promotionPercentage), currency)}
                    {variant.stock === 0 ? " · sin stock" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {availableStock > 0 ? (
            <div className="mt-7 grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-3">
              <div className="flex min-h-12 items-center justify-between rounded-full border border-stone-300 bg-white px-1 sm:px-2">
                <button
                  aria-label="Reducir cantidad"
                  className="grid h-11 w-10 place-items-center rounded-full transition hover:bg-stone-100 disabled:text-stone-300"
                  disabled={quantity <= 1}
                  onClick={() => setQuantity((value) => Math.max(1, value - 1))}
                  type="button"
                >
                  <Minus className="mx-auto" size={15} />
                </button>
                <span className="text-sm font-bold">{quantity}</span>
                <button
                  aria-label="Aumentar cantidad"
                  className="grid h-11 w-10 place-items-center rounded-full transition hover:bg-stone-100 disabled:text-stone-300"
                  disabled={quantity >= availableStock}
                  onClick={() =>
                    setQuantity((value) => Math.min(availableStock, value + 1))
                  }
                  type="button"
                >
                  <Plus className="mx-auto" size={15} />
                </button>
              </div>
              <button
                className="flex min-h-12 min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-bold text-white shadow-md transition hover:-translate-y-0.5 hover:brightness-110 sm:gap-2 sm:px-6 sm:text-sm"
                onClick={addToCart}
                style={{ backgroundColor: primaryColor }}
                type="button"
              >
                {added ? <><Check size={17} /> ¡Agregado!</> : <><ShoppingBag size={17} /> Agregar al carrito</>}
              </button>
            </div>
          ) : <p className="mt-7 text-sm font-medium text-stone-600">Producto sin stock</p>}
          {!hasProductStock(product) && <RestockAlert className="mt-3 sm:w-fit sm:px-5" product={product} slug={store.slug} />}

          <div className="mt-9 grid gap-3 border-t border-stone-200 pt-7 sm:grid-cols-2">
            <InfoCard icon={<ShieldCheck size={18} />} title="Compra segura" text="Tus datos están protegidos" />
            {store.paymentMethods.mercadoPago && <InfoCard icon={<CreditCard size={18} />} title="Mercado Pago" text="Pagá desde su plataforma" />}
            {store.paymentMethods.bankTransfer && <InfoCard icon={<CreditCard size={18} />} title="Transferencia" text="Comprobante protegido" />}
          </div>
        </section>
      </div>
    </main>
  );
}

function InfoCard({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-[var(--store-secondary-border)] bg-[var(--store-secondary-soft)] p-3.5">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[var(--store-secondary-soft-strong)] text-[var(--store-secondary)]">{icon}</span>
      <span><strong className="block text-xs text-stone-800">{title}</strong><span className="mt-0.5 block text-[11px] text-stone-400">{text}</span></span>
    </div>
  );
}
