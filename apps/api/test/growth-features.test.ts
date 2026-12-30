import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import request from "supertest";

import { app } from "../src/app.js";
import { environment } from "../src/config.js";
import { database } from "../src/database.js";
import { encryptSecret } from "../src/services/secret-vault.js";

const slug = "growth-alpha";
const otherSlug = "growth-beta";
const email = "owner@growth-alpha.test";
const otherEmail = "owner@growth-beta.test";
const password = "StrongPass123!";
const agent = request.agent(app);
const otherAgent = request.agent(app);
let tenantId = "";
let productId = "";
let variantId = "";
let couponId = "";
let shippingMethodId = "";
let pickupLocationId = "";

async function cleanup() {
  const tenants = await database.tenant.findMany({
    where: { slug: { in: [slug, otherSlug] } },
    select: { id: true },
  });
  const tenantIds = tenants.map(({ id }) => id);
  if (tenantIds.length) {
    await database.orderItem.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await database.cartItem.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await database.order.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await database.cart.deleteMany({ where: { tenantId: { in: tenantIds } } });
  }
  await database.tenant.deleteMany({
    where: { slug: { in: [slug, otherSlug] } },
  });
  await database.user.deleteMany({
    where: { email: { in: [email, otherEmail] } },
  });
}

before(async () => {
  await cleanup();
  for (const [client, ownerEmail, storeSlug] of [
    [agent, email, slug],
    [otherAgent, otherEmail, otherSlug],
  ] as const) {
    const registered = await client
      .post("/api/auth/register")
      .send({
        email: ownerEmail,
        password,
        firstName: "Growth",
        lastName: "Owner",
        storeName: storeSlug,
        storeSlug,
      });
    assert.equal(registered.status, 201);
  }
  await database.user.updateMany({
    where: { email: { in: [email, otherEmail] } },
    data: { emailVerifiedAt: new Date() },
  });
  tenantId = (await database.tenant.findUniqueOrThrow({ where: { slug } })).id;
});

after(async () => {
  await cleanup();
  await database.$disconnect();
});

test("el asistente crea zonas local y nacional como borradores seguros", async () => {
  const setup = await agent
    .post("/api/admin/growth/shipping-setup/assisted")
    .send({
      originPostalCode: "F5300ABC",
      localPriceInCents: 350000,
      nationwidePriceInCents: 1200000,
      localDaysMin: 1,
      localDaysMax: 3,
      nationwideDaysMin: 4,
      nationwideDaysMax: 10,
    });
  assert.equal(setup.status, 201);
  assert.equal(setup.body.zones.length, 2);

  const local = setup.body.zones.find(({ name }: { name: string }) => name === "Entrega local");
  const nationwide = setup.body.zones.find(({ name }: { name: string }) => name === "Resto del país");
  assert.deepEqual(local.postalPrefixes, ["5300"]);
  assert.equal(local.active, false);
  assert.equal(local.methods[0].priceInCents, 350000);
  assert.equal(local.methods[0].active, true);
  assert.deepEqual(nationwide.postalPrefixes, []);
  assert.equal(nationwide.active, false);
  assert.equal(nationwide.methods[0].priceInCents, 1200000);

  const duplicate = await agent
    .post("/api/admin/growth/shipping-setup/assisted")
    .send({
      originPostalCode: "5300",
      localPriceInCents: 1,
      nationwidePriceInCents: 1,
      localDaysMin: 1,
      localDaysMax: 1,
      nationwideDaysMin: 1,
      nationwideDaysMax: 1,
    });
  assert.equal(duplicate.status, 409);
});

