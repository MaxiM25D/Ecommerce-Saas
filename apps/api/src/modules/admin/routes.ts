import { randomBytes } from "node:crypto";

import { Router } from "express";
import multer from "multer";

import { environment } from "../../config.js";
import { database } from "../../database.js";
import { HttpError } from "../../errors.js";
import { getBillingOverview } from "../../services/saas-billing.js";
import { dispatchTenantNotification } from "../../services/notifications.js";
import { formatNotificationTotal } from "../../services/notification-format.js";
import { orderReceiptUpload, saveOrderTransferReceipt } from "../../services/order-transfer-receipts.js";
import { paidSale, purchaseReceiptSelection, sendPurchaseReceipt, whatsappRecipient } from "../../services/purchase-receipts.js";
import { hashOpaqueToken } from "../../services/secret-vault.js";
import { nextCategorySku } from "../../services/product-skus.js";
import {
  getAuthContext,
  requireRoles,
  requireSession,
  requireVerifiedEmail,
} from "../auth/session.js";
import {
  assertSubscriptionWritable,
  requireWritableSubscription,
} from "../saas/limits.js";
import { assertPlanFeature } from "../saas/features.js";
import {
  addMemberSchema,
  createCategorySchema,
  createProductRequestSchema,
  customerListQuerySchema,
  dispatchOrderSchema,
  productImportModeSchema,
  productListQuerySchema,
  productSkuQuerySchema,
  restockContactsQuerySchema,
  restockRequestsQuerySchema,
  resourceIdSchema,
  updateCategorySchema,
  updateProductSchema,
  updateOrderSchema,
  updateOrderContactSchema,
  updateMemberSchema,
  updateStoreSchema,
} from "./schemas.js";

function buildTrackingUrl(template: string | null, trackingCode: string | null | undefined): string | null {
  if (!template) return null;
  const url = trackingCode
    ? template.replaceAll("{code}", encodeURIComponent(trackingCode.trim()))
    : template.replaceAll("{code}", "");
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}
import {
  getStoredReceiptAccess,
  uploadProductFiles,
  uploadStoreAssetFiles,
} from "../../services/storage.js";
import {
  sendShipmentEmail,
  sendTeamInvitationEmail,
} from "../../services/mail.js";
import {
  createAccountToken,
  developmentUrl,
  expiresInHours,
} from "../../services/account-tokens.js";
import { importProducts, previewProductImport } from "../../services/product-import.js";

export const adminRouter = Router();
const canManage = requireRoles("OWNER", "ADMIN");
const canManageTeam = requireRoles("OWNER");
const productImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 8 },
  fileFilter: (_request, file, callback) => {
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/avif"];
    if (!allowed.includes(file.mimetype))
      return callback(new HttpError(400, "Usá imágenes JPG, PNG, WEBP o AVIF"));
    callback(null, true);
  },
});
const productImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 2, parts: 3 },
  fileFilter: (_request, file, callback) => {
    const lowerName = file.originalname.toLowerCase();
    if (!lowerName.endsWith(".csv") && !lowerName.endsWith(".xlsx")) return callback(new HttpError(400, "Usá un archivo CSV o XLSX"));
    callback(null, true);
  },
});

adminRouter.use(requireSession);
adminRouter.use((request, response, next) => {
  if (["POST", "PATCH", "DELETE"].includes(request.method)) {
    void requireWritableSubscription(request, response, next);
    return;
  }
  next();
});

adminRouter.get("/dashboard", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const [
    categories,
    products,
    activeProducts,
    customers,
    orders,
    approvedRevenue,
    recentOrders,
  ] = await Promise.all([
    database.category.count({ where: { tenantId: tenant.id } }),
    database.product.count({ where: { tenantId: tenant.id } }),
    database.product.count({ where: { tenantId: tenant.id, active: true } }),
    database.customer.count({ where: { tenantId: tenant.id } }),
    database.order.count({ where: { tenantId: tenant.id } }),
    database.order.aggregate({
      where: { tenantId: tenant.id, paymentStatus: "APPROVED" },
      _sum: { totalInCents: true },
    }),
    database.order.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        number: true,
        customerName: true,
        totalInCents: true,
        status: true,
        paymentStatus: true,
        createdAt: true,
      },
    }),
  ]);

  response.json({
    metrics: {
      categories,
      products,
      activeProducts,
      customers,
      orders,
      approvedRevenueInCents: approvedRevenue._sum.totalInCents ?? 0,
    },
    recentOrders,
  });
});

adminRouter.get("/categories", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const categories = await database.category.findMany({
    where: { tenantId: tenant.id },
    orderBy: { name: "asc" },
    include: { _count: { select: { products: true, children: true } } },
  });
  response.json({ categories });
});

type CatalogTransaction = Parameters<Parameters<typeof database.$transaction>[0]>[0];

