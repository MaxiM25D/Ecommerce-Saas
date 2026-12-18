import type { ProductWhereInput } from "@infinityshop/database";
import { database } from "../database.js";
import { HttpError } from "../errors.js";
import { hashAccountToken } from "./account-tokens.js";
import { dispatchTenantNotification } from "./notifications.js";

export const productInStock: ProductWhereInput = {
  OR: [
    { variants: { some: { active: true, stock: { gt: 0 } } } },
    { variants: { none: { active: true } }, stock: { gt: 0 } },
  ],
};

const alertableProduct = { active: true, tenant: { status: "ACTIVE" as const }, AND: [productInStock] };
const archiveAfterMs = 30 * 24 * 60 * 60 * 1000;

export async function archiveProductsWithoutStock(now = new Date()) {
  const cutoff = new Date(now.getTime() - archiveAfterMs);
  const result = await database.product.updateMany({
    where: { active: true, outOfStockSince: { lte: cutoff } },
    data: { active: false, stockArchivedAt: now },
  });
  return result.count;
}

export async function registerRestockRequest({ storeSlug, productSlug, email, visitorId, sessionToken }: {
  storeSlug: string;
  productSlug: string;
  email?: string;
  visitorId?: string;
  sessionToken?: string;
}) {
  const product = await database.product.findFirst({
    where: { slug: productSlug, active: true, tenant: { slug: storeSlug, status: "ACTIVE" } },
    select: { id: true, tenantId: true },
  });
  if (!product) throw new HttpError(404, "Producto no encontrado");

  const session = sessionToken ? await database.customerSession.findFirst({
    where: { tenantId: product.tenantId, tokenHash: hashAccountToken(sessionToken), expiresAt: { gt: new Date() } },
    select: { customer: { select: { email: true, firstName: true, lastName: true } } },
  }) : null;
  const customer = session?.customer;
  const contactEmail = customer?.email ?? email ?? null;
  const customerName = customer ? `${customer.firstName} ${customer.lastName}`.trim() : null;
  const visitorKey = visitorId ?? null;
  if (!contactEmail && !visitorKey) throw new HttpError(400, "Ingresá tu correo para solicitar el aviso");

  return database.$transaction(async (transaction) => {
    // Use the same product lock as the inventory trigger to identify this stockout.
    await transaction.$queryRaw`SELECT id FROM "Product" WHERE id = ${product.id} AND "tenantId" = ${product.tenantId} FOR NO KEY UPDATE`;
    const current = await transaction.product.findFirst({
      where: { id: product.id, tenantId: product.tenantId, active: true, tenant: { status: "ACTIVE" } },
      select: { outOfStockSince: true },
    });
    if (!current) throw new HttpError(404, "Producto no encontrado");
    if (!current.outOfStockSince) throw new HttpError(409, "El producto ya está disponible. Actualizá la página para verlo.");
    if (current.outOfStockSince.getTime() <= Date.now() - archiveAfterMs) throw new HttpError(404, "Producto no encontrado");
    const episode = { tenantId: product.tenantId, productId: product.id, stockoutStartedAt: current.outOfStockSince };
    const alert = transaction.productStockAlert;
    const fromVisitor = visitorKey ? await alert.findUnique({
      where: { tenantId_productId_stockoutStartedAt_visitorKey: { ...episode, visitorKey } },
      select: { id: true, email: true },
    }) : null;

    if (!contactEmail) {
      if (!fromVisitor) await alert.create({ data: { ...episode, visitorKey } });
      return { hasEmail: false };
    }

    const fromEmail = await alert.findUnique({
      where: { tenantId_productId_stockoutStartedAt_email: { ...episode, email: contactEmail } },
      select: { id: true, customerName: true },
    });
    if (fromEmail) {
      if (fromVisitor && !fromVisitor.email) await alert.delete({ where: { id: fromVisitor.id } });
      if (customerName && !fromEmail.customerName) await alert.update({ where: { id: fromEmail.id }, data: { customerName } });
    } else if (fromVisitor && !fromVisitor.email) {
      await alert.update({ where: { id: fromVisitor.id }, data: { email: contactEmail, customerName } });
    } else {
      await alert.create({ data: { ...episode, email: contactEmail, customerName, visitorKey: fromVisitor ? null : visitorKey } });
    }
    return { hasEmail: true };
  });
}

export async function queueProductStockAlerts(limit = 25) {
  const alerts = await database.productStockAlert.findMany({
    where: { email: { not: null }, notificationProcessedAt: null, product: alertableProduct },
    orderBy: { createdAt: "asc" },
    take: limit,
    include: { product: { select: { slug: true, name: true, tenant: { select: { slug: true } } } } },
  });

  for (const alert of alerts) {
    const email = alert.email;
    if (!email) continue;
    await database.$transaction(async (transaction) => {
      // If several stockouts ended before the queue ran, send one email for this contact.
      const claimed = await transaction.productStockAlert.updateMany({
        where: { tenantId: alert.tenantId, productId: alert.productId, email, notificationProcessedAt: null, product: alertableProduct },
        data: { notificationProcessedAt: new Date() },
      });
      if (claimed.count === 0) return;
      await dispatchTenantNotification({
        tenantId: alert.tenantId,
        event: "PRODUCT_BACK_IN_STOCK",
        recipient: email,
        actionUrl: `/tienda/${alert.product.tenant.slug}/producto/${alert.product.slug}`,
        details: [`${alert.product.name} ya se puede volver a comprar.`],
      }, transaction);
    });
  }
}
