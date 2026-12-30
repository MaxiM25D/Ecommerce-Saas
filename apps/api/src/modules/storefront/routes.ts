import { randomBytes, randomUUID } from "node:crypto";

import bcrypt from "bcryptjs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import type { ProductOrderByWithRelationInput, ProductWhereInput } from "@infinityshop/database";

import { database } from "../../database.js";
import { HttpError } from "../../errors.js";
import { tenantSlug } from "../auth/schemas.js";
import { assertSubscriptionWritable } from "../saas/limits.js";
import {
  abandonedCartSchema,
  analyticsEventSchema,
  checkoutSchema,
  customerOrdersQuerySchema,
  customerLoginSchema,
  customerRegisterSchema,
  shippingQuoteSchema,
  stockAlertSchema,
  storefrontProductsQuerySchema,
} from "./schemas.js";
import { createCheckoutPreference } from "../../services/mercado-pago.js";
import {
  releaseReservedOrder,
  requirePublicOrder,
} from "../../services/orders.js";
import { orderReceiptUpload, saveOrderTransferReceipt } from "../../services/order-transfer-receipts.js";
import { hashOpaqueToken } from "../../services/secret-vault.js";
import { dispatchTenantNotification, notifyMerchantOfOrder } from "../../services/notifications.js";
import {
  createAccountToken,
  hashAccountToken,
} from "../../services/account-tokens.js";
import { requireCustomerSession } from "../../services/customer-auth.js";
import { calculateShippingQuotes } from "../../services/shipping-quotes.js";
import { formatNotificationTotal } from "../../services/notification-format.js";
import { applyPaymentPricing, priceAfterPercentage } from "../../services/payment-pricing.js";
import { productInStock, registerRestockRequest } from "../../services/stock-alerts.js";
import { paidSale, purchaseReceiptSelection, sendPurchaseReceipt } from "../../services/purchase-receipts.js";

export const storefrontRouter = Router();

const productSelection = {
  id: true,
  sku: true,
  slug: true,
  name: true,
  description: true,
  images: true,
  imageFrames: true,
  priceInCents: true,
  bankTransferPriceInCents: true,
  cashPriceInCents: true,
  stock: true,
  brand: true,
  tags: true,
  featured: true,
  variants: {
    where: { active: true },
    orderBy: { name: "asc" as const },
    select: {
      id: true,
      sku: true,
      name: true,
      options: true,
      priceInCents: true,
      bankTransferPriceInCents: true,
      cashPriceInCents: true,
      stock: true,
    },
  },
  category: { select: { id: true, name: true, slug: true } },
} as const;

async function catalogProducts(where: ProductWhereInput, orderBy: ProductOrderByWithRelationInput[], skip: number, take: number) {
  const available = { AND: [where, productInStock] };
  const unavailable = { AND: [where, { NOT: productInStock }] };
  return database.$transaction(async (transaction) => {
    const [inStock, total] = await Promise.all([
      transaction.product.count({ where: available }),
      transaction.product.count({ where }),
    ]);
    const availableSlots = Math.min(take, Math.max(0, inStock - skip));
    const sort = [...orderBy, { id: "asc" as const }];
    const [first, last] = await Promise.all([
      availableSlots ? transaction.product.findMany({ where: available, orderBy: sort, skip, take: availableSlots, select: productSelection }) : [],
      take > availableSlots ? transaction.product.findMany({
        where: unavailable, orderBy: sort, skip: Math.max(0, skip - inStock),
        take: take - availableSlots, select: productSelection,
      }) : [],
    ]);
    return { products: [...first, ...last.map((product) => ({ ...product, featured: false }))], total };
  }, { isolationLevel: "RepeatableRead" });
}

const publicSettingsSelection = {
  description: true,
  logoUrl: true,
  bannerUrl: true,
  primaryColor: true,
  secondaryColor: true,
  fontFamily: true,
  borderRadius: true,
  announcement: true,
  contactEmail: true,
  whatsapp: true,
  instagramUrl: true,
  facebookUrl: true,
  tiktokUrl: true,
  xUrl: true,
  youtubeUrl: true,
  currency: true,
  bankTransferEnabled: true,
  bankTransferDiscountPercentage: true,
  cashOnPickupEnabled: true,
  cashDiscountPercentage: true,
  paymentDiscountsCombinableWithCoupons: true,
  storewideDiscountEnabled: true,
  storewideDiscountPercentage: true,
  storewideDiscountName: true,
  shippingPolicy: true,
  returnPolicy: true,
} as const;

function storefrontSettings<T extends { storewideDiscountEnabled: boolean; storewideDiscountName: string | null }>(settings: T | null) {
  return settings && {
    ...settings,
    storewideDiscountName: settings.storewideDiscountEnabled ? settings.storewideDiscountName : null,
  };
}

storefrontRouter.get("/resolve-domain/:hostname", async (request, response) => {
  const hostname = String(request.params.hostname)
    .trim()
    .toLowerCase()
    .split(":")[0];
  const domain = await database.customDomain.findFirst({
    where: { hostname, status: "VERIFIED", tenant: { status: "ACTIVE" } },
    select: { tenant: { select: { slug: true } } },
  });
  if (!domain) throw new HttpError(404, "Dominio no registrado");
  response.json({ slug: domain.tenant.slug });
});

const customerAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const checkoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "RATE_LIMITED", message: "Demasiados intentos de compra. Esperá unos minutos y volvé a intentar." },
});
const stockAlertLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: "draft-8", legacyHeaders: false });
const purchaseReceiptLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: "draft-8", legacyHeaders: false });
const shippingQuoteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "RATE_LIMITED", message: "Realizaste demasiadas consultas de envío. Esperá unos minutos y volvé a intentar." },
});