function withCatalogLock<T>(tenantId: string, action: (transaction: CatalogTransaction) => Promise<T>) {
  return database.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenantId} FOR UPDATE`;
    return action(transaction);
  });
}

async function validateParent(transaction: CatalogTransaction, tenantId: string, parentId: string, categoryId?: string) {
  if (parentId === categoryId) throw new HttpError(400, "Elegí otra categoría principal");
  const parent = await transaction.category.findUnique({
    where: { tenantId_id: { tenantId, id: parentId } },
    select: { parentId: true },
  });
  if (!parent) throw new HttpError(400, "La categoría principal no pertenece a la tienda activa");
  if (parent.parentId) throw new HttpError(400, "Las subcategorías deben depender de una categoría principal");
}

adminRouter.post("/categories", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const input = createCategorySchema.parse(request.body);

  try {
    const category = await withCatalogLock(tenant.id, async (transaction) => {
      if (input.parentId) await validateParent(transaction, tenant.id, input.parentId);
      return transaction.category.create({ data: { ...input, tenantId: tenant.id } });
    });
    response.status(201).json({ category });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      throw new HttpError(409, "Ya existe una categoría con ese slug");
    }
    throw error;
  }
});

adminRouter.patch("/categories/:id", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const input = updateCategorySchema.parse(request.body);
  try {
    const category = await withCatalogLock(tenant.id, async (transaction) => {
      const existing = await transaction.category.findUnique({
        where: { tenantId_id: { tenantId: tenant.id, id } },
        include: { _count: { select: { children: true } } },
      });
      if (!existing) throw new HttpError(404, "Categoría no encontrada");
      if (input.parentId) {
        await validateParent(transaction, tenant.id, input.parentId, id);
        if (existing._count.children) throw new HttpError(409, "Mové las subcategorías antes de cambiar la categoría principal");
      }
      return transaction.category.update({ where: { id }, data: input });
    });
    response.json({ category });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      throw new HttpError(409, "Ya existe una categoría con ese slug");
    }
    throw error;
  }
});

adminRouter.delete("/categories/:id", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  try {
  await withCatalogLock(tenant.id, async (transaction) => {
      const existing = await transaction.category.findUnique({
        where: { tenantId_id: { tenantId: tenant.id, id } },
        include: { _count: { select: { children: true, products: true } } },
      });
      if (!existing) throw new HttpError(404, "Categoría no encontrada");
      if (existing._count.children) throw new HttpError(409, "Mové o eliminá las subcategorías primero");
      if (existing._count.products) throw new HttpError(409, "No podés eliminar una categoría que contiene productos");
      await transaction.category.delete({ where: { id } });
    });
    response.status(204).send();
  } catch (error) {
    const { code, meta } = error as { code?: string; meta?: { code?: string } };
    if (code === "P2003" || (code === "P2010" && ["23001", "23503"].includes(meta?.code ?? ""))) {
      throw new HttpError(
        409,
        "No podés eliminar una categoría que contiene productos",
      );
    }
    throw error;
  }
});

adminRouter.get("/products", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const query = productListQuerySchema.parse(request.query);
  const where = {
    tenantId: tenant.id,
    ...(query.search ? { OR: [
      { name: { contains: query.search, mode: "insensitive" as const } },
      { sku: { contains: query.search, mode: "insensitive" as const } },
      { brand: { contains: query.search, mode: "insensitive" as const } },
    ] } : {}),
    ...(query.category === "NONE" ? { categoryId: null } : query.category !== "ALL"
      ? { category: { OR: [{ id: query.category }, { parentId: query.category }] } } : {}),
    ...(query.visibility === "ACTIVE" ? { active: true } : query.visibility === "HIDDEN" ? { active: false } : {}),
    ...(query.visibility === "STOCK_ARCHIVED" ? { active: false, stockArchivedAt: { not: null } } : {}),
  };
  const [products, total, all, active, lowStock, subscription] = await Promise.all([
    database.product.findMany({ where, orderBy: { createdAt: "desc" }, skip: (query.page - 1) * query.pageSize, take: query.pageSize, include: { category: { select: { id: true, name: true, slug: true } } } }),
    database.product.count({ where }),
    database.product.count({ where: { tenantId: tenant.id } }),
    database.product.count({ where: { tenantId: tenant.id, active: true } }),
    database.product.count({ where: { tenantId: tenant.id, stock: { lt: 5 } } }),
    database.subscription.findUnique({ where: { tenantId: tenant.id }, include: { plan: { select: { maxProducts: true } } } }),
  ]);
  response.json({
    products,
    pagination: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) },
    summary: { total: all, active, lowStock, limit: subscription?.plan.maxProducts ?? 0 },
  });
});

const restockPageSize = 20;

adminRouter.get("/products/restock-requests", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const { page } = restockRequestsQuerySchema.parse(request.query);
  const groups = await database.productStockAlert.groupBy({
    by: ["productId", "stockoutStartedAt"],
    where: { tenantId: tenant.id },
    _count: { id: true, email: true },
    orderBy: [{ _count: { id: "desc" } }, { stockoutStartedAt: "desc" }, { productId: "asc" }],
    skip: (page - 1) * restockPageSize,
    take: restockPageSize + 1,
  });
  const visibleGroups = groups.slice(0, restockPageSize);
  const products = await database.product.findMany({
    where: { tenantId: tenant.id, id: { in: visibleGroups.map(({ productId }) => productId) } },
    select: { id: true, name: true, sku: true, active: true, outOfStockSince: true, stockArchivedAt: true },
  });
  const byId = new Map(products.map((product) => [product.id, product]));
  const periods = visibleGroups.flatMap((group) => {
    const product = byId.get(group.productId);
    return product ? [{
      product, stockoutStartedAt: group.stockoutStartedAt,
      requests: group._count.id, contacts: group._count.email,
    }] : [];
  });
  response.set("Cache-Control", "private, no-store");
  response.json({ periods, hasMore: groups.length > restockPageSize });
});

adminRouter.get("/products/:id/restock-requests", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const productId = resourceIdSchema.parse(request.params.id);
  const { page, stockoutStartedAt } = restockContactsQuerySchema.parse(request.query);
  const contacts = await database.productStockAlert.findMany({
    where: { tenantId: tenant.id, productId, stockoutStartedAt, email: { not: null } },
    select: { id: true, email: true, customerName: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * restockPageSize,
    take: restockPageSize + 1,
  });
  response.set("Cache-Control", "private, no-store");
  response.json({ contacts: contacts.slice(0, restockPageSize), hasMore: contacts.length > restockPageSize });
});

const skuSequence = /^(.*?)(\d+)(\D*)$/;

adminRouter.get("/products/sku-suggestions", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const { sku, categoryId, productId } = productSkuQuerySchema.parse(request.query);
  const prefix = sku.match(skuSequence)?.[1] ?? sku;
  const numericPrefixes = Array.from("0123456789", (start) => ({ sku: { startsWith: start } }));
  const [recent, existing] = await Promise.all([
    database.product.findMany({
      where: {
        tenantId: tenant.id,
        ...(productId ? { id: { not: productId } } : {}),
        ...(prefix
          ? { sku: { startsWith: prefix.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const } }
          : { categoryId, ...(sku ? { OR: numericPrefixes } : {}) }),
      },
      select: { sku: true, name: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 5,
    }),
    sku ? database.product.findUnique({
      where: { tenantId_sku: { tenantId: tenant.id, sku } },
      select: { id: true },
    }) : null,
  ]);
  const sequence = recent[0]?.sku.match(skuSequence);
  let nextSku: string | null = null;
  if (sequence) {
    const [, before, digits, after] = sequence;
    const candidate = before + (BigInt(digits!) + 1n).toString().padStart(digits!.length, "0") + after;
    if (candidate.length <= 64 && !await database.product.findUnique({
      where: { tenantId_sku: { tenantId: tenant.id, sku: candidate } },
      select: { id: true },
    })) nextSku = candidate;
  }
  response.set("Cache-Control", "private, no-store");
  const category = !sku && !productId ? await findProductCategory(database, tenant.id, categoryId) : null;
  const automaticSku = category ? (await nextCategorySku(database, tenant.id, category)).sku : null;
  response.json({ recent, nextSku, automaticSku, inUse: Boolean(existing && existing.id !== productId) });
});

adminRouter.post("/products/import/preview", canManage, productImportUpload.single("file"), async (request, response) => {
  const file = request.file;
  if (!file) throw new HttpError(400, "Seleccioná un archivo CSV o XLSX");
  const mode = productImportModeSchema.parse(request.body.mode);
  response.json(await previewProductImport(getAuthContext(request).tenant.id, file, mode));
});

adminRouter.post("/products/import", canManage, productImportUpload.single("file"), async (request, response) => {
  const file = request.file;
  if (!file) throw new HttpError(400, "Seleccioná un archivo CSV o XLSX");
  const mode = productImportModeSchema.parse(request.body.mode);
  response.status(201).json(await importProducts(getAuthContext(request).tenant.id, file, mode));
});

adminRouter.post(
  "/uploads/products",
  canManage,
  productImageUpload.array("images", 8),
  async (request, response) => {
    const { tenant } = getAuthContext(request);
    const files = request.files as Express.Multer.File[] | undefined;
    if (!files?.length)
      throw new HttpError(400, "Seleccioná al menos una imagen");
    const images = await uploadProductFiles(files, tenant.id);
    response.status(201).json({ images });
  },
);

adminRouter.post(
  "/uploads/store-assets",
  canManage,
  productImageUpload.fields([
    { name: "logo", maxCount: 1 },
    { name: "banner", maxCount: 1 },
  ]),
  async (request, response) => {
    const { tenant } = getAuthContext(request);
    const files = request.files as
      | Record<string, Express.Multer.File[]>
      | undefined;
    const logo = files?.logo?.[0];
    const banner = files?.banner?.[0];
    if (!logo && !banner)
      throw new HttpError(400, "Seleccioná un logo o una portada");

    const [logoUrl, bannerUrl] = await Promise.all([
      logo
        ? uploadStoreAssetFiles([logo], tenant.id).then(([url]) => url)
        : Promise.resolve(undefined),
      banner
        ? uploadStoreAssetFiles([banner], tenant.id).then(([url]) => url)
        : Promise.resolve(undefined),
    ]);
    response.status(201).json({ logoUrl, bannerUrl });
  },
);

async function findProductCategory(
  client: Pick<typeof database, "category">,
  tenantId: string,
  categoryId: string | null | undefined,
) {
  if (!categoryId) return null;
  const category = await client.category.findUnique({
    where: { tenantId_id: { tenantId, id: categoryId } },
    select: { id: true, name: true },
  });
  if (!category)
    throw new HttpError(400, "La categoría no pertenece a la tienda activa");
  return category;
}

function assertSpecialPrices(input: {
  priceInCents: number;
  bankTransferPriceInCents?: number | null;
  cashPriceInCents?: number | null;
}) {
  if (input.bankTransferPriceInCents !== null && input.bankTransferPriceInCents !== undefined && input.bankTransferPriceInCents > input.priceInCents)
    throw new HttpError(400, "El precio por transferencia no puede superar al precio de lista");
  if (input.cashPriceInCents !== null && input.cashPriceInCents !== undefined && input.cashPriceInCents > input.priceInCents)
    throw new HttpError(400, "El precio en efectivo no puede superar al precio de lista");
}

adminRouter.post("/products", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const input = createProductRequestSchema.parse(request.body);
  assertSpecialPrices(input);

  try {
    const product = await withCatalogLock(tenant.id, async (transaction) => {
      const category = await findProductCategory(transaction, tenant.id, input.categoryId);
      const subscription = await transaction.subscription.findUnique({
        where: { tenantId: tenant.id },
        include: { plan: true },
      });
      if (!subscription)
        throw new HttpError(409, "La tienda no tiene un plan asignado");
      assertSubscriptionWritable(subscription.status, subscription.trialEndsAt, subscription);
      const productCount = await transaction.product.count({
        where: { tenantId: tenant.id },
      });
      if (productCount >= subscription.plan.maxProducts) {
        throw new HttpError(
          409,
          `Alcanzaste el límite de ${subscription.plan.maxProducts} productos del plan ${subscription.plan.name}`,
        );
      }
      let sku = input.sku;
      if (!sku) {
        if (!category) throw new HttpError(400, "Elegí una categoría para generar el SKU");
        const next = await nextCategorySku(transaction, tenant.id, category);
        sku = next.sku;
        await transaction.productSkuSequence.upsert({
          where: { tenantId_prefix: { tenantId: tenant.id, prefix: next.prefix } },
          create: { tenantId: tenant.id, prefix: next.prefix, lastNumber: next.lastNumber },
          update: { lastNumber: next.lastNumber },
        });
      }
      return transaction.product.create({
        data: {
          ...input,
          sku,
          categoryId: input.categoryId ?? null,
          tenantId: tenant.id,
        },
        include: { category: { select: { id: true, name: true, slug: true } } },
      });
    });
    response.status(201).json({ product });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      throw new HttpError(409, "El SKU o slug ya existe en esta tienda");
    }
    throw error;
  }
});

adminRouter.patch("/products/:id", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const input = updateProductSchema.parse(request.body);

  try {
    const product = await withCatalogLock(tenant.id, async (transaction) => {
      const where = { tenantId_id: { tenantId: tenant.id, id } };
      const existing = await transaction.product.findUnique({ where });
      if (!existing) throw new HttpError(404, "Producto no encontrado");
      assertSpecialPrices({
        priceInCents: input.priceInCents ?? existing.priceInCents,
        bankTransferPriceInCents: input.bankTransferPriceInCents === undefined ? existing.bankTransferPriceInCents : input.bankTransferPriceInCents,
        cashPriceInCents: input.cashPriceInCents === undefined ? existing.cashPriceInCents : input.cashPriceInCents,
      });
      await findProductCategory(transaction, tenant.id, input.categoryId);
      return transaction.product.update({
        where,
        data: input,
        include: { category: { select: { id: true, name: true, slug: true } } },
      });
    });
    response.json({ product });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      throw new HttpError(409, "El SKU o slug ya existe en esta tienda");
    }
    throw error;
  }
});

adminRouter.delete("/products/:id", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const existing = await database.product.findFirst({
    where: { id, tenantId: tenant.id },
  });
  if (!existing) throw new HttpError(404, "Producto no encontrado");

  try {
    await database.product.delete({ where: { id } });
    response.status(204).send();
  } catch (error) {
    if ((error as { code?: string }).code === "P2003") {
      throw new HttpError(
        409,
        "El producto tiene movimientos asociados; desactivalo en su lugar",
      );
    }
    throw error;
  }
});

adminRouter.get("/customers", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const { search, page, pageSize } = customerListQuerySchema.parse(
    request.query,
  );
  const where = {
    tenantId: tenant.id,
    ...(search
      ? {
          OR: [
            { firstName: { contains: search, mode: "insensitive" as const } },
            { lastName: { contains: search, mode: "insensitive" as const } },
            { email: { contains: search, mode: "insensitive" as const } },
            { phone: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };

  const [total, customers] = await Promise.all([
    database.customer.count({ where }),
    database.customer.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        phone: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { orders: true } },
      },
    }),
  ]);

  const totals = customers.length
    ? await database.order.groupBy({
        by: ["customerId"],
        where: {
          tenantId: tenant.id,
          customerId: { in: customers.map(({ id }) => id) },
          paymentStatus: "APPROVED",
        },
        _sum: { totalInCents: true },
      })
    : [];
  const totalByCustomer = new Map(
    totals.map(({ customerId, _sum }) => [customerId, _sum.totalInCents ?? 0]),
  );

  response.json({
    customers: customers.map((customer) => ({
      ...customer,
      approvedSpentInCents: totalByCustomer.get(customer.id) ?? 0,
    })),
    pagination: {
      page,
      pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / pageSize)),
    },
  });
});

adminRouter.get("/customers/:id", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const customer = await database.customer.findFirst({
    where: { id, tenantId: tenant.id },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      phone: true,
      createdAt: true,
      updatedAt: true,
      orders: {
        orderBy: [{ createdAt: "desc" }, { number: "desc" }],
        select: {
          id: true,
          number: true,
          status: true,
          paymentStatus: true,
          paymentReceipt: { select: { id: true } },
          totalInCents: true,
          currency: true,
          createdAt: true,
          _count: { select: { items: true } },
        },
      },
    },
  });
  if (!customer) throw new HttpError(404, "Cliente no encontrado");

  const approvedOrders = customer.orders.filter(
    ({ paymentStatus }) => paymentStatus === "APPROVED",
  );
  response.json({
    customer: {
      ...customer,
      stats: {
        orders: customer.orders.length,
        approvedOrders: approvedOrders.length,
        approvedSpentInCents: approvedOrders.reduce(
          (total, order) => total + order.totalInCents,
          0,
        ),
      },
    },
  });
});

adminRouter.get("/orders", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const orders = await database.order.findMany({
    where: { tenantId: tenant.id },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      number: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      fulfillmentType: true,
      pickupLocationName: true,
      customerName: true,
      customerEmail: true,
      totalInCents: true,
      currency: true,
      createdAt: true,
      paymentReceipt: { select: { originalName: true, updatedAt: true } },
      _count: { select: { items: true } },
    },
  });
  response.json({ orders });
});

const orderItemsWithImages = {
  orderBy: { createdAt: "asc" as const },
  include: { product: { select: { images: true } } },
};

adminRouter.get("/orders/:id", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const order = await database.order.findFirst({
    where: { id, tenantId: tenant.id },
    include: {
      items: orderItemsWithImages,
      paymentReceipt: {
        select: {
          id: true,
          originalName: true,
          mimeType: true,
          sizeInBytes: true,
          updatedAt: true,
        },
      },
      shipment: true,
      statusHistory: {
        orderBy: { createdAt: "asc" },
        select: { id: true, status: true, note: true, createdAt: true },
      },
      notificationLogs: {
        where: { event: "ORDER_CREATED" },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, recipient: true, status: true, attempts: true, error: true, sentAt: true, createdAt: true },
      },
    },
  });
  if (!order) throw new HttpError(404, "Pedido no encontrado");
  response.json({ order });
});

adminRouter.patch(
  "/orders/:id/contact-and-resend",
  canManage,
  async (request, response) => {
    const { tenant, user } = getAuthContext(request);
    const id = resourceIdSchema.parse(request.params.id);
    const input = updateOrderContactSchema.parse(request.body);
    const publicToken = randomBytes(32).toString("base64url");
    const order = await database.$transaction(async (transaction) => {
      const current = await transaction.order.findFirst({
        where: { id, tenantId: tenant.id },
        select: { id: true, number: true, status: true, customerEmail: true },
      });
      if (!current) throw new HttpError(404, "Pedido no encontrado");
      await transaction.order.update({
        where: { id },
        data: {
          customerEmail: input.email,
          publicTokenHash: hashOpaqueToken(publicToken),
        },
      });
      await transaction.orderStatusHistory.create({
        data: {
          tenantId: tenant.id,
          orderId: id,
          status: current.status,
          changedByUserId: user.id,
          note: current.customerEmail === input.email
            ? "Confirmación de compra reenviada"
            : "Email de contacto corregido y confirmación reenviada",
        },
      });
      return current;
    });
    const notification = await dispatchTenantNotification({
      tenantId: tenant.id,
      orderId: id,
      event: "ORDER_CREATED",
      recipient: input.email,
      actionUrl: `/tienda/${tenant.slug}/pedido/${id}?token=${encodeURIComponent(publicToken)}`,
    });
    response.json({
      customerEmail: input.email,
      notification: notification
        ? { id: notification.id, recipient: input.email, status: "PENDING", attempts: 0, error: null, sentAt: null, createdAt: new Date().toISOString() }
        : null,
      orderNumber: order.number,
    });
  },
);

const orderTransitions: Record<string, string[]> = {
  PENDING: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PREPARING", "CANCELLED"],
  PREPARING: ["SHIPPED", "READY_FOR_PICKUP", "CANCELLED"],
  SHIPPED: ["DELIVERED"],
  DELIVERED: [],
  READY_FOR_PICKUP: ["PICKED_UP"],
  PICKED_UP: [],
  CANCELLED: [],
};
const paymentTransitions: Record<string, string[]> = {
  PENDING: ["APPROVED", "REJECTED"],
  APPROVED: ["REFUNDED"],
  REJECTED: ["PENDING"],
  CANCELLED: [],
  REFUNDED: [],
};

adminRouter.patch("/orders/:id", canManage, async (request, response) => {
  const { tenant, user } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const { confirmWithoutReceipt, ...input } = updateOrderSchema.parse(request.body);

  const order = await database.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} AND "tenantId" = ${tenant.id} FOR UPDATE`;
    const current = await transaction.order.findFirst({
      where: { id, tenantId: tenant.id },
      include: {
        items: { select: { productId: true, variantId: true, quantity: true } },
        paymentReceipt: true,
      },
    });
    if (!current) throw new HttpError(404, "Pedido no encontrado");
    const paymentBecameApproved =
      input.paymentStatus === "APPROVED" &&
      current.paymentStatus !== "APPROVED";
    const transfer = current.paymentMethod === "BANK_TRANSFER";
    const transferConfirmed = transfer && paymentBecameApproved;
    const cashPickup = current.paymentMethod === "CASH" && current.fulfillmentType === "PICKUP";
    const cashDue = cashPickup && current.paymentStatus === "PENDING";
    const cashPickupCancelled = cashDue && input.status === "CANCELLED";
    const cashPickupAccepted = cashDue && current.stockStatus === "RESERVED" &&
      (input.status === "CONFIRMED" || input.status === "READY_FOR_PICKUP");
    const paymentAfterUpdate = cashPickupCancelled ? "CANCELLED" : input.paymentStatus ?? current.paymentStatus;

    if (
      input.status &&
      input.status !== current.status &&
      !orderTransitions[current.status]!.includes(input.status) &&
      !(current.status === "READY_FOR_PICKUP" && cashPickupCancelled)
    ) {
      throw new HttpError(
        409,
        `No se puede cambiar un pedido de ${current.status} a ${input.status}`,
      );
    }
    if (
      input.paymentStatus &&
      input.paymentStatus !== current.paymentStatus &&
      !paymentTransitions[current.paymentStatus]!.includes(input.paymentStatus)
    ) {
      throw new HttpError(
        409,
        `No se puede cambiar el pago de ${current.paymentStatus} a ${input.paymentStatus}`,
      );
    }
    if (input.paymentStatus && current.paymentMethod === "MERCADO_PAGO") {
      throw new HttpError(
        409,
        "Los pagos de Mercado Pago se actualizan únicamente mediante su webhook firmado",
      );
    }
    if (cashPickup && paymentBecameApproved && (current.status !== "READY_FOR_PICKUP" || input.status !== "PICKED_UP")) {
      throw new HttpError(409, "Registrá el cobro en efectivo al confirmar el retiro");
    }
    if (cashPickupCancelled && input.paymentStatus && input.paymentStatus !== "CANCELLED") {
      throw new HttpError(409, "Cancelá el pedido sin registrar un cobro");
    }
    if (
      (input.paymentStatus === "APPROVED" || cashPickupAccepted) &&
      current.stockExpiresAt &&
      current.stockExpiresAt <= new Date()
    ) {
      throw new HttpError(409, "La reserva del pedido ya venció");
    }
    if (input.status === "SHIPPED") {
      throw new HttpError(
        409,
        "Completá los datos de despacho para marcar el envío",
      );
    }
    if (["READY_FOR_PICKUP", "PICKED_UP"].includes(input.status ?? "") && current.fulfillmentType !== "PICKUP") {
      throw new HttpError(409, "Ese estado solo corresponde a pedidos con retiro en local");
    }
    if (input.status === "READY_FOR_PICKUP" && paymentAfterUpdate !== "APPROVED" &&
      !(cashPickup && paymentAfterUpdate === "PENDING")) {
      throw new HttpError(409, "Confirmá el pago antes de avisar que el pedido está listo para retirar");
    }
    if (input.status === "PICKED_UP" && current.status !== "PICKED_UP") {
      if (current.status !== "READY_FOR_PICKUP") {
        throw new HttpError(409, "Primero marcá el pedido como listo para retirar");
      }
      if (paymentAfterUpdate !== "APPROVED") {
        throw new HttpError(409, "Confirmá el cobro junto con el retiro");
      }
    }

    const refundBeforeShipment =
      input.paymentStatus === "REFUNDED" &&
      ["PENDING", "CONFIRMED", "PREPARING"].includes(current.status);
    const releaseStock =
      ((input.status === "CANCELLED" && current.status !== "CANCELLED") ||
        refundBeforeShipment) &&
      current.stockStatus !== "RELEASED";
    if (releaseStock) {
      for (const item of current.items) {
        if (item.variantId) {
          await transaction.productVariant.updateMany({
            where: { id: item.variantId, tenantId: tenant.id },
            data: { stock: { increment: item.quantity } },
          });
        } else if (item.productId) {
          await transaction.product.updateMany({
            where: { id: item.productId, tenantId: tenant.id },
            data: { stock: { increment: item.quantity } },
          });
        }
      }
    }

    const nextStatus = refundBeforeShipment
      ? "CANCELLED"
      : input.paymentStatus === "APPROVED" && current.status === "PENDING"
        ? "CONFIRMED"
        : input.status;
    if (paymentBecameApproved && (current.status === "CANCELLED" || nextStatus === "CANCELLED" || current.stockStatus === "RELEASED")) {
      throw new HttpError(409, "El pedido cancelado ya no se puede cobrar");
    }
    if (transferConfirmed && !current.paymentReceipt && !confirmWithoutReceipt) {
      throw new HttpError(409, "Confirmá que verificaste la acreditación y que aprobás la transferencia sin comprobante adjunto");
    }
    const pickupBecameReady = nextStatus === "READY_FOR_PICKUP" && current.status !== "READY_FOR_PICKUP";
    const data = {
      ...input,
      ...(nextStatus ? { status: nextStatus } : {}),
      ...(cashPickupCancelled ? { paymentStatus: "CANCELLED" as const } : {}),
      ...(paymentBecameApproved && !current.paidAt ? { paidAt: new Date() } : {}),
      ...(input.paymentStatus === "APPROVED" || cashPickupAccepted
        ? { stockStatus: "COMMITTED" as const, stockExpiresAt: null }
        : {}),
      ...(releaseStock
        ? { stockStatus: "RELEASED" as const, stockExpiresAt: null }
        : {}),
      ...(pickupBecameReady ? { pickupReadyAt: new Date() } : {}),
      ...(nextStatus === "PICKED_UP" && current.status !== "PICKED_UP" ? { pickupCompletedAt: new Date() } : {}),
    };

    const updated = await transaction.order.update({
      where: { id },
      data,
      include: {
        items: orderItemsWithImages,
        paymentReceipt: {
          select: {
            id: true,
            originalName: true,
            mimeType: true,
            sizeInBytes: true,
            updatedAt: true,
          },
        },
        shipment: true,
        statusHistory: {
          orderBy: { createdAt: "asc" },
          select: { id: true, status: true, note: true, createdAt: true },
        },
      },
    });
    if (nextStatus === "DELIVERED") {
      await transaction.shipment.updateMany({
        where: { orderId: id, tenantId: tenant.id },
        data: { deliveredAt: new Date() },
      });
    }
    if ((cashPickup || transfer) && updated.paymentStatus !== current.paymentStatus) {
      await transaction.paymentAttempt.updateMany({
        where: { tenantId: tenant.id, orderId: id, provider: current.paymentMethod },
        data: { status: updated.paymentStatus },
      });
    }
    const storeUrl = `/tienda/${tenant.slug}`;
    if (paymentBecameApproved && !current.paidAt && updated.customerEmail) {
      await dispatchTenantNotification({
        tenantId: tenant.id,
        event: "ORDER_PAID",
        recipient: updated.customerEmail,
        actionUrl: storeUrl,
        orderId: id,
        ...(cashPickup ? { defaultMessage: `Registramos el pago en efectivo y el retiro del pedido #${updated.number}.` } : {}),
      }, transaction);
    }
    if (pickupBecameReady) {
      const due = formatNotificationTotal(updated.totalInCents, updated.currency);
      await dispatchTenantNotification({
        tenantId: tenant.id,
        event: "ORDER_READY_FOR_PICKUP",
        recipient: updated.customerEmail,
        actionUrl: storeUrl,
        orderId: id,
        details: [
          `Pedido #${updated.number}`,
          updated.pickupLocationName,
          updated.pickupAddress,
          updated.pickupOpeningHours,
          updated.pickupInstructions,
          ...(cashPickup && updated.paymentStatus === "PENDING" ? [`Importe a pagar en efectivo al retirar: ${due}`] : []),
        ].filter((line): line is string => Boolean(line)),
      }, transaction);
    }
    if (transferConfirmed || (nextStatus && nextStatus !== current.status)) {
      const note = transferConfirmed
        ? (current.paymentReceipt ? "Transferencia confirmada con comprobante adjunto" : "Transferencia confirmada sin comprobante adjunto")
        : cashPickup && nextStatus === "PICKED_UP" && paymentBecameApproved ? "Pago en efectivo recibido al retirar" : undefined;
      await transaction.orderStatusHistory.create({
        data: {
          tenantId: tenant.id,
          orderId: id,
          status: updated.status,
          changedByUserId: user.id,
          note,
        },
      });
      return transaction.order.findUniqueOrThrow({
        where: { id },
        include: {
          items: orderItemsWithImages,
          paymentReceipt: {
            select: {
              id: true,
              originalName: true,
              mimeType: true,
              sizeInBytes: true,
              updatedAt: true,
            },
          },
          shipment: true,
          statusHistory: {
            orderBy: { createdAt: "asc" },
            select: { id: true, status: true, note: true, createdAt: true },
          },
        },
      });
    }
    return updated;
  });

  response.json({ order });
});