test("PRO administra variantes, cupones y envíos sin aceptar tenantId", async () => {
  await agent
    .patch("/api/admin/store")
    .send({
      bankTransferEnabled: true,
      bankAlias: "GROWTH.TEST",
      bankHolder: "Growth Test",
    })
    .expect(200);
  const product = await agent
    .post("/api/admin/products")
    .send({
      sku: "GROWTH-BASE",
      slug: "remera-growth",
      name: "Remera Growth",
      priceInCents: 100000,
      stock: 0,
      images: [],
      active: true,
    });
  assert.equal(product.status, 201);
  productId = product.body.product.id;
  const variant = await agent
    .post("/api/admin/growth/variants")
    .send({
      tenantId: "forged",
      productId,
      sku: "GROWTH-M",
      name: "Negra / M",
      options: { color: "Negro", talle: "M" },
      priceInCents: 120000,
      stock: 5,
      active: true,
    });
  assert.equal(variant.status, 400);
  const validVariant = await agent
    .post("/api/admin/growth/variants")
    .send({
      productId,
      sku: "GROWTH-M",
      name: "Negra / M",
      options: { color: "Negro", talle: "M" },
      priceInCents: 120000,
      stock: 5,
      active: true,
    });
  assert.equal(validVariant.status, 201);
  variantId = validVariant.body.variant.id;
  const coupon = await agent
    .post("/api/admin/growth/coupons")
    .send({
      code: "PILOTO10",
      name: "Piloto",
      type: "PERCENTAGE",
      value: 10,
      minimumInCents: 0,
      maximumUses: 5,
      active: true,
    });
  assert.equal(coupon.status, 201);
  couponId = coupon.body.coupon.id;
  const zone = await agent
    .post("/api/admin/growth/shipping-zones")
    .send({ name: "Argentina", postalPrefixes: [], active: true });
  assert.equal(zone.status, 201);
  const invalidTable = await agent
    .post(`/api/admin/growth/shipping-zones/${zone.body.zone.id}/methods`)
    .send({
      name: "Tarifa solapada",
      pricingType: "WEIGHT_TABLE",
      priceInCents: 0,
      rateRules: [
        { from: 0, to: 2000, priceInCents: 15000 },
        { from: 1500, to: 4000, priceInCents: 25000 },
      ],
      estimatedDaysMin: 2,
      estimatedDaysMax: 4,
      active: true,
    });
  assert.equal(invalidTable.status, 400);
  const method = await agent
    .post(`/api/admin/growth/shipping-zones/${zone.body.zone.id}/methods`)
    .send({
      name: "Correo",
      priceInCents: 15000,
      estimatedDaysMin: 2,
      estimatedDaysMax: 4,
      freeShippingThresholdInCents: 200000,
      carrierCode: "OCA",
      carrierName: "OCA",
      trackingUrlTemplate: "https://tracking.example/{code}",
      active: true,
    });
  assert.equal(method.status, 201);
  shippingMethodId = method.body.method.id;
  assert.equal((await agent.patch(`/api/admin/growth/shipping-zones/${zone.body.zone.id}`).send({ active: false })).status, 200);
  assert.equal((await agent.patch(`/api/admin/growth/shipping-zones/${zone.body.zone.id}`).send({ active: true })).status, 200);
  assert.equal((await agent.patch(`/api/admin/growth/shipping-methods/${shippingMethodId}`).send({ priceInCents: 15000 })).status, 200);
  assert.equal((await otherAgent.patch(`/api/admin/growth/shipping-methods/${shippingMethodId}`).send({ active: false })).status, 404);
  const policies = await agent.patch("/api/admin/growth/delivery-policies").send({
    shippingPolicy: "Entregamos de lunes a viernes.",
    returnPolicy: "Cambios dentro de los 10 días.",
  });
  assert.equal(policies.status, 200);
  const pickup = await agent
    .post("/api/admin/growth/pickup-locations")
    .send({
      name: "Local Palermo",
      address: "Av. Santa Fe 3200",
      city: "CABA",
      province: "Buenos Aires",
      postalCode: "C1425",
      mapsUrl: "https://maps.google.com/?q=Av.+Santa+Fe+3200",
      phone: "1155555555",
      openingHours: "Lun a vie de 9 a 18 h",
      instructions: "Presentarse con el número de pedido",
      preparationMinutes: 120,
      active: true,
    });
  assert.equal(pickup.status, 201);
  pickupLocationId = pickup.body.location.id;
  const firstOrigin = await agent.post("/api/admin/growth/shipping-origins").send({
    name: "Depósito principal", address: "Av. Siempre Viva 123", city: "La Rioja", province: "La Rioja", postalCode: "5300", active: true,
  });
  assert.equal(firstOrigin.status, 201);
  const secondOrigin = await agent.post("/api/admin/growth/shipping-origins").send({
    name: "Depósito secundario", address: "Ruta 5 km 2", city: "Córdoba", province: "Córdoba", postalCode: "5000", active: true, isDefault: true,
  });
  assert.equal(secondOrigin.status, 201);
  assert.equal((await agent.patch(`/api/admin/growth/shipping-origins/${secondOrigin.body.origin.id}`).send({ active: false })).status, 200);
  const overview = await agent.get("/api/admin/growth/overview");
  assert.equal(overview.body.shippingOrigins.find((origin: { id: string }) => origin.id === firstOrigin.body.origin.id).isDefault, true);
  assert.equal(
    (await otherAgent.delete(`/api/admin/growth/coupons/${couponId}`)).status,
    404,
  );
  assert.equal(
    (await otherAgent.patch(`/api/admin/growth/pickup-locations/${pickupLocationId}`).send({ active: false })).status,
    404,
  );
});