storefrontRouter.get("/:slug", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const store = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    select: {
      id: true,
      name: true,
      slug: true,
      settings: { select: publicSettingsSelection },
      mercadoPagoConnection: { select: { tenantId: true } },
      memberships: { where: { role: "OWNER" }, select: { user: { select: { emailVerifiedAt: true } } } },
      shippingZones: {
        where: { active: true },
        select: {
          id: true,
          name: true,
          postalPrefixes: true,
          methods: {
            where: { active: true },
            select: {
              id: true,
              name: true,
              priceInCents: true,
              estimatedDays: true,
              estimatedDaysMin: true,
              estimatedDaysMax: true,
              minimumOrderInCents: true,
              freeShippingThresholdInCents: true,
              carrierCode: true,
              carrierName: true,
              trackingUrlTemplate: true,
            },
            orderBy: { priceInCents: "asc" },
          },
        },
        orderBy: { name: "asc" },
      },
      pickupLocations: {
        where: { active: true },
        select: { id: true, name: true, address: true, city: true, province: true, postalCode: true, mapsUrl: true, phone: true, openingHours: true, instructions: true, preparationMinutes: true },
        orderBy: { name: "asc" },
      },
      categories: {
        where: { OR: [
          { products: { some: { active: true } } },
          { children: { some: { products: { some: { active: true } } } } },
        ] },
        orderBy: { name: "asc" },
        select: {
          id: true,
          parentId: true,
          name: true,
          slug: true,
          _count: { select: { products: { where: { active: true } } } },
        },
      },
    },
  });

  if (!store) throw new HttpError(404, "Tienda no encontrada");
  await database.analyticsEvent.create({
    data: {
      tenantId: store.id,
      type: "STOREFRONT_VIEW",
      sessionId: request.get("x-store-session")?.slice(0, 100),
    },
  });
  const ownerVerified = store.memberships.some(({ user }) => Boolean(user.emailVerifiedAt));
  const { products } = await catalogProducts({ tenantId: store.id, active: true }, [
    { featured: "desc" }, { featuredOrder: "asc" }, { createdAt: "desc" },
  ], 0, 12);
  const { id: _id, mercadoPagoConnection, memberships: _memberships, categories, ...publicStore } = store;
  const childProducts = new Map<string, number>();
  for (const { parentId, _count } of categories) {
    if (parentId) childProducts.set(parentId, (childProducts.get(parentId) ?? 0) + _count.products);
  }
  response.set("Cache-Control", "no-cache");
  response.json({
    store: {
      ...publicStore,
      settings: storefrontSettings(publicStore.settings),
      products,
      categories: categories.map((category) => ({
        ...category,
        _count: { products: category._count.products + (childProducts.get(category.id) ?? 0) },
      })),
      paymentMethods: {
        bankTransfer: ownerVerified && Boolean(store.settings?.bankTransferEnabled),
        mercadoPago: Boolean(
          ownerVerified && mercadoPagoConnection && store.settings?.currency === "ARS",
        ),
        cashOnPickup: ownerVerified && Boolean(store.settings?.cashOnPickupEnabled),
      },
    },
  });
});

storefrontRouter.get("/:slug/products", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const query = storefrontProductsQuerySchema.parse(request.query);
  const tenant = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { id: true },
  });
  if (!tenant) throw new HttpError(404, "Tienda no encontrada");

  const priceFilter =
    query.minPrice !== undefined || query.maxPrice !== undefined
      ? {
          ...(query.minPrice !== undefined
            ? { gte: Math.round(query.minPrice * 100) }
            : {}),
          ...(query.maxPrice !== undefined
            ? { lte: Math.round(query.maxPrice * 100) }
            : {}),
        }
      : undefined;
  const where = {
    tenantId: tenant.id,
    active: true,
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" as const } },
            { description: { contains: query.search, mode: "insensitive" as const } },
            { sku: { contains: query.search, mode: "insensitive" as const } },
          ],
        }
      : {}),
    ...(query.category ? { category: { OR: [{ slug: query.category }, { parent: { slug: query.category } }] } } : {}),
    ...(query.brand
      ? { brand: { equals: query.brand, mode: "insensitive" as const } }
      : {}),
    ...(query.tag ? { tags: { has: query.tag } } : {}),
    ...(priceFilter ? { priceInCents: priceFilter } : {}),
  };
  const orderBy =
    query.sort === "recent"
      ? [{ createdAt: "desc" as const }]
      : query.sort === "price_asc"
        ? [{ priceInCents: "asc" as const }]
        : query.sort === "price_desc"
          ? [{ priceInCents: "desc" as const }]
          : query.sort === "name"
            ? [{ name: "asc" as const }]
            : [
                { featured: "desc" as const },
                { featuredOrder: "asc" as const },
                { createdAt: "desc" as const },
              ];

  const [{ products, total }, facetProducts] = await Promise.all([
    catalogProducts(where, orderBy, (query.page - 1) * query.limit, query.limit),
    database.product.findMany({
      where: { tenantId: tenant.id, active: true },
      select: { brand: true, tags: true },
    }),
  ]);
  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  response.json({
    products,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
    },
    facets: {
      brands: [...new Set(facetProducts.map(({ brand }) => brand).filter(Boolean))].sort(),
      tags: [...new Set(facetProducts.flatMap(({ tags }) => tags))].sort(),
    },
  });
});

storefrontRouter.post("/:slug/products/:productSlug/stock-alert", stockAlertLimiter, async (request, response) => {
  const storeSlug = tenantSlug.parse(request.params.slug);
  const productSlug = tenantSlug.parse(request.params.productSlug);
  const input = stockAlertSchema.parse(request.body);
  const result = await registerRestockRequest({ ...input, storeSlug, productSlug, sessionToken: request.get("x-customer-session") });
  response.setHeader("Cache-Control", "no-store");
  if (input.visitorId) response.json(result);
  else response.sendStatus(204);
});

storefrontRouter.post(
  "/:slug/customer-auth/register",
  customerAuthLimiter,
  async (request, response) => {
    const slug = tenantSlug.parse(request.params.slug);
    const input = customerRegisterSchema.parse(request.body);
    const tenant = await database.tenant.findFirst({
      where: { slug, status: "ACTIVE" },
      select: { id: true },
    });
    if (!tenant) throw new HttpError(404, "Tienda no encontrada");

    const existing = await database.customer.findUnique({
      where: { tenantId_email: { tenantId: tenant.id, email: input.email } },
      select: { id: true, passwordHash: true },
    });
    if (existing?.passwordHash)
      throw new HttpError(409, "Ya existe una cuenta con ese email");
    const passwordHash = await bcrypt.hash(input.password, 12);
    const session = createAccountToken();
    const customer = await database.$transaction(async (transaction) => {
      const storedCustomer = existing
        ? await transaction.customer.update({
            where: { id: existing.id },
            data: {
              passwordHash,
              accountCreatedAt: new Date(),
              firstName: input.firstName,
              lastName: input.lastName,
              phone: input.phone,
            },
          })
        : await transaction.customer.create({
            data: {
              tenantId: tenant.id,
              email: input.email,
              passwordHash,
              accountCreatedAt: new Date(),
              firstName: input.firstName,
              lastName: input.lastName,
              phone: input.phone,
            },
          });
      await transaction.customerSession.create({
        data: {
          tenantId: tenant.id,
          customerId: storedCustomer.id,
          tokenHash: session.tokenHash,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
        },
      });
      return storedCustomer;
    });
    response.status(201).json({
      sessionToken: session.token,
      customer: {
        firstName: customer.firstName,
        lastName: customer.lastName,
        email: customer.email,
      },
    });
  },
);