adminRouter.get("/orders/:id/purchase-receipt", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const receipt = await database.order.findFirst({
    where: { id, tenantId: tenant.id, ...paidSale },
    select: purchaseReceiptSelection,
  });
  if (!receipt) throw new HttpError(404, "El comprobante está disponible cuando se confirma el cobro");
  await sendPurchaseReceipt(response, receipt);
});

adminRouter.post("/orders/:id/purchase-receipt/share", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const order = await database.order.findFirst({
    where: { id, tenantId: tenant.id, ...paidSale },
    select: { number: true, customerPhone: true },
  });
  if (!order) throw new HttpError(404, "El comprobante está disponible cuando se confirma el cobro");
  if (!order.customerPhone?.trim()) throw new HttpError(422, "El cliente no informó un número de teléfono");
  const phone = whatsappRecipient(order.customerPhone);
  if (!phone) throw new HttpError(422, "El teléfono del pedido necesita un número con código de área o país");
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  await database.$transaction([
    database.purchaseReceiptShare.deleteMany({ where: { orderId: id, expiresAt: { lte: now } } }),
    database.purchaseReceiptShare.create({ data: {
      orderId: id, tokenHash: hashOpaqueToken(token), expiresAt: expiresInHours(30 * 24),
    } }),
  ]);

  const receiptUrl = new URL(`/api/storefront/${tenant.slug}/purchase-receipt`, environment.WEB_URL);
  receiptUrl.searchParams.set("token", token);
  const whatsappUrl = new URL(`https://wa.me/${phone}`);
  whatsappUrl.searchParams.set("text", `Hola, te enviamos el comprobante de la compra #${order.number} en ${tenant.name}.\n\nDescargar PDF: ${receiptUrl}`);
  response.setHeader("Cache-Control", "private, no-store");
  response.status(201).json({ whatsappUrl: whatsappUrl.toString() });
});