test("retiro en local no pide domicilio, guarda snapshots y usa estados propios", async () => {
  const catalog = await request(app).get(`/api/storefront/${slug}`);
  assert.equal(catalog.body.store.pickupLocations[0].id, pickupLocationId);
  assert.match(catalog.body.store.pickupLocations[0].mapsUrl, /maps\.google\.com/);

  const checkout = await request(app)
    .post(`/api/storefront/${slug}/orders`)
    .send({
      customer: {
        email: "pickup@growth.test",
        firstName: "Retiro",
        lastName: "Local",
        phone: "1122334455",
      },
      items: [{ productId, variantId, quantity: 1 }],
      paymentMethod: "BANK_TRANSFER",
      fulfillmentType: "PICKUP",
      pickupLocationId,
      shippingMethodId: null,
    });
  assert.equal(checkout.status, 201);
  const orderId = checkout.body.order.id as string;
  const order = await database.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.equal(order.fulfillmentType, "PICKUP");
  assert.equal(order.shippingAddress, null);
  assert.equal(order.shippingInCents, 0);
  assert.equal(order.pickupLocationName, "Local Palermo");
  assert.match(order.pickupMapsUrl!, /maps\.google\.com/);

  await database.order.update({ where: { id: orderId }, data: { status: "PREPARING", paymentStatus: "APPROVED" } });
  const ready = await agent.patch(`/api/admin/orders/${orderId}`).send({ status: "READY_FOR_PICKUP" });
  assert.equal(ready.status, 200);
  assert.equal(ready.body.order.status, "READY_FOR_PICKUP");
  assert.ok(ready.body.order.pickupReadyAt);
  assert.equal(
    await database.notificationLog.count({ where: { tenantId, event: "ORDER_READY_FOR_PICKUP", recipient: "pickup@growth.test" } }),
    1,
  );
  const pickedUp = await agent.patch(`/api/admin/orders/${orderId}`).send({ status: "PICKED_UP" });
  assert.equal(pickedUp.status, 200);
  assert.equal(pickedUp.body.order.status, "PICKED_UP");
  assert.ok(pickedUp.body.order.pickupCompletedAt);
});

