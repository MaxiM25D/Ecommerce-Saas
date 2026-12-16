import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import request from "supertest";

import { app } from "../src/app.js";
import { database } from "../src/database.js";
import { processPendingNotifications } from "../src/services/notifications.js";
import { queueProductStockAlerts } from "../src/services/stock-alerts.js";

const alphaSlug = "storefront-alpha";
const betaSlug = "storefront-beta";
const suspendedSlug = "storefront-suspended";

async function cleanup(): Promise<void> {
  await database.tenant.deleteMany({
    where: { slug: { in: [alphaSlug, betaSlug, suspendedSlug] } },
  });
}

before(async () => {
  await cleanup();

  const alpha = await database.tenant.create({
    data: {
      name: "Tienda pública Alpha",
      slug: alphaSlug,
      settings: { create: { description: "Catálogo Alpha", currency: "ARS" } },
      categories: { create: { name: "Ropa", slug: "ropa" } },
    },
    include: { categories: true },
  });
  const beta = await database.tenant.create({
    data: {
      name: "Tienda pública Beta",
      slug: betaSlug,
      categories: { create: { name: "Hogar", slug: "hogar" } },
    },
    include: { categories: true },
  });

  await database.tenant.create({
    data: { name: "Tienda suspendida", slug: suspendedSlug, status: "SUSPENDED" },
  });
  await database.product.createMany({
    data: [
      {
        tenantId: alpha.id,
        categoryId: alpha.categories[0]!.id,
        sku: "ALPHA-PUBLIC",
        slug: "campera-publica",
        name: "Campera pública",
        priceInCents: 125000,
        stock: 4,
        brand: "Norte",
        tags: ["invierno"],
        active: true,
      },
      {
        tenantId: alpha.id,
        categoryId: alpha.categories[0]!.id,
        sku: "ALPHA-PUBLIC-2",
        slug: "remera-publica",
        name: "Remera pública",
        priceInCents: 65000,
        stock: 8,
        brand: "Sur",
        tags: ["verano"],
        active: true,
      },
      {
        tenantId: alpha.id,
        categoryId: alpha.categories[0]!.id,
        sku: "ALPHA-HIDDEN",
        slug: "campera-oculta",
        name: "Campera oculta",
        priceInCents: 90000,
        stock: 2,
        active: false,
      },
      {
        tenantId: beta.id,
        categoryId: beta.categories[0]!.id,
        sku: "BETA-PUBLIC",
        slug: "lampara-publica",
        name: "Lámpara pública",
        priceInCents: 45000,
        stock: 3,
        active: true,
      },
    ],
  });
  const customer = await database.customer.create({
    data: {
      tenantId: alpha.id,
      email: "comprador@alpha.test",
      firstName: "Ana",
      lastName: "Compradora",
    },
  });
  await database.order.create({
    data: {
      tenantId: alpha.id,
      customerId: customer.id,
      number: 1,
      customerEmail: customer.email,
      customerName: `${customer.firstName} ${customer.lastName}`,
      subtotalInCents: 125000,
      totalInCents: 125000,
    },
  });
});

after(async () => {
  await cleanup();
  await database.$disconnect();
});

test("el catálogo público solo expone productos activos de su tienda", async () => {
  const response = await request(app).get(`/api/storefront/${alphaSlug}`);

  assert.equal(response.status, 200);
  assert.equal(response.body.store.slug, alphaSlug);
  assert.deepEqual(
    response.body.store.products
      .map(({ slug }: { slug: string }) => slug)
      .sort(),
    ["campera-publica", "remera-publica"],
  );
  assert.equal(response.body.store.categories[0]._count.products, 2);
});

test("el catálogo completo pagina y filtra los productos desde el servidor", async () => {
  const firstPage = await request(app).get(
    `/api/storefront/${alphaSlug}/products?category=ropa&tag=invierno&limit=1&page=1`,
  );

  assert.equal(firstPage.status, 200);
  assert.equal(firstPage.body.pagination.total, 1);
  assert.equal(firstPage.body.pagination.totalPages, 1);
  assert.equal(firstPage.body.products[0].slug, "campera-publica");
  assert.deepEqual(firstPage.body.facets.brands, ["Norte", "Sur"]);

  const search = await request(app).get(
    `/api/storefront/${alphaSlug}/products?search=remera`,
  );
  assert.equal(search.status, 200);
  assert.deepEqual(
    search.body.products.map(({ slug }: { slug: string }) => slug),
    ["remera-publica"],
  );
});

test("el detalle no permite consultar productos ocultos ni de otra tienda", async () => {
  assert.equal(
    (await request(app).get(`/api/storefront/${alphaSlug}/products/campera-publica`)).status,
    200,
  );
  assert.equal(
    (await request(app).get(`/api/storefront/${alphaSlug}/products/campera-oculta`)).status,
    404,
  );
  assert.equal(
    (await request(app).get(`/api/storefront/${alphaSlug}/products/lampara-publica`)).status,
    404,
  );
});