adminRouter.post("/orders/:id/receipt", canManage, orderReceiptUpload.single("receipt"), async (request, response) => {
  const { tenant, user } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const order = await database.order.findUnique({
    where: { tenantId_id: { id, tenantId: tenant.id } },
    include: { paymentReceipt: true },
  });
  if (!order) throw new HttpError(404, "Pedido no encontrado");
  if (!request.file) throw new HttpError(400, "Adjuntá un comprobante");
  response.json(await saveOrderTransferReceipt(order, request.file, user.id));
});

adminRouter.get("/orders/:id/receipt", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const id = resourceIdSchema.parse(request.params.id);
  const receipt = await database.paymentReceipt.findFirst({
    where: { orderId: id, tenantId: tenant.id },
  });
  if (!receipt) throw new HttpError(404, "El pedido no tiene comprobante");
  response.setHeader("Cache-Control", "private, no-store");
  const access = getStoredReceiptAccess(receipt);
  if (access.kind === "redirect") {
    response.redirect(access.url);
    return;
  }
  response.setHeader("Content-Type", receipt.mimeType);
  response.setHeader(
    "Content-Disposition",
    `inline; filename*=UTF-8''${encodeURIComponent(receipt.originalName)}`,
  );
  access.stream.on("error", () => response.destroy()).pipe(response);
});