test("checkout usa snapshots de variante, cupón y envío y descuenta stock", async () => {
  const catalog = await request(app).get(`/api/storefront/${slug}`);
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.store.products[0].variants[0].id, variantId);
  assert.equal(
    catalog.body.store.shippingZones[0].methods[0].id,
    shippingMethodId,
  );
  assert.equal(catalog.body.store.shippingZones[0].methods[0].estimatedDaysMin, 2);
  assert.equal(catalog.body.store.settings.shippingPolicy, "Entregamos de lunes a viernes.");
  const checkout = await request(app)
    .post(`/api/storefront/${slug}/orders`)
    .send({
      customer: {
        email: "buyer@growth.test",
        firstName: "Buyer",
        lastName: "Growth",
        phone: "1122334455",
        shippingAddress: "Calle Growth 123",
        postalCode: "1000",
      },
      items: [{ productId, variantId, quantity: 2 }],
      paymentMethod: "BANK_TRANSFER",
      couponCode: "PILOTO10",
      shippingMethodId,
    });
  assert.equal(checkout.status, 201);
  assert.equal(checkout.body.order.totalInCents, 216000);
  const order = await database.order.findUniqueOrThrow({
    where: { id: checkout.body.order.id },
    include: { items: true },
  });
  assert.equal(order.subtotalInCents, 240000);
  assert.equal(order.discountInCents, 24000);
  assert.equal(order.shippingInCents, 0);
  assert.equal(order.shippingZoneName, "Argentina");
  assert.equal(order.shippingEstimatedDaysMin, 2);
  assert.equal(order.shippingEstimatedDaysMax, 4);
  assert.equal(order.shippingCarrierName, "OCA");
  assert.equal(order.shippingPolicySnapshot, "Entregamos de lunes a viernes.");
  assert.equal(order.returnPolicySnapshot, "Cambios dentro de los 10 días.");
  assert.equal(order.items[0]!.variantName, "Negra / M");
  assert.equal(
    (
      await database.productVariant.findUniqueOrThrow({
        where: { id: variantId },
      })
    ).stock,
    2,
  );
  assert.equal(
    (await database.coupon.findUniqueOrThrow({ where: { id: couponId } }))
      .usedCount,
    1,
  );
  await database.order.update({ where: { id: order.id }, data: { status: "PREPARING", paymentStatus: "APPROVED" } });
  const dispatch = await agent.post(`/api/admin/orders/${order.id}/dispatch`).send({
    carrier: "OCA",
    trackingCode: "ABC123",
    trackingUrl: null,
    estimatedDelivery: null,
  });
  assert.equal(dispatch.status, 200);
  assert.equal(dispatch.body.order.shipment.trackingUrl, "https://tracking.example/ABC123");
});

test("el plan único expone analytics y herramientas avanzadas", async () => {
  await database.order.updateMany({
    where: { tenantId },
    data: { paymentStatus: "APPROVED" },
  });
  const proOverview = await agent.get("/api/admin/growth/overview");
  assert.equal(proOverview.status, 200);
  assert.ok(proOverview.body.analytics.topProducts.length > 0);

  assert.ok(proOverview.body.coupons.length > 0);
  assert.ok(proOverview.body.variants.length > 0);
});

test("dominios verificados resuelven el tenant y analytics quedan aislados", async () => {
  const domain = await agent
    .post("/api/admin/growth/domains")
    .send({ hostname: "growth-shop.example" });
  assert.equal(domain.status, 201);
  await database.customDomain.update({
    where: { id: domain.body.domain.id },
    data: { status: "VERIFIED", verifiedAt: new Date() },
  });
  const resolved = await request(app).get(
    "/api/storefront/resolve-domain/growth-shop.example",
  );
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.slug, slug);
  await request(app)
    .post(`/api/storefront/${slug}/events`)
    .send({ type: "ADD_TO_CART", productId, sessionId: "session-growth" })
    .expect(204);
  const overview = await agent.get("/api/admin/growth/overview");
  assert.equal(overview.status, 200);
  assert.ok(overview.body.analytics.events.ADD_TO_CART >= 1);
  const otherOverview = await otherAgent.get("/api/admin/growth/overview");
  assert.equal(otherOverview.status, 200);
  assert.equal(otherOverview.body.analytics.events.ADD_TO_CART, undefined);
});

