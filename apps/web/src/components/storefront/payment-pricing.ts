import type { CartItem, PublicStore, StorefrontProduct } from "./types";

export type CheckoutPaymentMethod = "BANK_TRANSFER" | "MERCADO_PAGO" | "CASH";

type Priceable = Pick<StorefrontProduct, "priceInCents" | "bankTransferPriceInCents" | "cashPriceInCents">;

export function storewideDiscountPercentage(settings: PublicStore["settings"]): number {
  return settings?.storewideDiscountEnabled ? settings.storewideDiscountPercentage ?? 0 : 0;
}

export function promotionUnitPrice(priceInCents: number, percentage: number): number {
  return Math.floor(priceInCents * (100 - percentage) / 100);
}

export function specialUnitPrice(
  item: Priceable,
  method: CheckoutPaymentMethod,
  settings: PublicStore["settings"],
  hasCoupon = false,
) {
  const promotionPrice = promotionUnitPrice(item.priceInCents, storewideDiscountPercentage(settings));
  if (hasCoupon && settings?.paymentDiscountsCombinableWithCoupons === false) return promotionPrice;
  const explicit = method === "BANK_TRANSFER"
    ? item.bankTransferPriceInCents
    : method === "CASH"
      ? item.cashPriceInCents
      : null;
  const percentage = method === "BANK_TRANSFER"
    ? settings?.bankTransferDiscountPercentage ?? 0
    : method === "CASH"
      ? settings?.cashDiscountPercentage ?? 0
      : 0;
  return Math.min(promotionPrice, explicit ?? promotionUnitPrice(item.priceInCents, percentage));
}

export function cartPaymentDiscount(
  items: CartItem[],
  method: CheckoutPaymentMethod,
  settings: PublicStore["settings"],
  hasCoupon: boolean,
) {
  return items.reduce((total, item) => {
    const priceable = item.selectedVariant
      ? {
          ...item.selectedVariant,
          bankTransferPriceInCents: item.selectedVariant.bankTransferPriceInCents ?? item.bankTransferPriceInCents,
          cashPriceInCents: item.selectedVariant.cashPriceInCents ?? item.cashPriceInCents,
        }
      : item;
    const promotionPrice = promotionUnitPrice(priceable.priceInCents, storewideDiscountPercentage(settings));
    return total + (promotionPrice - specialUnitPrice(priceable, method, settings, hasCoupon)) * item.quantity;
  }, 0);
}