async function notifyShipment(
  orderId: string,
  tenantId: string,
): Promise<{ sent: boolean; error: string | null }> {
  const claimed = await database.shipment.updateMany({
    where: {
      orderId,
      tenantId,
      OR: [
        { notificationStatus: { in: ["PENDING", "FAILED"] } },
        {
          notificationStatus: "SENDING",
          lastNotificationAt: { lte: new Date(Date.now() - 10 * 60 * 1000) },
        },
      ],
    },
    data: {
      notificationStatus: "SENDING",
      lastNotificationAt: new Date(),
      notificationError: null,
    },
  });
  if (claimed.count !== 1)
    throw new HttpError(
      409,
      "La notificación ya fue enviada o está en proceso",
    );
  const order = await database.order.findFirstOrThrow({
    where: { id: orderId, tenantId },
    include: { shipment: true, tenant: { include: { settings: true } } },
  });
  try {
    await sendShipmentEmail({
      storeName: order.tenant.name,
      fromName: order.tenant.settings?.emailFromName,
      storeSlug: order.tenant.slug,
      customerName: order.customerName,
      customerEmail: order.customerEmail,
      orderNumber: order.number,
      carrier: order.shipment!.carrier,
      trackingCode: order.shipment!.trackingCode,
      trackingUrl: order.shipment!.trackingUrl,
      estimatedDelivery: order.shipment!.estimatedDelivery,
    });
    await database.shipment.update({
      where: { orderId },
      data: {
        notificationStatus: "SENT",
        notificationAttempts: { increment: 1 },
        notificationError: null,
        lastNotificationAt: new Date(),
      },
    });
    return { sent: true, error: null };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message.slice(0, 300)
        : "No se pudo enviar el correo";
    await database.shipment.update({
      where: { orderId },
      data: {
        notificationStatus: "FAILED",
        notificationAttempts: { increment: 1 },
        notificationError: message,
        lastNotificationAt: new Date(),
      },
    });
    return { sent: false, error: message };
  }
}