test("el comprador inicia sesión y solo ve pedidos de esa tienda", async () => {
  const registered = await request(app)
    .post(`/api/storefront/${alphaSlug}/customer-auth/register`)
    .send({
      email: "comprador@alpha.test",
      password: "clave-segura-123",
      firstName: "Ana",
      lastName: "Compradora",
    });
  assert.equal(registered.status, 201);
  assert.ok(registered.body.sessionToken);

  const activeSession = await request(app)
    .get(`/api/storefront/${alphaSlug}/customer-auth/session`)
    .set("x-customer-session", registered.body.sessionToken);
  assert.equal(activeSession.status, 200);
  assert.equal(activeSession.body.customer.email, "comprador@alpha.test");

  const orders = await request(app)
    .get(`/api/storefront/${alphaSlug}/customer/orders`)
    .set("x-customer-session", registered.body.sessionToken);
  assert.equal(orders.status, 200);
  assert.equal(orders.body.customer.email, "comprador@alpha.test");
  assert.equal(orders.body.orders.length, 1);
  assert.equal(orders.body.orders[0].number, 1);
  assert.equal(
    (
      await request(app)
        .get(
          `/api/storefront/${alphaSlug}/orders/${orders.body.orders[0].id}`,
        )
        .set("x-customer-session", registered.body.sessionToken)
    ).status,
    200,
  );

  assert.equal(
    (
      await request(app)
        .get(`/api/storefront/${betaSlug}/customer/orders`)
        .set("x-customer-session", registered.body.sessionToken)
    ).status,
    401,
  );
  const loggedIn = await request(app)
    .post(`/api/storefront/${alphaSlug}/customer-auth/login`)
    .send({ email: "comprador@alpha.test", password: "clave-segura-123" });
  assert.equal(loggedIn.status, 200);
  assert.ok(loggedIn.body.sessionToken);
});

test("las tiendas suspendidas no tienen storefront público", async () => {
  assert.equal((await request(app).get(`/api/storefront/${suspendedSlug}`)).status, 404);
});

test("los agotados quedan después de los disponibles y la reposición avisa una sola vez", async () => {
  const tenant = await database.tenant.findUniqueOrThrow({ where: { slug: alphaSlug } });
  const soldOut = await database.product.create({ data: {
    tenantId: tenant.id, sku: "RESTOCK-01", name: "Aro agotado", slug: "aro-agotado",
    priceInCents: 100, featured: true, stock: 10,
    variants: { create: { sku: "RESTOCK-01-D", name: "Dorado", options: {}, priceInCents: 100, stock: 0 } },
  }, include: { variants: true } });
  const catalog = `/api/storefront/${alphaSlug}/products`;
  const first = await request(app).get(catalog).query({ sort: "price_asc", limit: 2 }).expect(200);
  assert.deepEqual(first.body.products.map(({ slug }: { slug: string }) => slug), ["remera-publica", "campera-publica"]);
  const second = await request(app).get(catalog).query({ sort: "price_asc", limit: 2, page: 2 }).expect(200);
  assert.equal(second.body.products[0].slug, soldOut.slug);
  assert.equal(second.body.products[0].featured, false);

  const email = "aviso@catalogo.test";
  const path = `${catalog}/${soldOut.slug}/stock-alert`;
  await request(app).post(`/api/storefront/${betaSlug}/products/${soldOut.slug}/stock-alert`).send({ email }).expect(404);
  await request(app).post(`${catalog}/remera-publica/stock-alert`).send({ email }).expect(409);
  await Promise.all([
    request(app).post(path).send({ email }).expect(204),
    request(app).post(path).send({ email: email.toUpperCase() }).expect(204),
  ]);
  assert.equal(await database.productStockAlert.count({ where: { productId: soldOut.id } }), 1);
  await queueProductStockAlerts();
  assert.equal(await database.notificationLog.count({ where: { recipient: email } }), 0);

  await database.productVariant.update({ where: { id: soldOut.variants[0]!.id }, data: { stock: 1 } });
  await Promise.all([queueProductStockAlerts(), queueProductStockAlerts()]);
  const notices = await database.notificationLog.findMany({ where: { recipient: email, event: "PRODUCT_BACK_IN_STOCK" } });
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.actionUrl, `/tienda/${alphaSlug}/producto/${soldOut.slug}`);
  assert.equal(await database.productStockAlert.count({ where: { productId: soldOut.id } }), 0);
  await processPendingNotifications();
  assert.equal((await database.notificationLog.findUniqueOrThrow({ where: { id: notices[0]!.id } })).status, "SENT");
  const restocked = await request(app).get(catalog).query({ sort: "price_asc", limit: 1 }).expect(200);
  assert.equal(restocked.body.products[0].slug, soldOut.slug);
  assert.equal(restocked.body.products[0].featured, true);
});
