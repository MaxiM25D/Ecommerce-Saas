import type { ProductImageFrame } from "@/lib/product-image-frame";

export type StorefrontCategory = {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  _count: { products: number };
};

export type StorefrontProduct = {
  id: string;
  sku: string;
  slug: string;
  name: string;
  description: string | null;
  images: string[];
  imageFrames?: ProductImageFrame[];
  priceInCents: number;
  bankTransferPriceInCents: number | null;
  cashPriceInCents: number | null;
  stock: number;
  brand: string | null;
  tags: string[];
  featured: boolean;
  variants: Array<{
    id: string;
    sku: string;
    name: string;
    options: Record<string, string>;
    priceInCents: number;
    bankTransferPriceInCents: number | null;
    cashPriceInCents: number | null;
    stock: number;
  }>;
  category: Pick<StorefrontCategory, "id" | "name" | "slug"> | null;
};

export type PublicStore = {
  name: string;
  slug: string;
  settings: {
    description: string | null;
    logoUrl: string | null;
    bannerUrl: string | null;
    primaryColor: string;
    secondaryColor: string;
    fontFamily: string;
    borderRadius: string;
    announcement: string | null;
    contactEmail: string | null;
    whatsapp: string | null;
    instagramUrl: string | null;
    facebookUrl: string | null;
    tiktokUrl: string | null;
    xUrl: string | null;
    youtubeUrl: string | null;
    currency: string;
    bankTransferDiscountPercentage: number;
    cashOnPickupEnabled: boolean;
    cashDiscountPercentage: number;
    paymentDiscountsCombinableWithCoupons: boolean;
    storewideDiscountEnabled?: boolean;
    storewideDiscountPercentage?: number;
    storewideDiscountName?: string | null;
    shippingPolicy: string | null;
    returnPolicy: string | null;
  } | null;
  paymentMethods: {
    bankTransfer: boolean;
    mercadoPago: boolean;
    cashOnPickup: boolean;
  };
  shippingZones: Array<{
    id: string;
    name: string;
    postalPrefixes: string[];
    methods: Array<{
      id: string;
      name: string;
      priceInCents: number;
      estimatedDays: number | null;
      estimatedDaysMin: number | null;
      estimatedDaysMax: number | null;
      minimumOrderInCents?: number | null;
      freeShippingThresholdInCents: number | null;
      carrierCode: string | null;
      carrierName: string | null;
      trackingUrlTemplate: string | null;
    }>;
  }>;
  pickupLocations?: Array<{
    id: string; name: string; address: string; city: string; province: string; postalCode: string | null;
    mapsUrl: string | null; phone: string | null; openingHours: string | null; instructions: string | null;
    preparationMinutes: number;
  }>;
  categories?: StorefrontCategory[];
  products?: StorefrontProduct[];
};

export type CartItem = StorefrontProduct & {
  cartKey: string;
  quantity: number;
  selectedVariant?: StorefrontProduct["variants"][number];
};

export type StorefrontCustomer = {
  firstName: string;
  lastName: string;
  email: string;
};

export type CheckoutResult = {
  order: {
    id: string;
    number: number;
    status: string;
    paymentStatus: string;
    totalInCents: number;
    currency: string;
  };
  orderToken: string;
  payment:
    | {
        method: "BANK_TRANSFER";
        bankName: string | null;
        alias: string | null;
        holder: string | null;
        cvu: string | null;
        cuit: string | null;
        reservationHours: number;
      }
    | {
        method: "MERCADO_PAGO";
        preferenceId: string;
        checkoutUrl: string;
      }
    | {
        method: "CASH";
        reservationHours: number;
      };
};