adminRouter.post(
  "/orders/:id/dispatch",
  canManage,
  async (request, response) => {
    const { tenant, user } = getAuthContext(request);
    const id = resourceIdSchema.parse(request.params.id);
    const shipmentInput = dispatchOrderSchema.parse(request.body);
    const order = await database.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} AND "tenantId" = ${tenant.id} FOR UPDATE`;
      const current = await transaction.order.findFirst({
        where: { id, tenantId: tenant.id },
      });
      if (!current) throw new HttpError(404, "Pedido no encontrado");
      if (current.fulfillmentType !== "DELIVERY") {
        throw new HttpError(409, "Los pedidos con retiro en local no se despachan");
      }
      if (
        current.status !== "PREPARING" ||
        current.paymentStatus !== "APPROVED"
      ) {
        throw new HttpError(
          409,
          "Solo se pueden despachar pedidos pagados que estén en preparación",
        );
      }
      const normalizedShipmentInput = {
        ...shipmentInput,
        trackingUrl: shipmentInput.trackingUrl
          ?? buildTrackingUrl(current.shippingTrackingUrlTemplate, shipmentInput.trackingCode),
      };
      await transaction.shipment.upsert({
        where: { orderId: id },
        update: {
          ...normalizedShipmentInput,
          shippedAt: new Date(),
          deliveredAt: null,
          notificationStatus: "PENDING",
          notificationError: null,
        },
        create: {
          ...normalizedShipmentInput,
          tenantId: tenant.id,
          orderId: id,
          shippedAt: new Date(),
          notificationStatus: "PENDING",
        },
      });
      await transaction.order.update({
        where: { id },
        data: { status: "SHIPPED" },
      });
      await transaction.orderStatusHistory.create({
        data: {
          tenantId: tenant.id,
          orderId: id,
          status: "SHIPPED",
          changedByUserId: user.id,
          note: `Despachado por ${normalizedShipmentInput.carrier}`,
        },
      });
      return transaction.order.findUniqueOrThrow({
        where: { id },
        include: {
          items: orderItemsWithImages,
          paymentReceipt: true,
          shipment: true,
          statusHistory: { orderBy: { createdAt: "asc" } },
        },
      });
    });
    const notification = await notifyShipment(id, tenant.id);
    response.json({
      order: {
        ...order,
        shipment: await database.shipment.findUnique({
          where: { orderId: id },
        }),
      },
      notification,
    });
  },
);

adminRouter.post(
  "/orders/:id/shipment-email",
  canManage,
  async (request, response) => {
    const { tenant } = getAuthContext(request);
    const id = resourceIdSchema.parse(request.params.id);
    const shipment = await database.shipment.findFirst({
      where: { orderId: id, tenantId: tenant.id },
    });
    if (!shipment)
      throw new HttpError(404, "El pedido todavía no fue despachado");
    response.json({
      notification: await notifyShipment(id, tenant.id),
      shipment: await database.shipment.findUnique({ where: { orderId: id } }),
    });
  },
);

adminRouter.get("/subscription", async (request, response) => {
  const { tenant } = getAuthContext(request);
  response.json(await getBillingOverview(tenant.id));
});

adminRouter.get("/team", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const [members, invitations] = await Promise.all([
    database.membership.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "asc" },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            emailVerifiedAt: true,
          },
        },
      },
    }),
    database.teamInvitation.findMany({
      where: {
        tenantId: tenant.id,
        acceptedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        role: true,
        expiresAt: true,
        createdAt: true,
      },
    }),
  ]);
  response.json({
    members: members.map((member) => ({
      ...member,
      user: {
        ...member.user,
        emailVerified: Boolean(member.user.emailVerifiedAt),
        emailVerifiedAt: undefined,
      },
    })),
    invitations,
  });
});

adminRouter.post(
  "/team",
  canManageTeam,
  requireVerifiedEmail,
  async (request, response) => {
    const { tenant, user: inviter } = getAuthContext(request);
    const input = addMemberSchema.parse(request.body);
    const { token, tokenHash } = createAccountToken();
    const invitation = await database.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenant.id} FOR UPDATE`;
      const subscription = await transaction.subscription.findUnique({
        where: { tenantId: tenant.id },
        include: { plan: true },
      });
      if (!subscription)
        throw new HttpError(409, "La tienda no tiene un plan asignado");
      const memberCount = await transaction.membership.count({
        where: { tenantId: tenant.id },
      });
      const pendingInvitations = await transaction.teamInvitation.count({
        where: {
          tenantId: tenant.id,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
          email: { not: input.email },
        },
      });
      if (memberCount + pendingInvitations >= subscription.plan.maxMembers) {
        throw new HttpError(
          409,
          `Alcanzaste el límite de ${subscription.plan.maxMembers} miembros del plan ${subscription.plan.name}`,
        );
      }
      const user = await transaction.user.findUnique({
        where: { email: input.email },
      });
      if (user) {
        const existing = await transaction.membership.findUnique({
          where: { tenantId_userId: { tenantId: tenant.id, userId: user.id } },
        });
        if (existing)
          throw new HttpError(409, "El usuario ya pertenece a esta tienda");
      }
      return transaction.teamInvitation.upsert({
        where: { tenantId_email: { tenantId: tenant.id, email: input.email } },
        update: {
          role: input.role,
          tokenHash,
          invitedByUserId: inviter.id,
          expiresAt: expiresInHours(24 * environment.TEAM_INVITATION_TTL_DAYS),
          acceptedAt: null,
        },
        create: {
          tenantId: tenant.id,
          email: input.email,
          role: input.role,
          tokenHash,
          invitedByUserId: inviter.id,
          expiresAt: expiresInHours(24 * environment.TEAM_INVITATION_TTL_DAYS),
        },
        select: {
          id: true,
          email: true,
          role: true,
          expiresAt: true,
          createdAt: true,
        },
      });
    });
    let emailSent = true;
    try {
      await sendTeamInvitationEmail({
        email: invitation.email,
        tenantName: tenant.name,
        inviterName: `${inviter.firstName} ${inviter.lastName}`,
        role: invitation.role,
        token,
      });
    } catch {
      emailSent = false;
    }
    response.status(201).json({
      invitation,
      emailSent,
      invitationUrl: developmentUrl("/invitacion", token),
    });
  },
);