test("cancelar un retiro en efectivo listo y sin cobrar repone la variante una sola vez", async () => {
  await database.storeSettings.update({ where: { tenantId }, data: { cashOnPickupEnabled: true } });
  const inventoryBefore = await database.productVariant.findUniqueOrThrow({ where: { id: variantId } });
  const productBefore = await database.product.findUniqueOrThrow({ where: { id: productId } });
  const checkout = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer: { email: "retiro-efectivo@growth.test", firstName: "Retiro", lastName: "Efectivo", phone: "1122334455" },
    items: [{ productId, variantId, quantity: 1 }],
    paymentMethod: "CASH",
    fulfillmentType: "PICKUP",
    pickupLocationId,
  }).expect(201);
  const orderId = checkout.body.order.id;
  const path = `/api/admin/orders/${orderId}`;
  for (const status of ["CONFIRMED", "PREPARING", "READY_FOR_PICKUP", "CANCELLED", "CANCELLED"]) {
    await agent.patch(path).send({ status }).expect(200);
  }
  assert.equal((await database.order.findUniqueOrThrow({ where: { id: orderId } })).paymentStatus, "CANCELLED");
  assert.equal((await database.paymentAttempt.findFirstOrThrow({ where: { orderId, provider: "CASH" } })).status, "CANCELLED");
  assert.equal((await database.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock, inventoryBefore.stock);
  assert.equal((await database.product.findUniqueOrThrow({ where: { id: productId } })).stock, productBefore.stock);
});