storefrontRouter.post(
  "/:slug/customer-auth/login",
  customerAuthLimiter,
  async (request, response) => {
    const slug = tenantSlug.parse(request.params.slug);
    const input = customerLoginSchema.parse(request.body);
    const tenant = await database.tenant.findFirst({
      where: { slug, status: "ACTIVE" },
      select: { id: true },
    });
    if (!tenant) throw new HttpError(404, "Tienda no encontrada");
    const customer = await database.customer.findUnique({
      where: { tenantId_email: { tenantId: tenant.id, email: input.email } },
    });
    if (
      !customer?.passwordHash ||
      !(await bcrypt.compare(input.password, customer.passwordHash))
    )
      throw new HttpError(401, "Email o contraseña incorrectos");
    const session = createAccountToken();
    await database.customerSession.create({
      data: {
        tenantId: tenant.id,
        customerId: customer.id,
        tokenHash: session.tokenHash,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      },
    });
    response.json({
      sessionToken: session.token,
      customer: {
        firstName: customer.firstName,
        lastName: customer.lastName,
        email: customer.email,
      },
    });
  },
);

storefrontRouter.get("/:slug/customer/orders", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const query = customerOrdersQuerySchema.parse(request.query);
  const tenant = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { id: true },
  });
  if (!tenant) throw new HttpError(404, "Tienda no encontrada");
  const session = await requireCustomerSession(
    tenant.id,
    request.get("x-customer-session"),
  );
  const where = { tenantId: tenant.id, customerId: session.customerId };
  const [orders, total] = await Promise.all([
    database.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: {
        id: true,
        number: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        totalInCents: true,
        currency: true,
        createdAt: true,
        items: {
          take: 3,
          select: {
            id: true,
            productName: true,
            variantName: true,
            quantity: true,
            product: { select: { images: true } },
          },
        },
        _count: { select: { items: true } },
      },
    }),
    database.order.count({ where }),
  ]);
  response.json({
    customer: {
      firstName: session.customer.firstName,
      lastName: session.customer.lastName,
      email: session.customer.email,
    },
    orders,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit)),
    },
  });
});

storefrontRouter.get("/:slug/customer-auth/session", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const tenant = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { id: true },
  });
  if (!tenant) throw new HttpError(404, "Tienda no encontrada");
  const session = await requireCustomerSession(
    tenant.id,
    request.get("x-customer-session"),
  );
  response.json({
    customer: {
      firstName: session.customer.firstName,
      lastName: session.customer.lastName,
      email: session.customer.email,
    },
  });
});

storefrontRouter.delete("/:slug/customer-auth/session", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const tenant = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { id: true },
  });
  if (!tenant) throw new HttpError(404, "Tienda no encontrada");
  const token = request.get("x-customer-session");
  if (token)
    await database.customerSession.deleteMany({
      where: { tenantId: tenant.id, tokenHash: hashAccountToken(token) },
    });
  response.status(204).send();
});

storefrontRouter.get("/:slug/products/:productSlug/metadata", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const productSlug = tenantSlug.parse(request.params.productSlug);
  const product = await database.product.findFirst({
    where: { tenant: { slug, status: "ACTIVE" }, slug: productSlug, active: true },
    select: {
      name: true,
      description: true,
      images: true,
      tenant: { select: { name: true, slug: true, settings: { select: { description: true, logoUrl: true, bannerUrl: true } } } },
    },
  });
  if (!product) throw new HttpError(404, "Producto no encontrado");
  response.setHeader("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=600");
  response.json({ product: { name: product.name, description: product.description, images: product.images }, store: product.tenant });
});

storefrontRouter.get("/:slug/purchase-receipt", purchaseReceiptLimiter, async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const token = request.query.token;
  if (typeof token !== "string" || !/^[\w-]{43}$/.test(token)) throw new HttpError(404, "El enlace del comprobante no está disponible");
  const share = await database.purchaseReceiptShare.findFirst({
    where: {
      tokenHash: hashOpaqueToken(token), expiresAt: { gt: new Date() },
      order: { ...paidSale, tenant: { slug, status: "ACTIVE" } },
    },
    select: { order: { select: purchaseReceiptSelection } },
  });
  if (!share) throw new HttpError(404, "El enlace del comprobante no está disponible o venció");
  await sendPurchaseReceipt(response, share.order);
});

storefrontRouter.get(
  "/:slug/products/:productSlug",
  async (request, response) => {
    const slug = tenantSlug.parse(request.params.slug);
    const productSlug = tenantSlug.parse(request.params.productSlug);
    const store = await database.tenant.findFirst({
      where: { slug, status: "ACTIVE" },
      select: {
        name: true,
        slug: true,
        settings: { select: publicSettingsSelection },
        mercadoPagoConnection: { select: { tenantId: true } },
        memberships: { where: { role: "OWNER" }, select: { user: { select: { emailVerifiedAt: true } } } },
        shippingZones: {
          where: { active: true },
          select: {
            id: true,
            name: true,
            postalPrefixes: true,
            methods: {
              where: { active: true },
              select: {
                id: true,
                name: true,
                priceInCents: true,
                estimatedDays: true,
                estimatedDaysMin: true,
                estimatedDaysMax: true,
                minimumOrderInCents: true,
                freeShippingThresholdInCents: true,
                carrierCode: true,
                carrierName: true,
                trackingUrlTemplate: true,
              },
              orderBy: { priceInCents: "asc" },
            },
          },
          orderBy: { name: "asc" },
        },
        pickupLocations: {
          where: { active: true },
          select: { id: true, name: true, address: true, city: true, province: true, postalCode: true, mapsUrl: true, phone: true, openingHours: true, instructions: true, preparationMinutes: true },
          orderBy: { name: "asc" },
        },
      },
    });

    if (!store) throw new HttpError(404, "Tienda no encontrada");

    const product = await database.product.findFirst({
      where: { tenant: { slug }, slug: productSlug, active: true },
      select: productSelection,
    });

    if (!product) throw new HttpError(404, "Producto no encontrado");
    const tenantId = (await database.tenant.findUnique({
      where: { slug },
      select: { id: true },
    }))!.id;
    await database.analyticsEvent.create({
      data: {
        tenantId,
        type: "PRODUCT_VIEW",
        productId: product.id,
        sessionId: request.get("x-store-session")?.slice(0, 100),
      },
    });
    const ownerVerified = store.memberships.some(({ user }) => Boolean(user.emailVerifiedAt));
    const { mercadoPagoConnection, memberships: _memberships, ...publicStore } = store;
    response.set("Cache-Control", "no-cache");
    response.json({
      store: {
        ...publicStore,
        settings: storefrontSettings(publicStore.settings),
        paymentMethods: {
          bankTransfer: ownerVerified && Boolean(store.settings?.bankTransferEnabled),
          mercadoPago: Boolean(
            ownerVerified && mercadoPagoConnection && store.settings?.currency === "ARS",
          ),
          cashOnPickup: ownerVerified && Boolean(store.settings?.cashOnPickupEnabled),
        },
      },
      product,
    });
  },
);