adminRouter.delete(
  "/team/invitations/:id",
  canManageTeam,
  async (request, response) => {
    const { tenant } = getAuthContext(request);
    const id = resourceIdSchema.parse(request.params.id);
    const removed = await database.teamInvitation.deleteMany({
      where: { id, tenantId: tenant.id, acceptedAt: null },
    });
    if (removed.count !== 1)
      throw new HttpError(404, "Invitación no encontrada");
    response.status(204).send();
  },
);

adminRouter.patch("/team/:userId", canManageTeam, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const userId = resourceIdSchema.parse(request.params.userId);
  const input = updateMemberSchema.parse(request.body);
  const existing = await database.membership.findUnique({
    where: { tenantId_userId: { tenantId: tenant.id, userId } },
  });
  if (!existing) throw new HttpError(404, "Miembro no encontrado");
  if (existing.role === "OWNER")
    throw new HttpError(409, "No se puede modificar el rol del propietario");
  const member = await database.membership.update({
    where: { tenantId_userId: { tenantId: tenant.id, userId } },
    data: { role: input.role },
    include: {
      user: {
        select: { id: true, email: true, firstName: true, lastName: true },
      },
    },
  });
  response.json({ member });
});

adminRouter.delete(
  "/team/:userId",
  canManageTeam,
  async (request, response) => {
    const { tenant } = getAuthContext(request);
    const userId = resourceIdSchema.parse(request.params.userId);
    const existing = await database.membership.findUnique({
      where: { tenantId_userId: { tenantId: tenant.id, userId } },
    });
    if (!existing) throw new HttpError(404, "Miembro no encontrado");
    if (existing.role === "OWNER")
      throw new HttpError(409, "No se puede eliminar al propietario");
    await database.membership.delete({
      where: { tenantId_userId: { tenantId: tenant.id, userId } },
    });
    await database.authSession.deleteMany({
      where: { userId, activeTenantId: tenant.id },
    });
    response.status(204).send();
  },
);