test("la promoción general conserva el mejor precio por medio de pago y cotiza el total real", async (t) => {
  const promotionPath = "/api/admin/growth/storewide-promotion";
  await agent.put(promotionPath).send({ enabled: true, percentage: 100 }).expect(400);
  await agent.put(promotionPath).send({ enabled: true, percentage: 20, name: "A".repeat(61) }).expect(400);
  await agent.put(promotionPath).send({ enabled: true, percentage: 20, name: "  Semana de ofertas  " }).expect(200);
  const overview = await agent.get("/api/admin/growth/overview").expect(200);
  assert.deepEqual(overview.body.storewidePromotion, { enabled: true, percentage: 20, name: "Semana de ofertas" });
  const otherOverview = await otherAgent.get("/api/admin/growth/overview").expect(200);
  assert.equal(otherOverview.body.storewidePromotion.enabled, false);

  await database.storeSettings.update({
    where: { tenantId },
    data: { bankTransferDiscountPercentage: 20, cashDiscountPercentage: 30, cashOnPickupEnabled: true },
  });
  const product = await database.product.create({
    data: { tenantId, name: "Producto en oferta", sku: "PROMO-BASE", slug: "producto-en-oferta", stock: 10, priceInCents: 1_000_000 },
  });
  const catalog = await request(app).get(`/api/storefront/${slug}/products/${product.slug}`).expect(200);
  assert.equal(catalog.body.store.settings.storewideDiscountEnabled, true);
  assert.equal(catalog.body.store.settings.storewideDiscountName, "Semana de ofertas");
  assert.equal(catalog.body.product.priceInCents, 1_000_000);

  const orderPath = `/api/storefront/${slug}/orders`;
  const base = {
    customer: { email: "promo@growth.test", firstName: "Cliente", lastName: "Oferta", phone: "1122334455" },
    items: [{ productId: product.id, quantity: 1 }],
    fulfillmentType: "PICKUP",
    pickupLocationId,
    expectedStorewideDiscountPercentage: 20,
  };
  const transfer = await request(app).post(orderPath).send({ ...base, paymentMethod: "BANK_TRANSFER" }).expect(201);
  assert.equal(transfer.body.order.totalInCents, 800_000);
  const cash = await request(app).post(orderPath).send({ ...base, paymentMethod: "CASH" }).expect(201);
  assert.equal(cash.body.order.totalInCents, 700_000);
  const cashOrder = await database.order.findUniqueOrThrow({ where: { id: cash.body.order.id }, include: { items: true } });
  assert.equal(cashOrder.discountInCents, 200_000);
  assert.equal(cashOrder.paymentDiscountInCents, 100_000);
  assert.equal(cashOrder.items[0]?.listUnitPriceInCents, 1_000_000);
  assert.equal(cashOrder.items[0]?.unitPriceInCents, 700_000);

  const variant = await database.productVariant.create({
    data: { tenantId, productId: product.id, name: "Especial", sku: "PROMO-ESPECIAL", options: {}, stock: 2, priceInCents: 1_000_000, bankTransferPriceInCents: 650_000 },
  });
  const special = await request(app).post(orderPath).send({
    ...base, items: [{ ...base.items[0], variantId: variant.id }], paymentMethod: "BANK_TRANSFER",
  }).expect(201);
  assert.equal(special.body.order.totalInCents, 650_000);

  const destination = { countryCode: "AR", province: "Buenos Aires", city: "Promo Local", postalCode: "1000" };
  const zone = await database.shippingZone.create({ data: { tenantId, name: "Envío promoción", cities: [destination.city] } });
  const shipping = await database.shippingMethod.create({
    data: { tenantId, shippingZoneId: zone.id, name: "Entrega", priceInCents: 100_000, minimumOrderInCents: 900_000 },
  });
  const quote = await request(app).post(`/api/storefront/${slug}/shipping-quotes`).send({ destination, items: base.items }).expect(200);
  assert.equal(quote.body.merchandiseInCents, 800_000);
  assert.equal(quote.body.minimumOrderInCents, 900_000);
  await database.shippingMethod.update({ where: { id: shipping.id }, data: { minimumOrderInCents: null } });

  const originalEncryptionKey = environment.MP_TOKEN_ENCRYPTION_KEY;
  environment.MP_TOKEN_ENCRYPTION_KEY = "local-promotion-test-encryption-key";
  t.after(() => { environment.MP_TOKEN_ENCRYPTION_KEY = originalEncryptionKey; });
  await database.mercadoPagoConnection.create({
    data: {
      tenantId, mercadoPagoUserId: "promo-test", webhookKey: "growth-promotion-test",
      accessTokenEncrypted: encryptSecret("local-test-access"), refreshTokenEncrypted: encryptSecret("local-test-refresh"),
    },
  });
  const provider = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.mercadopago.com/checkout/preferences");
    const body = JSON.parse(String(init.body)) as { items: { quantity: number; unit_price: number }[] };
    assert.equal(body.items.reduce((sum, item) => sum + item.quantity * item.unit_price, 0), 8_200);
    return Response.json({ id: "growth-promo-preference", init_point: "https://example.test/checkout" });
  });
  const paidOnline = await request(app).post(orderPath).send({
    ...base,
    customer: { ...base.customer, postalCode: destination.postalCode, city: destination.city, province: destination.province, street: "Calle de prueba", streetNumber: "123" },
    fulfillmentType: "DELIVERY", pickupLocationId: null, shippingMethodId: shipping.id,
    paymentMethod: "MERCADO_PAGO", couponCode: "PILOTO10",
  }).expect(201);
  assert.equal(paidOnline.body.order.totalInCents, 820_000);
  assert.equal(provider.mock.callCount(), 1);
  provider.mock.restore();

  const disabled = await agent.put(promotionPath).send({ enabled: false, percentage: 20 }).expect(200);
  assert.equal(disabled.body.storewidePromotion.name, "Semana de ofertas");
  const hiddenPromotion = await request(app).get(`/api/storefront/${slug}`).expect(200);
  assert.equal(hiddenPromotion.body.store.settings.storewideDiscountName, null);
  await request(app).post(orderPath).send({ ...base, paymentMethod: "BANK_TRANSFER" }).expect(409);
  const productAfter = await database.product.findUniqueOrThrow({ where: { id: product.id } });
  assert.equal(productAfter.priceInCents, 1_000_000);
});