storefrontRouter.post("/:slug/events", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const input = analyticsEventSchema.parse(request.body);
  const tenant = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { id: true },
  });
  if (!tenant) throw new HttpError(404, "Tienda no encontrada");
  if (
    input.productId &&
    !(await database.product.findFirst({
      where: { id: input.productId, tenantId: tenant.id, active: true },
    }))
  )
    throw new HttpError(400, "Producto inválido");
  await database.analyticsEvent.create({
    data: { tenantId: tenant.id, ...input },
  });
  response.status(204).send();
});

storefrontRouter.post("/:slug/shipping-quotes", shippingQuoteLimiter, async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const input = shippingQuoteSchema.parse(request.body);
  const tenant = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { id: true, settings: { select: { storewideDiscountEnabled: true, storewideDiscountPercentage: true } } },
  });
  if (!tenant) throw new HttpError(404, "Tienda no encontrada");
  const storewideDiscountPercentage = tenant.settings?.storewideDiscountEnabled ? tenant.settings.storewideDiscountPercentage : 0;
  const productIds = [...new Set(input.items.map(({ productId }) => productId))];
  const variantIds = [...new Set(input.items.flatMap(({ variantId }) => variantId ? [variantId] : []))];
  const [products, variants, zones] = await Promise.all([
    database.product.findMany({
      where: { tenantId: tenant.id, id: { in: productIds }, active: true },
      select: { id: true, categoryId: true, priceInCents: true, weightInGrams: true, widthInMm: true, heightInMm: true, lengthInMm: true },
    }),
    variantIds.length ? database.productVariant.findMany({
      where: { tenantId: tenant.id, id: { in: variantIds }, active: true },
      select: { id: true, productId: true, priceInCents: true, weightInGrams: true, widthInMm: true, heightInMm: true, lengthInMm: true },
    }) : [],
    database.shippingZone.findMany({
      where: { tenantId: tenant.id, active: true },
      include: { methods: { where: { active: true } } },
    }),
  ]);
  if (products.length !== productIds.length || variants.length !== variantIds.length) throw new HttpError(409, "Uno o más productos ya no están disponibles");
  const productById = new Map(products.map((product) => [product.id, product]));
  const variantById = new Map(variants.map((variant) => [variant.id, variant]));
  let subtotalInCents = 0;
  const lines = input.items.map((item) => {
    const product = productById.get(item.productId)!;
    const variant = item.variantId ? variantById.get(item.variantId) : null;
    if (variant && variant.productId !== product.id) throw new HttpError(409, "La variante no pertenece al producto");
    subtotalInCents += priceAfterPercentage(variant?.priceInCents ?? product.priceInCents, storewideDiscountPercentage) * item.quantity;
    return {
      productId: product.id,
      categoryId: product.categoryId,
      quantity: item.quantity,
      weightInGrams: variant?.weightInGrams ?? product.weightInGrams,
      widthInMm: variant?.widthInMm ?? product.widthInMm,
      heightInMm: variant?.heightInMm ?? product.heightInMm,
      lengthInMm: variant?.lengthInMm ?? product.lengthInMm,
    };
  });
  const result = calculateShippingQuotes({
    zones,
    lines,
    destination: input.destination,
    merchandiseInCents: Math.max(0, subtotalInCents - Math.min(subtotalInCents, input.discountInCents)),
  });
  response.set("Cache-Control", "no-store");
  response.json(result);
});

storefrontRouter.get("/:slug/coupons/:code", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const code = String(request.params.code).trim().toUpperCase();
  const subtotal = Number(request.query.subtotal ?? 0);
  const now = new Date();
  const coupon = await database.coupon.findFirst({
    where: {
      tenant: { slug, status: "ACTIVE" },
      code,
      active: true,
      OR: [{ startsAt: null }, { startsAt: { lte: now } }],
      AND: [{ OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
    },
  });
  if (
    !coupon ||
    (coupon.maximumUses !== null && coupon.usedCount >= coupon.maximumUses) ||
    subtotal < coupon.minimumInCents
  )
    throw new HttpError(404, "Cupón no disponible");
  const discountInCents =
    coupon.type === "PERCENTAGE"
      ? Math.floor((subtotal * coupon.value) / 100)
      : Math.min(subtotal, coupon.value);
  response.json({
    coupon: { code: coupon.code, name: coupon.name, type: coupon.type, value: coupon.value, minimumInCents: coupon.minimumInCents, discountInCents },
  });
});

storefrontRouter.post("/:slug/carts", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const input = abandonedCartSchema.parse(request.body);
  const tenant = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    include: { subscription: { include: { plan: true } } },
  });
  if (!tenant) throw new HttpError(404, "Tienda no encontrada");
  if (!tenant.subscription?.plan.features.includes("ABANDONED_CART_RECOVERY"))
    return void response.status(204).send();
  const products = await database.product.findMany({
    where: {
      tenantId: tenant.id,
      id: { in: input.items.map(({ productId }) => productId) },
      active: true,
    },
    select: { id: true, priceInCents: true },
  });
  if (
    products.length !==
    new Set(input.items.map(({ productId }) => productId)).size
  )
    throw new HttpError(400, "El carrito contiene productos inválidos");
  const prices = new Map(
    products.map((product) => [product.id, product.priceInCents]),
  );
  const cart = await database.cart.create({
    data: {
      tenantId: tenant.id,
      status: "ABANDONED",
      recoveryEmail: input.email,
      recoveryTokenHash: randomBytes(32).toString("hex"),
      abandonedAt: new Date(),
      items: {
        create: input.items.map((item) => ({
          tenantId: tenant.id,
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
          unitPriceInCents: prices.get(item.productId)!,
        })),
      },
    },
    select: { id: true },
  });
  response.status(201).json({ cart });
});

