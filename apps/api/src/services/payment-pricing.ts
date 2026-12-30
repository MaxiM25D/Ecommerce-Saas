type SupportedPaymentMethod = "BANK_TRANSFER" | "CASH" | string;

export type PaymentPricingSettings = {
  bankTransferDiscountPercentage: number;
  cashDiscountPercentage: number;
  paymentDiscountsCombinableWithCoupons: boolean;
  storewideDiscountPercentage?: number;
};

export type PaymentPricedLine<T> = T & {
  listUnitPriceInCents: number;
  unitPriceInCents: number;
  storewideDiscountInCents: number;
  paymentDiscountInCents: number;
  pricingSource: "LIST" | "STORE_PERCENTAGE" | "PRODUCT_OVERRIDE";
};

export function priceAfterPercentage(priceInCents: number, percentage: number): number {
  return Math.floor(priceInCents * (100 - percentage) / 100);
}

export function paymentMethodDiscountPercentage(
  paymentMethod: SupportedPaymentMethod,
  settings: PaymentPricingSettings,
): number {
  if (paymentMethod === "BANK_TRANSFER") return settings.bankTransferDiscountPercentage;
  if (paymentMethod === "CASH") return settings.cashDiscountPercentage;
  return 0;
}

export function applyPaymentPricing<T extends {
  quantity: number;
  listUnitPriceInCents: number;
  bankTransferPriceInCents: number | null;
  cashPriceInCents: number | null;
}>(input: {
  lines: T[];
  paymentMethod: SupportedPaymentMethod;
  settings: PaymentPricingSettings;
  hasCoupon: boolean;
}): Array<PaymentPricedLine<T>> {
  const percentage = paymentMethodDiscountPercentage(input.paymentMethod, input.settings);
  const canApply = !input.hasCoupon || input.settings.paymentDiscountsCombinableWithCoupons;
  return input.lines.map((line) => {
    const explicitPrice = input.paymentMethod === "BANK_TRANSFER"
      ? line.bankTransferPriceInCents
      : input.paymentMethod === "CASH"
        ? line.cashPriceInCents
        : null;
    const offerPrice = priceAfterPercentage(line.listUnitPriceInCents, input.settings.storewideDiscountPercentage ?? 0);
    const percentagePrice = priceAfterPercentage(line.listUnitPriceInCents, percentage);
    const unitPriceInCents = canApply
      ? Math.min(offerPrice, explicitPrice ?? percentagePrice)
      : offerPrice;
    return {
      ...line,
      unitPriceInCents,
      storewideDiscountInCents: (line.listUnitPriceInCents - offerPrice) * line.quantity,
      paymentDiscountInCents: (offerPrice - unitPriceInCents) * line.quantity,
      pricingSource: unitPriceInCents === offerPrice
        ? "LIST"
        : explicitPrice !== null
          ? "PRODUCT_OVERRIDE"
          : "STORE_PERCENTAGE",
    };
  });
}
