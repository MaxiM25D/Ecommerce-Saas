import type { ProductWhereInput } from "@infinityshop/database";
import { database } from "../database.js";
import { dispatchTenantNotification } from "./notifications.js";

export const productInStock: ProductWhereInput = {
  OR: [
    { variants: { some: { active: true, stock: { gt: 0 } } } },
    { variants: { none: { active: true } }, stock: { gt: 0 } },
  ],
};

const alertableProduct = { active: true, tenant: { status: "ACTIVE" as const }, AND: [productInStock] };

export async function queueProductStockAlerts(limit = 25) {
  const alerts = await database.productStockAlert.findMany({
    where: { product: alertableProduct },
    orderBy: { createdAt: "asc" },
    take: limit,
    include: { product: { select: { slug: true, name: true, tenant: { select: { slug: true } } } } },
  });

  for (const alert of alerts) {
    await database.$transaction(async (transaction) => {
      // Claim the request and persist its email together so a retry cannot lose or duplicate it.
      const claimed = await transaction.productStockAlert.deleteMany({ where: { id: alert.id, product: alertableProduct } });
      if (claimed.count === 0) return;
      await dispatchTenantNotification({
        tenantId: alert.tenantId,
        event: "PRODUCT_BACK_IN_STOCK",
        recipient: alert.email,
        actionUrl: `/tienda/${alert.product.tenant.slug}/producto/${alert.product.slug}`,
        details: [`${alert.product.name} ya se puede volver a comprar.`],
      }, transaction);
    });
  }
}