storefrontRouter.post("/:slug/orders", checkoutLimiter, async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  let input = checkoutSchema.parse(request.body);
  const customerSessionToken = request.get("x-customer-session");
  if (customerSessionToken) {
    const tenant = await database.tenant.findFirst({
      where: { slug, status: "ACTIVE" },
      select: { id: true },
    });
    if (!tenant) throw new HttpError(404, "Tienda no encontrada");
    const session = await requireCustomerSession(tenant.id, customerSessionToken);
    input = {
      ...input,
      customer: {
        ...input.customer,
        email: session.customer.email,
        firstName: session.customer.firstName,
        lastName: session.customer.lastName,
        phone: input.customer.phone || session.customer.phone || "",
      },
    };
  }
  const publicToken = randomBytes(32).toString("base64url");

  const createOrder = () =>
    database.$transaction(
      async (transaction) => {
        const tenant = await transaction.tenant.findFirst({
          where: { slug, status: "ACTIVE" },
          select: {
            id: true,
            settings: true,
            mercadoPagoConnection: { select: { tenantId: true } },
            memberships: { where: { role: "OWNER" }, select: { user: { select: { emailVerifiedAt: true } } } },
          },
        });
        if (!tenant) throw new HttpError(404, "Tienda no encontrada");
        if (!tenant.memberships.some(({ user }) => Boolean(user.emailVerifiedAt))) {
          throw new HttpError(409, "La tienda debe verificar el email de su propietario antes de recibir pedidos");
        }
        const storewideDiscountPercentage = tenant.settings?.storewideDiscountEnabled ? tenant.settings.storewideDiscountPercentage : 0;
        if (input.expectedStorewideDiscountPercentage !== undefined && input.expectedStorewideDiscountPercentage !== storewideDiscountPercentage) {
          throw new HttpError(409, "La promoción de la tienda cambió. Actualizá la página para ver el total antes de confirmar.");
        }

        if (
          input.paymentMethod === "BANK_TRANSFER" &&
          !(
            tenant.settings?.bankTransferEnabled &&
            tenant.settings.bankAlias &&
            tenant.settings.bankHolder
          )
        )
          throw new HttpError(
            409,
            "La transferencia bancaria no está disponible en esta tienda",
          );
        if (
          input.paymentMethod === "MERCADO_PAGO" &&
          !tenant.mercadoPagoConnection
        ) {
          throw new HttpError(
            409,
            "Mercado Pago no está disponible en esta tienda",
          );
        }
        if (
          input.paymentMethod === "MERCADO_PAGO" &&
          tenant.settings?.currency !== "ARS"
        ) {
          throw new HttpError(
            409,
            "Mercado Pago está disponible solamente para pedidos en ARS",
          );
        }
        if (
          input.paymentMethod === "CASH" &&
          (!tenant.settings?.cashOnPickupEnabled || input.fulfillmentType !== "PICKUP")
        )
          throw new HttpError(
            409,
            "El pago en efectivo está disponible solamente para retiro en local",
          );

        await transaction.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenant.id} FOR UPDATE`;

        const subscription = await transaction.subscription.findUnique({
          where: { tenantId: tenant.id },
          include: { plan: true },
        });
        if (!subscription)
          throw new HttpError(409, "La tienda no tiene un plan asignado");
        assertSubscriptionWritable(
          subscription.status,
          subscription.trialEndsAt,
          subscription,
        );
        const productIds = input.items.map(({ productId }) => productId);
        const products = await transaction.product.findMany({
          where: { tenantId: tenant.id, id: { in: productIds }, active: true },
          select: {
            id: true,
            sku: true,
            name: true,
            images: true,
            categoryId: true,
            priceInCents: true,
            bankTransferPriceInCents: true,
            cashPriceInCents: true,
            stock: true,
            weightInGrams: true,
            widthInMm: true,
            heightInMm: true,
            lengthInMm: true,
          },
        });
        if (products.length !== new Set(productIds).size) {
          throw new HttpError(
            409,
            "Uno o más productos ya no están disponibles",
          );
        }

        const variantIds = input.items.flatMap(({ variantId }) =>
          variantId ? [variantId] : [],
        );
        const variants = variantIds.length
          ? await transaction.productVariant.findMany({
              where: {
                tenantId: tenant.id,
                id: { in: variantIds },
                active: true,
              },
              select: {
                id: true,
                productId: true,
                sku: true,
                name: true,
                priceInCents: true,
                bankTransferPriceInCents: true,
                cashPriceInCents: true,
                stock: true,
                weightInGrams: true,
                widthInMm: true,
                heightInMm: true,
                lengthInMm: true,
              },
            })
          : [];
        if (variants.length !== new Set(variantIds).size)
          throw new HttpError(
            409,
            "Una o más variantes ya no están disponibles",
          );

        const productById = new Map(
          products.map((product) => [product.id, product]),
        );
        const variantById = new Map(
          variants.map((variant) => [variant.id, variant]),
        );
        const lines = input.items.map((item) => {
          const product = productById.get(item.productId)!;
          const variant = item.variantId
            ? variantById.get(item.variantId)
            : undefined;
          if (variant && variant.productId !== product.id)
            throw new HttpError(409, "La variante no pertenece al producto");
          const availableStock = variant?.stock ?? product.stock;
          const listUnitPriceInCents = variant?.priceInCents ?? product.priceInCents;
          if (availableStock < item.quantity) {
            throw new HttpError(
              409,
              `No hay stock suficiente de ${product.name}`,
            );
          }
          return {
            product,
            variant,
            sku: variant?.sku ?? product.sku,
            listUnitPriceInCents,
            bankTransferPriceInCents: variant
              ? variant.bankTransferPriceInCents ?? product.bankTransferPriceInCents
              : product.bankTransferPriceInCents,
            cashPriceInCents: variant
              ? variant.cashPriceInCents ?? product.cashPriceInCents
              : product.cashPriceInCents,
            quantity: item.quantity,
            subtotalInCents: listUnitPriceInCents * item.quantity,
          };
        });

        for (const line of lines) {
          const updated = line.variant
            ? await transaction.productVariant.updateMany({
                where: {
                  id: line.variant.id,
                  tenantId: tenant.id,
                  active: true,
                  stock: { gte: line.quantity },
                },
                data: { stock: { decrement: line.quantity } },
              })
            : await transaction.product.updateMany({
                where: {
                  id: line.product.id,
                  tenantId: tenant.id,
                  active: true,
                  stock: { gte: line.quantity },
                },
                data: { stock: { decrement: line.quantity } },
              });
          if (updated.count !== 1)
            throw new HttpError(409, `Cambió el stock de ${line.product.name}`);
        }

        const lastOrder = await transaction.order.findFirst({
          where: { tenantId: tenant.id },
          orderBy: { number: "desc" },
          select: { number: true },
        });
        const customer = await transaction.customer.upsert({
          where: {
            tenantId_email: {
              tenantId: tenant.id,
              email: input.customer.email,
            },
          },
          update: {
            firstName: input.customer.firstName,
            lastName: input.customer.lastName,
            phone: input.customer.phone,
          },
          create: {
            tenantId: tenant.id,
            email: input.customer.email,
            firstName: input.customer.firstName,
            lastName: input.customer.lastName,
            phone: input.customer.phone,
          },
        });
        const subtotalInCents = lines.reduce(
          (total, line) => total + line.subtotalInCents,
          0,
        );
        const now = new Date();
        const coupon = input.couponCode
          ? await transaction.coupon.findFirst({
              where: {
                tenantId: tenant.id,
                code: input.couponCode,
                active: true,
                OR: [{ startsAt: null }, { startsAt: { lte: now } }],
                AND: [{ OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
              },
            })
          : null;
        const pricedLines = applyPaymentPricing({
          lines,
          paymentMethod: input.paymentMethod,
          settings: {
            bankTransferDiscountPercentage: tenant.settings?.bankTransferDiscountPercentage ?? 0,
            cashDiscountPercentage: tenant.settings?.cashDiscountPercentage ?? 0,
            paymentDiscountsCombinableWithCoupons: tenant.settings?.paymentDiscountsCombinableWithCoupons ?? true,
            storewideDiscountPercentage,
          },
          hasCoupon: Boolean(coupon),
        });
        const storewideDiscountInCents = pricedLines.reduce((total, line) => total + line.storewideDiscountInCents, 0);
        const promotionSubtotal = subtotalInCents - storewideDiscountInCents;
        if (
          input.couponCode &&
          (!coupon || promotionSubtotal < coupon.minimumInCents ||
            (coupon.maximumUses !== null && coupon.usedCount >= coupon.maximumUses))
        )
          throw new HttpError(409, "El cupón ya no está disponible");
        const couponDiscountInCents = coupon
          ? coupon.type === "PERCENTAGE"
            ? Math.floor((promotionSubtotal * coupon.value) / 100)
            : Math.min(promotionSubtotal, coupon.value)
          : 0;
        const paymentDiscountInCents = pricedLines.reduce((total, line) => total + line.paymentDiscountInCents, 0);
        const discountInCents = storewideDiscountInCents + Math.min(
          couponDiscountInCents,
          promotionSubtotal - paymentDiscountInCents,
        );
        const pickupLocation = input.fulfillmentType === "PICKUP"
          ? await transaction.pickupLocation.findFirst({
              where: { id: input.pickupLocationId!, tenantId: tenant.id, active: true },
            })
          : null;
        if (input.fulfillmentType === "PICKUP" && !pickupLocation)
          throw new HttpError(409, "El punto de retiro ya no está disponible");
        if (input.fulfillmentType === "DELIVERY" && !input.shippingMethodId)
          throw new HttpError(
            409,
            "Elegí un método de envío para conocer el costo antes de pagar",
          );
        const shipping = input.fulfillmentType === "DELIVERY" && input.shippingMethodId
          ? await transaction.shippingMethod.findFirst({
              where: {
                id: input.shippingMethodId,
                tenantId: tenant.id,
                active: true,
                zone: { active: true },
              },
              include: { zone: true },
            })
          : null;
        if (input.shippingMethodId && !shipping)
          throw new HttpError(409, "El método de envío ya no está disponible");
        const merchandiseAfterDiscount = Math.max(
          0,
          subtotalInCents - discountInCents - paymentDiscountInCents,
        );
        const shippingQuoteResult = shipping ? calculateShippingQuotes({
          zones: await transaction.shippingZone.findMany({
            where: { tenantId: tenant.id, active: true },
            include: { methods: { where: { active: true } } },
          }),
          lines: lines.map(({ product, variant, quantity }) => ({
            productId: product.id,
            categoryId: product.categoryId,
            quantity,
            weightInGrams: variant?.weightInGrams ?? product.weightInGrams,
            widthInMm: variant?.widthInMm ?? product.widthInMm,
            heightInMm: variant?.heightInMm ?? product.heightInMm,
            lengthInMm: variant?.lengthInMm ?? product.lengthInMm,
          })),
          destination: {
            countryCode: "AR",
            province: input.customer.province ?? "",
            city: input.customer.city ?? "",
            postalCode: input.customer.postalCode ?? "",
          },
          merchandiseInCents: merchandiseAfterDiscount,
        }) : null;
        const selectedShippingQuote = shippingQuoteResult?.quotes.find(({ id }) => id === shipping?.id) ?? null;
        if (shipping && !selectedShippingQuote) {
          const minimum = shippingQuoteResult?.minimumOrderInCents;
          if (minimum) {
            const currency = tenant.settings?.currency ?? "ARS";
            throw new HttpError(409, `Para el envío a domicilio, la compra mínima es de ${formatNotificationTotal(minimum, currency)}. Te faltan ${formatNotificationTotal(minimum - merchandiseAfterDiscount, currency)} en productos después de descuentos.`);
          }
          throw new HttpError(409, "El método de envío no está disponible para este carrito, localidad o código postal");
        }
        const shippingInCents = input.fulfillmentType === "DELIVERY"
          ? selectedShippingQuote?.priceInCents ?? 0
          : 0;
        const shippingAddress = input.fulfillmentType === "DELIVERY"
          ? input.customer.shippingAddress ?? [
              `${input.customer.street} ${input.customer.streetNumber}`,
              input.customer.apartment,
              input.customer.city,
              input.customer.province,
            ].filter(Boolean).join(", ")
          : null;
        const totalInCents = Math.max(
          0,
          subtotalInCents - discountInCents - paymentDiscountInCents + shippingInCents,
        );
        if (coupon)
          await transaction.coupon.update({
            where: { id: coupon.id },
            data: { usedCount: { increment: 1 } },
          });
        const reservationMinutes =
          input.paymentMethod === "BANK_TRANSFER" || input.paymentMethod === "CASH"
            ? (tenant.settings?.bankReservationHours ?? 24) * 60
            : 30;
    const order = await transaction.order.create({
          data: {
            tenantId: tenant.id,
            customerId: customer.id,
            number: (lastOrder?.number ?? 0) + 1,
            paymentMethod: input.paymentMethod,
            publicTokenHash: hashOpaqueToken(publicToken),
            stockStatus: "RESERVED",
            stockExpiresAt: new Date(
              Date.now() + reservationMinutes * 60 * 1000,
            ),
            customerEmail: customer.email,
            customerName: `${customer.firstName} ${customer.lastName}`,
            customerPhone: customer.phone,
            shippingAddress,
            notes: input.customer.notes ?? null,
            currency: tenant.settings?.currency ?? "ARS",
            subtotalInCents,
            discountInCents,
            paymentDiscountInCents,
            paymentPricingSnapshot: {
              method: input.paymentMethod,
              bankTransferDiscountPercentage: tenant.settings?.bankTransferDiscountPercentage ?? 0,
              cashDiscountPercentage: tenant.settings?.cashDiscountPercentage ?? 0,
              combinableWithCoupons: tenant.settings?.paymentDiscountsCombinableWithCoupons ?? true,
              storewideDiscountPercentage,
              storewideDiscountInCents,
            },
            couponCode: coupon?.code,
            shippingInCents,
            shippingMethod: shipping?.name,
            shippingPostalCode: input.fulfillmentType === "DELIVERY" ? input.customer.postalCode?.replace(/\s+/g, "").toUpperCase() : null,
            shippingZoneName: shipping?.zone.name ?? null,
            shippingEstimatedDaysMin: selectedShippingQuote?.estimatedDaysMin ?? null,
            shippingEstimatedDaysMax: selectedShippingQuote?.estimatedDaysMax ?? null,
            shippingFreeThresholdInCents: shipping?.freeShippingThresholdInCents ?? null,
            shippingCarrierCode: shipping?.carrierCode ?? null,
            shippingCarrierName: shipping?.carrierName ?? null,
            shippingTrackingUrlTemplate: shipping?.trackingUrlTemplate ?? null,
            shippingPricingType: selectedShippingQuote?.pricingType ?? null,
            shippingChargeableWeightGrams: selectedShippingQuote?.chargeableWeightInGrams ?? null,
            shippingQuoteSnapshot: selectedShippingQuote ?? undefined,
            shippingPolicySnapshot: tenant.settings?.shippingPolicy ?? null,
            returnPolicySnapshot: tenant.settings?.returnPolicy ?? null,
            fulfillmentType: input.fulfillmentType,
            pickupLocationName: pickupLocation?.name ?? null,
            pickupAddress: pickupLocation ? `${pickupLocation.address}, ${pickupLocation.city}, ${pickupLocation.province}${pickupLocation.postalCode ? ` (${pickupLocation.postalCode})` : ""}` : null,
            pickupMapsUrl: pickupLocation?.mapsUrl ?? null,
            pickupOpeningHours: pickupLocation?.openingHours ?? null,
            pickupInstructions: pickupLocation?.instructions ?? null,
            pickupPhone: pickupLocation?.phone ?? null,
            totalInCents,
          },
      select: {
            id: true,
            number: true,
            status: true,
            paymentStatus: true,
            totalInCents: true,
            currency: true,
      },
    });
    await transaction.cart.updateMany({ where: { tenantId: tenant.id, recoveryEmail: customer.email, status: "ABANDONED" }, data: { status: "CONVERTED", recoveredAt: new Date() } });
        await transaction.orderItem.createMany({
          data: pricedLines.map((line) => ({
            tenantId: tenant.id,
            orderId: order.id,
            productId: line.product.id,
            variantId: line.variant?.id,
            sku: line.sku,
            productName: line.product.name,
            productImageUrl: line.product.images[0],
            variantName: line.variant?.name,
            quantity: line.quantity,
            listUnitPriceInCents: line.listUnitPriceInCents,
            unitPriceInCents: line.unitPriceInCents,
            paymentDiscountInCents: line.paymentDiscountInCents,
            subtotalInCents: line.unitPriceInCents * line.quantity,
          })),
        });
        await transaction.paymentAttempt.create({
          data: {
            tenantId: tenant.id,
            orderId: order.id,
            provider: input.paymentMethod,
            idempotencyKey: randomUUID(),
            amountInCents: totalInCents,
            currency: tenant.settings?.currency ?? "ARS",
          },
        });
        await transaction.orderStatusHistory.create({
          data: {
            tenantId: tenant.id,
            orderId: order.id,
            status: "PENDING",
            note: "Pedido creado y stock reservado",
          },
        });
        await dispatchTenantNotification({
          tenantId: tenant.id,
          event: "ORDER_CREATED",
          recipient: input.customer.email,
          actionUrl: `/tienda/${slug}/pedido/${order.id}?token=${encodeURIComponent(publicToken)}`,
          orderId: order.id,
        }, transaction);
        if (input.paymentMethod !== "MERCADO_PAGO") {
          await notifyMerchantOfOrder({ ...order, tenantId: tenant.id, paymentMethod: input.paymentMethod }, transaction);
        }

        return {
          tenantId: tenant.id,
          order,
          payment:
            input.paymentMethod === "BANK_TRANSFER"
              ? {
                  method: "BANK_TRANSFER" as const,
                  bankName: tenant.settings?.bankName ?? null,
                  alias: tenant.settings?.bankAlias ?? null,
                  holder: tenant.settings?.bankHolder ?? null,
                  cvu: tenant.settings?.bankCvu ?? null,
                  cuit: tenant.settings?.bankCuit ?? null,
                  reservationHours: tenant.settings?.bankReservationHours ?? 24,
                }
              : input.paymentMethod === "CASH"
                ? {
                    method: "CASH" as const,
                    reservationHours: tenant.settings?.bankReservationHours ?? 24,
                  }
                : { method: "MERCADO_PAGO" as const },
        };
      },
      { isolationLevel: "Serializable" },
    );

  let result: Awaited<ReturnType<typeof createOrder>> | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      result = await createOrder();
      break;
    } catch (error) {
      if ((error as { code?: string }).code !== "P2034" || attempt === 2)
        throw error;
    }
  }

  if (!result) throw new HttpError(500, "No se pudo crear el pedido");
  const mercadoPago =
    result.payment.method === "MERCADO_PAGO"
      ? await createCheckoutPreference(result.order.id, result.tenantId)
      : null;
  response.status(201).json({
    order: result.order,
    orderToken: publicToken,
    payment: mercadoPago
      ? { method: "MERCADO_PAGO", ...mercadoPago }
      : result.payment,
  });
});

storefrontRouter.get("/:slug/orders/:orderId", async (request, response) => {
  const slug = tenantSlug.parse(request.params.slug);
  const tenant = await database.tenant.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { id: true },
  });
  if (!tenant) throw new HttpError(404, "Tienda no encontrada");
  const order = await requirePublicOrder(
    tenant.id,
    String(request.params.orderId),
    request.get("x-order-token"),
    request.get("x-customer-session"),
  );
  response.json({
    order: {
      id: order.id,
      number: order.number,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      stockExpiresAt: order.stockExpiresAt,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      currency: order.currency,
      subtotalInCents: order.subtotalInCents,
      discountInCents: order.discountInCents,
      paymentDiscountInCents: order.paymentDiscountInCents,
      shippingInCents: order.shippingInCents,
      totalInCents: order.totalInCents,
      shippingAddress: order.shippingAddress,
      shippingMethod: order.shippingMethod,
      shippingZoneName: order.shippingZoneName,
      shippingEstimatedDaysMin: order.shippingEstimatedDaysMin,
      shippingEstimatedDaysMax: order.shippingEstimatedDaysMax,
      shippingPolicy: order.shippingPolicySnapshot,
      returnPolicy: order.returnPolicySnapshot,
      fulfillmentType: order.fulfillmentType,
      pickup: order.fulfillmentType === "PICKUP" ? {
        name: order.pickupLocationName,
        address: order.pickupAddress,
        mapsUrl: order.pickupMapsUrl,
        openingHours: order.pickupOpeningHours,
        instructions: order.pickupInstructions,
        phone: order.pickupPhone,
        readyAt: order.pickupReadyAt,
        completedAt: order.pickupCompletedAt,
      } : null,
      items: order.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        variantId: item.variantId,
        productName: item.productName,
        variantName: item.variantName,
        quantity: item.quantity,
        listUnitPriceInCents: item.listUnitPriceInCents,
        unitPriceInCents: item.unitPriceInCents,
        paymentDiscountInCents: item.paymentDiscountInCents,
        subtotalInCents: item.subtotalInCents,
        image: item.productImageUrl ?? item.product?.images[0] ?? null,
        productSlug: item.product?.slug ?? null,
      })),
      customer: {
        email: order.customer?.email ?? order.customerEmail,
        firstName:
          order.customer?.firstName ?? order.customerName.split(" ")[0] ?? "",
        lastName:
          order.customer?.lastName ??
          order.customerName.split(" ").slice(1).join(" "),
        hasAccount: Boolean(order.customer?.passwordHash),
      },
      receipt: order.paymentReceipt
        ? {
            originalName: order.paymentReceipt.originalName,
            updatedAt: order.paymentReceipt.updatedAt,
          }
        : null,
      shipment: order.shipment
        ? {
            carrier: order.shipment.carrier,
            trackingCode: order.shipment.trackingCode,
            trackingUrl: order.shipment.trackingUrl,
            estimatedDelivery: order.shipment.estimatedDelivery,
            shippedAt: order.shipment.shippedAt,
            deliveredAt: order.shipment.deliveredAt,
          }
        : null,
      statusHistory: order.statusHistory.map(({ status, note, createdAt }) => ({
        status,
        note,
        createdAt,
      })),
    },
  });
});

storefrontRouter.post(
  "/:slug/orders/:orderId/mercadopago",
  checkoutLimiter,
  async (request, response) => {
    const slug = tenantSlug.parse(request.params.slug);
    const tenant = await database.tenant.findFirst({
      where: { slug, status: "ACTIVE" },
      select: { id: true },
    });
    if (!tenant) throw new HttpError(404, "Tienda no encontrada");
    const order = await requirePublicOrder(
      tenant.id,
      String(request.params.orderId),
      request.get("x-order-token"),
      request.get("x-customer-session"),
    );
    if (order.paymentMethod !== "MERCADO_PAGO")
      throw new HttpError(400, "El pedido usa otro medio de pago");
    response.json({
      payment: await createCheckoutPreference(order.id, tenant.id),
    });
  },
);

storefrontRouter.post(
  "/:slug/orders/:orderId/cancel",
  checkoutLimiter,
  async (request, response) => {
    const slug = tenantSlug.parse(request.params.slug);
    const tenant = await database.tenant.findFirst({
      where: { slug, status: "ACTIVE" },
      select: { id: true },
    });
    if (!tenant) throw new HttpError(404, "Tienda no encontrada");
    const order = await requirePublicOrder(
      tenant.id,
      String(request.params.orderId),
      request.get("x-order-token"),
      request.get("x-customer-session"),
    );
    if (order.status !== "PENDING" || order.paymentStatus === "APPROVED")
      throw new HttpError(409, "El pedido ya no se puede cancelar desde el checkout");
    if (order.stockStatus !== "RESERVED")
      throw new HttpError(409, "La reserva del pedido ya no está activa");
    if (order.stockExpiresAt && order.stockExpiresAt <= new Date()) {
      const released = await releaseReservedOrder(
        tenant.id,
        order.id,
        "Reserva vencida antes de reconstruir la compra",
      );
      if (!released)
        throw new HttpError(409, "El estado del pedido cambió. Actualizalo antes de continuar");
      await database.paymentAttempt.updateMany({
        where: { tenantId: tenant.id, orderId: order.id, status: "PENDING" },
        data: { status: "CANCELLED", externalStatus: "reservation_expired" },
      });
      response.json({ cancelled: true, expired: true });
      return;
    }
    const cancelled = await releaseReservedOrder(
      tenant.id,
      order.id,
      "Cancelado por el comprador para elegir otro medio de pago",
    );
    if (!cancelled)
      throw new HttpError(409, "El estado del pedido cambió. Actualizalo antes de continuar");
    await database.paymentAttempt.updateMany({
      where: { tenantId: tenant.id, orderId: order.id, status: "PENDING" },
      data: { status: "CANCELLED", externalStatus: "cancelled_by_customer" },
    });
    response.json({ cancelled: true });
  },
);

storefrontRouter.post(
  "/:slug/orders/:orderId/receipt",
  orderReceiptUpload.single("receipt"),
  async (request, response) => {
    const slug = tenantSlug.parse(request.params.slug);
    const tenant = await database.tenant.findFirst({
      where: { slug, status: "ACTIVE" },
      select: { id: true },
    });
    if (!tenant) throw new HttpError(404, "Tienda no encontrada");
    const order = await requirePublicOrder(
      tenant.id,
      String(request.params.orderId),
      request.get("x-order-token"),
      request.get("x-customer-session"),
    );
    if (order.paymentMethod !== "BANK_TRANSFER")
      throw new HttpError(400, "El pedido usa otro medio de pago");
    if (order.stockStatus !== "RESERVED" || order.status !== "PENDING")
      throw new HttpError(409, "El pedido ya no acepta comprobantes");
    if (order.stockExpiresAt && order.stockExpiresAt <= new Date()) {
      await releaseReservedOrder(
        tenant.id,
        order.id,
        "Reserva de transferencia vencida",
      );
      throw new HttpError(409, "La reserva del pedido ya venció");
    }
    if (!request.file) throw new HttpError(400, "Adjuntá un comprobante");

    const { receipt } = await saveOrderTransferReceipt(order, request.file);
    response.json({ receipt });
  },
);