adminRouter.get("/store", async (request, response) => {
  const { tenant } = getAuthContext(request);
  const [store, subscription] = await Promise.all([
    database.tenant.findUniqueOrThrow({
      where: { id: tenant.id },
      select: { name: true, slug: true, status: true, settings: true },
    }),
    database.subscription.findUnique({
      where: { tenantId: tenant.id },
      include: { plan: true },
    }),
  ]);
  response.json({ store, features: subscription?.plan.features ?? [] });
});

adminRouter.patch("/store", canManage, async (request, response) => {
  const { tenant } = getAuthContext(request);
  const input = updateStoreSchema.parse(request.body);
  const { name, ...settings } = input;
  const advancedKeys = [
    "secondaryColor",
    "fontFamily",
    "borderRadius",
    "announcement",
  ] as const;
  if (advancedKeys.some((key) => key in settings)) {
    const subscription = await database.subscription.findUnique({
      where: { tenantId: tenant.id },
      include: { plan: true },
    });
    if (!subscription)
      throw new HttpError(409, "La tienda no tiene un plan asignado");
    assertPlanFeature(
      subscription.plan.features,
      "ADVANCED_STORE_CUSTOMIZATION",
    );
  }

  const store = await database.$transaction(async (transaction) => {
    if (name)
      await transaction.tenant.update({
        where: { id: tenant.id },
        data: { name },
      });
    if (Object.keys(settings).length > 0) {
      const currentSettings = await transaction.storeSettings.findUnique({
        where: { tenantId: tenant.id },
      });
      const mergedSettings = { ...currentSettings, ...settings };
      if (
        mergedSettings.bankTransferEnabled &&
        (!mergedSettings.bankAlias || !mergedSettings.bankHolder)
      ) {
        throw new HttpError(
          400,
          "Para habilitar transferencias completá alias y titular",
        );
      }
      await transaction.storeSettings.upsert({
        where: { tenantId: tenant.id },
        update: settings,
        create: { ...settings, tenantId: tenant.id },
      });
    }

    return transaction.tenant.findUniqueOrThrow({
      where: { id: tenant.id },
      select: { name: true, slug: true, status: true, settings: true },
    });
  });

  const refreshedSubscription = await database.subscription.findUnique({
    where: { tenantId: tenant.id },
    include: { plan: true },
  });
  response.json({
    store,
    features: refreshedSubscription?.plan.features ?? [],
  });
});
