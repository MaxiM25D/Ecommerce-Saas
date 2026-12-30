import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { PDFDocument } from "pdf-lib";
import request from "supertest";

import { app } from "../src/app.js";
import { database } from "../src/database.js";
import { processPendingNotifications } from "../src/services/notifications.js";
import { deleteStoredReceipt } from "../src/services/storage.js";

const slug = "checkout-orders-test";
const otherSlug = "checkout-orders-other";
const email = "owner@checkout-orders.test";
const otherEmail = "other@checkout-orders.test";
const password = "StrongPass123!";
const ownerAgent = request.agent(app);
const otherAgent = request.agent(app);
let productId = "";
let orderId = "";
let orderToken = "";
let shippingMethodId = "";

async function cleanup(): Promise<void> {
  const tenants = await database.tenant.findMany({
    where: { slug: { in: [slug, otherSlug] } },
    select: { id: true },
  });
  const receipts = await database.paymentReceipt.findMany({ where: { tenantId: { in: tenants.map(({ id }) => id) } } });
  await Promise.all(receipts.map((receipt) => deleteStoredReceipt(receipt)));
  await database.orderItem.deleteMany({
    where: { tenantId: { in: tenants.map(({ id }) => id) } },
  });
  await database.tenant.deleteMany({ where: { slug: { in: [slug, otherSlug] } } });
  await database.user.deleteMany({ where: { email: { in: [email, otherEmail] } } });
}

before(async () => {
  await cleanup();
  for (const [agent, ownerEmail, storeSlug] of [
    [ownerAgent, email, slug],
    [otherAgent, otherEmail, otherSlug],
  ] as const) {
    const registration = await agent.post("/api/auth/register").send({
      email: ownerEmail,
      password,
      firstName: "Owner",
      lastName: "Checkout",
      storeName: `Tienda ${storeSlug}`,
      storeSlug,
    });
    assert.equal(registration.status, 201);
  }

  const tenant = await database.tenant.findUniqueOrThrow({ where: { slug } });
  await database.user.update({ where: { email }, data: { emailVerifiedAt: new Date() } });
  const category = await database.category.create({
    data: { tenantId: tenant.id, name: "Checkout", slug: "checkout" },
  });
  const product = await database.product.create({
    data: {
      tenantId: tenant.id,
      categoryId: category.id,
      sku: "CHECKOUT-001",
      slug: "producto-checkout",
      name: "Producto Checkout",
      images: ["https://images.example.test/checkout-original.jpg"],
      featured: true,
      priceInCents: 123400,
      stock: 5,
      active: true,
    },
  });
  productId = product.id;
  const zone = await database.shippingZone.create({
    data: { tenantId: tenant.id, name: "Todo el país", postalPrefixes: [] },
  });
  const method = await database.shippingMethod.create({
    data: {
      tenantId: tenant.id,
      shippingZoneId: zone.id,
      name: "Envío estándar",
      priceInCents: 0,
      estimatedDaysMin: 2,
      estimatedDaysMax: 5,
    },
  });
  shippingMethodId = method.id;
  await ownerAgent.patch("/api/admin/store").send({
    bankName: "Banco Demo",
    bankAlias: "INFINITY.DEMO",
    bankHolder: "InfinityShop Demo",
    bankTransferEnabled: true,
  });
});

after(async () => {
  await cleanup();
  await database.$disconnect();
});

test("checkout copia precios y productos y descuenta stock", async () => {
  const response = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer: {
      email: "comprador@checkout.test",
      firstName: "María",
      lastName: "Cliente",
      phone: "+54 9 11 1234 5678",
      street: "Av. Siempre Viva",
      streetNumber: "742",
      apartment: "2° B",
      city: "Springfield",
      province: "Buenos Aires",
      postalCode: "1000",
      notes: "Entregar por la tarde",
    },
    items: [{ productId, quantity: 2 }],
    paymentMethod: "BANK_TRANSFER",
    shippingMethodId,
  });

  assert.equal(response.status, 201);
  assert.equal(response.body.order.totalInCents, 246800);
  assert.equal(response.body.payment.alias, "INFINITY.DEMO");
  orderId = response.body.order.id;
  orderToken = response.body.orderToken;

  const [product, order] = await Promise.all([
    database.product.findUniqueOrThrow({ where: { id: productId } }),
    database.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } }),
  ]);
  assert.equal(product.stock, 3);
  assert.equal(order.items[0]!.productName, "Producto Checkout");
  assert.equal(order.items[0]!.unitPriceInCents, 123400);
  assert.equal(order.shippingAddress, "Av. Siempre Viva 742, 2° B, Springfield, Buenos Aires");
  const notification = await database.notificationLog.findFirstOrThrow({ where: { tenantId: order.tenantId, event: "ORDER_CREATED", recipient: "comprador@checkout.test" } });
  assert.equal(notification.status, "PENDING");
  assert.equal(notification.attempts, 0);
  const sellerNotices = await database.notificationLog.findMany({ where: { orderId, event: "MERCHANT_ORDER_CREATED" } });
  assert.deepEqual(sellerNotices.map((notice) => notice.recipient), [email]);
  assert.match(sellerNotices[0]!.message, /Transferencia pendiente de aprobación/);
  assert.equal(sellerNotices[0]!.actionUrl, "/admin?tab=orders");
  await processPendingNotifications();
  const deliveredNotification = await database.notificationLog.findUniqueOrThrow({ where: { id: notification.id } });
  assert.equal(deliveredNotification.status, "SENT");
  assert.equal(deliveredNotification.attempts, 1);

  await database.product.update({ where: { id: productId }, data: {
    priceInCents: 999900, images: ["https://images.example.test/checkout-actual.jpg"],
  } });
  const snapshot = await database.orderItem.findFirstOrThrow({ where: { orderId } });
  assert.equal(snapshot.unitPriceInCents, 123400);
  const detail = await ownerAgent.get(`/api/admin/orders/${orderId}`).expect(200);
  assert.equal(detail.body.order.items[0].productImageUrl, "https://images.example.test/checkout-original.jpg");
  assert.deepEqual(detail.body.order.items[0].product.images, ["https://images.example.test/checkout-actual.jpg"]);
  const restocked = await ownerAgent.patch(`/api/admin/products/${productId}`).send({ stock: 3 }).expect(200);
  assert.equal(restocked.body.product.featured, true);
  assert.deepEqual(restocked.body.product.images, ["https://images.example.test/checkout-actual.jpg"]);
});

test("el seguimiento público requiere el token secreto del pedido", async () => {
  assert.equal((await request(app).get(`/api/storefront/${slug}/orders/${orderId}`)).status, 404);
  const allowed = await request(app)
    .get(`/api/storefront/${slug}/orders/${orderId}`)
    .set("x-order-token", orderToken);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.order.id, orderId);
});

test("stock insuficiente revierte el pedido completo", async () => {
  const response = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer: {
      email: "otro@example.com",
      firstName: "Otro",
      lastName: "Cliente",
      phone: "11111111",
      shippingAddress: "Dirección de prueba número 123",
      postalCode: "1000",
    },
    items: [{ productId, quantity: 99 }],
    shippingMethodId,
  });

  assert.equal(response.status, 409);
  assert.equal((await database.product.findUniqueOrThrow({ where: { id: productId } })).stock, 3);
  assert.equal(await database.order.count({ where: { customerEmail: "otro@example.com" } }), 0);
});

test("el panel administra estados y una cancelación repone stock una sola vez", async () => {
  assert.equal((await otherAgent.get(`/api/admin/orders/${orderId}`)).status, 404);
  assert.equal((await ownerAgent.patch(`/api/admin/orders/${orderId}`).send({ status: "DELIVERED" })).status, 409);

  const order = await database.order.findUniqueOrThrow({ where: { id: orderId } });
  const pdf = Buffer.from(await (await PDFDocument.create()).save());
  const proof = { filename: "whatsapp.pdf", contentType: "application/pdf" };
  const uploadPath = `/api/admin/orders/${orderId}/receipt`;
  await otherAgent.post(uploadPath).attach("receipt", pdf, proof).expect(404);
  await ownerAgent.post(uploadPath).attach("receipt", Buffer.from("invalid"), proof).expect(400);
  const uploaded = await ownerAgent.post(uploadPath).attach("receipt", pdf, proof).expect(200);
  assert.equal(uploaded.body.receipt.originalName, proof.filename);
  assert.equal(uploaded.body.history.note, "Comprobante de transferencia adjuntado por la tienda");
  assert.deepEqual((await ownerAgent.get(uploadPath).expect(200)).body, pdf);

  const confirmed = await ownerAgent.patch(`/api/admin/orders/${orderId}`).send({
    status: "CONFIRMED",
    paymentStatus: "APPROVED",
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.order.status, "CONFIRMED");
  assert.equal(confirmed.body.order.paymentStatus, "APPROVED");
  assert.ok(confirmed.body.order.statusHistory.some(({ note }: { note: string }) => note === "Transferencia confirmada con comprobante adjunto"));
  await ownerAgent.get(`/api/admin/orders/${orderId}/purchase-receipt`).expect(200).expect("Content-Type", /application\/pdf/);
  assert.equal(
    await database.notificationLog.count({
      where: {
        tenantId: order.tenantId,
        event: "ORDER_PAID",
        recipient: "comprador@checkout.test",
      },
    }),
    1,
  );

  const cancellations = await Promise.all([
    ownerAgent.patch(`/api/admin/orders/${orderId}`).send({ status: "CANCELLED" }),
    ownerAgent.patch(`/api/admin/orders/${orderId}`).send({ status: "CANCELLED" }),
  ]);
  assert.ok(cancellations.every(({ status }) => status === 200));
  assert.equal((await database.product.findUniqueOrThrow({ where: { id: productId } })).stock, 5);
});

test("la tienda confirma una transferencia acreditada sin comprobante y sigue preparando el pedido", async () => {
  const checkout = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer: {
      email: "sin-comprobante@checkout.test", firstName: "María", lastName: "Cliente", phone: "1155551212",
      street: "Av. Siempre Viva", streetNumber: "742", city: "Springfield", province: "Buenos Aires", postalCode: "1000",
    },
    items: [{ productId, quantity: 1 }], paymentMethod: "BANK_TRANSFER", shippingMethodId,
  }).expect(201);
  const id = checkout.body.order.id;
  const path = `/api/admin/orders/${id}`;
  const approval = { paymentStatus: "APPROVED", confirmWithoutReceipt: true };
  await otherAgent.patch(path).send(approval).expect(404);
  await database.order.update({ where: { id }, data: { stockExpiresAt: new Date(Date.now() - 1000) } });
  await ownerAgent.patch(path).send(approval).expect(409);
  await database.order.update({ where: { id }, data: { stockExpiresAt: new Date(Date.now() + 60_000) } });

  const missingConsent = await ownerAgent.patch(path).send({ paymentStatus: "APPROVED" }).expect(409);
  assert.match(missingConsent.body.message, /sin comprobante adjunto/);
  assert.equal((await database.order.findUniqueOrThrow({ where: { id } })).paymentStatus, "PENDING");

  const approved = await ownerAgent.patch(path).send(approval).expect(200);
  assert.equal(approved.body.order.status, "CONFIRMED");
  assert.equal(approved.body.order.stockStatus, "COMMITTED");
  assert.equal(approved.body.order.paymentReceipt, null);
  assert.ok(approved.body.order.paidAt);
  assert.ok(approved.body.order.statusHistory.some(({ note }: { note: string }) => note === "Transferencia confirmada sin comprobante adjunto"));
  assert.equal((await database.paymentAttempt.findFirstOrThrow({ where: { orderId: id } })).status, "APPROVED");
  await ownerAgent.patch(path).send({ status: "PREPARING" }).expect(200);
  await ownerAgent.get(`${path}/purchase-receipt`).expect(200);
  assert.equal(await database.notificationLog.count({ where: { orderId: id, event: "ORDER_PAID" } }), 1);

  const pdf = Buffer.from(await (await PDFDocument.create()).save());
  const proof = { filename: "recibido-despues.pdf", contentType: "application/pdf" };
  await request(app).post(`/api/storefront/${slug}/orders/${id}/receipt`).set("x-order-token", checkout.body.orderToken)
    .attach("receipt", pdf, proof).expect(409);
  await ownerAgent.post(`${path}/receipt`).attach("receipt", pdf, proof).expect(200);
  await ownerAgent.post(`${path}/receipt`).attach("receipt", pdf, proof).expect(409);
  await ownerAgent.patch(path).send({ status: "CANCELLED" }).expect(200);
});

test("el vendedor puede corregir el email y reenviar la confirmación", async () => {
  assert.equal(
    (await otherAgent.patch(`/api/admin/orders/${orderId}/contact-and-resend`).send({ email: "correcto@checkout.test" })).status,
    404,
  );
  assert.equal(
    (await ownerAgent.patch(`/api/admin/orders/${orderId}/contact-and-resend`).send({ email: "correo-invalido" })).status,
    400,
  );
  const corrected = await ownerAgent
    .patch(`/api/admin/orders/${orderId}/contact-and-resend`)
    .send({ email: "correcto@checkout.test" });
  assert.equal(corrected.status, 200);
  assert.equal(corrected.body.customerEmail, "correcto@checkout.test");
  assert.equal(corrected.body.notification.status, "PENDING");

  const detail = await ownerAgent.get(`/api/admin/orders/${orderId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.order.customerEmail, "correcto@checkout.test");
  assert.equal(detail.body.order.notificationLogs[0].recipient, "correcto@checkout.test");
  assert.match(detail.body.order.statusHistory.at(-1).note, /Email de contacto corregido/);
});

test("el checkout aplica la zona postal más específica y usa la zona general como respaldo", async () => {
  const tenant = await database.tenant.findUniqueOrThrow({ where: { slug } });
  const specificZone = await database.shippingZone.create({
    data: { tenantId: tenant.id, name: "La Rioja capital", postalPrefixes: ["5300"] },
  });
  const specificMethod = await database.shippingMethod.create({
    data: {
      tenantId: tenant.id,
      shippingZoneId: specificZone.id,
      name: "Entrega regional",
      priceInCents: 250000,
      estimatedDaysMin: 1,
      estimatedDaysMax: 2,
    },
  });
  const customer = {
    email: "postal@checkout.test",
    firstName: "Zona",
    lastName: "Postal",
    phone: "3804000000",
    street: "Pelagio Luna",
    streetNumber: "100",
    city: "La Rioja",
    province: "La Rioja",
    postalCode: "F5300ABC",
  };

  const rejectedFallback = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer,
    items: [{ productId, quantity: 1 }],
    paymentMethod: "BANK_TRANSFER",
    shippingMethodId,
  });
  assert.equal(rejectedFallback.status, 409);
  assert.match(rejectedFallback.body.message, /código postal/);

  const specific = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer,
    items: [{ productId, quantity: 1 }],
    paymentMethod: "BANK_TRANSFER",
    shippingMethodId: specificMethod.id,
  });
  assert.equal(specific.status, 201);
  assert.equal(
    (await database.order.findUniqueOrThrow({ where: { id: specific.body.order.id } })).shippingInCents,
    250000,
  );

  const fallback = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer: { ...customer, email: "fallback@checkout.test", postalCode: "9999" },
    items: [{ productId, quantity: 1 }],
    paymentMethod: "BANK_TRANSFER",
    shippingMethodId,
  });
  assert.equal(fallback.status, 201);
  assert.equal(
    (await database.order.findUniqueOrThrow({ where: { id: fallback.body.order.id } })).shippingInCents,
    0,
  );
});

test("efectivo al retirar aplica el precio especial y permite preparar y entregar con cobro al final", async () => {
  const tenant = await database.tenant.findUniqueOrThrow({ where: { slug } });
  const category = await database.category.findFirstOrThrow({ where: { tenantId: tenant.id } });
  const product = await database.product.create({
    data: {
      tenantId: tenant.id,
      categoryId: category.id,
      sku: "CASH-001",
      slug: "producto-efectivo",
      name: "Producto efectivo",
      priceInCents: 100_000,
      cashPriceInCents: 82_000,
      stock: 2,
      active: true,
    },
  });
  const pickup = await database.pickupLocation.create({
    data: { tenantId: tenant.id, name: "Local", address: "Calle 1", city: "La Rioja", province: "La Rioja", active: true },
  });
  await database.storeSettings.update({
    where: { tenantId: tenant.id },
    data: { cashOnPickupEnabled: true, cashDiscountPercentage: 5 },
  });
  const customer = {
    email: "efectivo@checkout.test",
    firstName: "Pago",
    lastName: "Local",
    phone: "3804000010",
  };
  const rejected = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer: { ...customer, street: "Calle", streetNumber: "1", city: "La Rioja", province: "La Rioja", postalCode: "5300" },
    items: [{ productId: product.id, quantity: 1 }],
    paymentMethod: "CASH",
    fulfillmentType: "DELIVERY",
    shippingMethodId,
  });
  assert.equal(rejected.status, 409);

  const checkout = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer,
    items: [{ productId: product.id, quantity: 1 }],
    paymentMethod: "CASH",
    fulfillmentType: "PICKUP",
    pickupLocationId: pickup.id,
  });
  assert.equal(checkout.status, 201);
  assert.equal(checkout.body.payment.method, "CASH");
  assert.equal(checkout.body.order.totalInCents, 82_000);
  const order = await database.order.findUniqueOrThrow({ where: { id: checkout.body.order.id }, include: { items: true } });
  assert.equal(order.subtotalInCents, 100_000);
  assert.equal(order.paymentDiscountInCents, 18_000);
  assert.equal(order.items[0]?.listUnitPriceInCents, 100_000);
  assert.equal(order.items[0]?.unitPriceInCents, 82_000);
  const seller = await database.notificationLog.findFirstOrThrow({ where: { orderId: order.id, event: "MERCHANT_ORDER_CREATED", recipient: email } });
  assert.match(seller.message, /Efectivo al retirar/);

  const adminOrder = `/api/admin/orders/${order.id}`;
  const range = new URLSearchParams({ from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() });
  await database.order.update({ where: { id: order.id }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
  await otherAgent.patch(adminOrder).send({ status: "CONFIRMED" }).expect(404);
  await ownerAgent.patch(adminOrder).send({ paymentStatus: "APPROVED" }).expect(409);
  const confirmed = await ownerAgent.patch(adminOrder).send({ status: "CONFIRMED" }).expect(200);
  assert.equal(confirmed.body.order.paymentStatus, "PENDING");
  assert.equal(confirmed.body.order.stockStatus, "COMMITTED");
  assert.equal(confirmed.body.order.stockExpiresAt, null);
  await ownerAgent.patch(adminOrder).send({ status: "PREPARING" }).expect(200);
  const ready = await ownerAgent.patch(adminOrder).send({ status: "READY_FOR_PICKUP" }).expect(200);
  assert.equal(ready.body.order.paymentStatus, "PENDING");
  await ownerAgent.get(`${adminOrder}/purchase-receipt`).expect(404);
  const beforeCollection = await ownerAgent.get(`/api/admin/management/overview?${range}`).expect(200);
  assert.ok(!beforeCollection.body.recentSales.some((sale: { id: string }) => sale.id === order.id));
  const readyRetry = await ownerAgent.patch(adminOrder).send({ status: "READY_FOR_PICKUP" }).expect(200);
  assert.equal(readyRetry.body.order.pickupReadyAt, ready.body.order.pickupReadyAt);
  const readyEmails = await database.notificationLog.findMany({ where: { orderId: order.id, event: "ORDER_READY_FOR_PICKUP" } });
  assert.equal(readyEmails.length, 1);
  assert.equal(readyEmails[0]!.recipient, customer.email);
  assert.match(readyEmails[0]!.message, /Calle 1/);
  assert.match(readyEmails[0]!.message, /Importe a pagar en efectivo/);

  const trackingPath = `/api/storefront/${slug}/orders/${order.id}`;
  const publicOrder = await request(app).get(trackingPath).set("x-order-token", checkout.body.orderToken).expect(200);
  assert.equal(publicOrder.body.order.status, "READY_FOR_PICKUP");
  assert.equal(publicOrder.body.order.paymentStatus, "PENDING");
  await ownerAgent.patch(adminOrder).send({ status: "PICKED_UP" }).expect(409);
  const collectAndDeliver = { status: "PICKED_UP", paymentStatus: "APPROVED" };
  const collected = await ownerAgent.patch(adminOrder).send(collectAndDeliver).expect(200);
  assert.equal(collected.body.order.status, "PICKED_UP");
  assert.equal(collected.body.order.paymentStatus, "APPROVED");
  const repeated = await ownerAgent.patch(adminOrder).send(collectAndDeliver).expect(200);
  assert.equal(repeated.body.order.pickupCompletedAt, collected.body.order.pickupCompletedAt);
  assert.equal(repeated.body.order.paidAt, collected.body.order.paidAt);
  assert.equal((await database.paymentAttempt.findFirstOrThrow({ where: { orderId: order.id, provider: "CASH" } })).status, "APPROVED");
  assert.equal(await database.notificationLog.count({ where: { orderId: order.id, event: "ORDER_PAID" } }), 1);
  assert.equal((await database.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 1);
  const overview = await ownerAgent.get(`/api/admin/management/overview?${range}`).expect(200);
  assert.equal(overview.body.recentSales.find((sale: { id: string }) => sale.id === order.id)?.channel, "ONLINE");
  assert.deepEqual(overview.body.today.channelBreakdown, [{ channel: "ONLINE", paymentMethod: "CASH", _count: 1, _sum: { totalInCents: 82_000 } }]);

  const receipt = await ownerAgent.get(`${adminOrder}/purchase-receipt`).expect(200).expect("Content-Type", /application\/pdf/);
  assert.match(receipt.headers["content-disposition"], /comprobante-compra-\d+\.pdf/);
  assert.equal((await PDFDocument.load(receipt.body)).getTitle(), `Comprobante de compra #${order.number}`);
  await otherAgent.get(`${adminOrder}/purchase-receipt`).expect(404);
  await otherAgent.post(`${adminOrder}/purchase-receipt/share`).expect(404);
  const share = await ownerAgent.post(`${adminOrder}/purchase-receipt/share`).expect(201);
  const chat = new URL(share.body.whatsappUrl);
  assert.equal(chat.hostname, "wa.me");
  assert.equal(chat.pathname, "/5493804000010");
  const sharedPdf = new URL(chat.searchParams.get("text")!.split("Descargar PDF: ")[1]!);
  await request(app).get(sharedPdf.pathname.replace(slug, otherSlug) + sharedPdf.search).expect(404);
  await request(app).get(sharedPdf.pathname).expect(404);
  await request(app).get(sharedPdf.pathname + sharedPdf.search).expect(200).expect("Cache-Control", "private, no-store");
  await database.purchaseReceiptShare.updateMany({ where: { orderId: order.id }, data: { expiresAt: new Date(0) } });
  await request(app).get(sharedPdf.pathname + sharedPdf.search).expect(404);
  await processPendingNotifications(100);
  assert.equal((await database.notificationLog.findFirstOrThrow({ where: { orderId: order.id, event: "ORDER_PAID" } })).status, "SENT");
});

test("una venta de local entra una sola vez en el historial y se puede descargar sin teléfono", async () => {
  const sales = "/api/admin/management/sales";
  const input = {
    operationId: randomUUID(),
    items: [{ productId, quantity: 1 }],
    paymentMethod: "OTHER",
    customer: { name: "Compra presencial", email: "presencial@checkout.test" },
  };
  const local = await ownerAgent.post(sales).send(input).expect(201);
  const repeated = await ownerAgent.post(sales).send(input).expect(201);
  const id = local.body.sale.id;
  assert.equal(repeated.body.sale.id, id);
  assert.equal(await database.notificationLog.count({ where: { orderId: id, event: "ORDER_PAID" } }), 1);
  const history = (channel: string) => ownerAgent.get(`/api/admin/management/overview?channel=${channel}`).expect(200);
  const all = await history("ALL");
  const channelRows: Array<{ channel: string }> = all.body.today.channelBreakdown;
  assert.ok(channelRows.some(({ channel }) => channel === "ONLINE"));
  assert.ok(channelRows.some(({ channel }) => channel === "LOCAL"));
  assert.deepEqual((await history("LOCAL")).body.recentSales.map((sale: { id: string }) => sale.id), [id]);
  assert.ok((await history("ONLINE")).body.recentSales.every((sale: { channel: string }) => sale.channel === "ONLINE"));
  await ownerAgent.get(`/api/admin/orders/${id}/purchase-receipt`).expect(200);
  await ownerAgent.post(`/api/admin/orders/${id}/purchase-receipt/share`).expect(422);
  await ownerAgent.post(`${sales}/${id}/cancel`).expect(200);
  assert.equal((await history("LOCAL")).body.recentSales[0].status, "CANCELLED");
  assert.ok(!(await history("ALL")).body.today.channelBreakdown.some(({ channel }: { channel: string }) => channel === "LOCAL"));
  await ownerAgent.get(`/api/admin/orders/${id}/purchase-receipt`).expect(404);
});

test("el comprador puede retomar Mercado Pago o cancelar para elegir otro medio", async () => {
  const tenant = await database.tenant.findUniqueOrThrow({ where: { slug } });
  const category = await database.category.findFirstOrThrow({ where: { tenantId: tenant.id } });
  const recoverableProduct = await database.product.create({
    data: {
      tenantId: tenant.id,
      categoryId: category.id,
      sku: "RECOVERY-001",
      slug: "producto-recuperacion-pago",
      name: "Producto recuperación de pago",
      priceInCents: 450000,
      stock: 2,
      active: true,
    },
  });
  const checkout = await request(app).post(`/api/storefront/${slug}/orders`).send({
    customer: {
      email: "recuperacion@checkout.test",
      firstName: "Pago",
      lastName: "Pendiente",
      phone: "3804000001",
      street: "San Martín",
      streetNumber: "250",
      city: "La Rioja",
      province: "La Rioja",
      postalCode: "9999",
    },
    items: [{ productId: recoverableProduct.id, quantity: 1 }],
    paymentMethod: "BANK_TRANSFER",
    shippingMethodId,
  });
  assert.equal(checkout.status, 201);
  const recoverableOrderId = checkout.body.order.id as string;
  const recoverableOrderToken = checkout.body.orderToken as string;
  const checkoutUrl = "https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=recovery-test";
  await database.order.update({
    where: { id: recoverableOrderId },
    data: { paymentMethod: "MERCADO_PAGO" },
  });
  await database.paymentAttempt.create({
    data: {
      tenantId: tenant.id,
      orderId: recoverableOrderId,
      provider: "MERCADO_PAGO",
      idempotencyKey: "checkout-recovery-test",
      preferenceId: "checkout-recovery-preference",
      checkoutUrl,
      amountInCents: 450000,
      currency: "ARS",
    },
  });

  const resumed = await request(app)
    .post(`/api/storefront/${slug}/orders/${recoverableOrderId}/mercadopago`)
    .set("x-order-token", recoverableOrderToken);
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.payment.checkoutUrl, checkoutUrl);
  assert.equal(
    (await request(app).post(`/api/storefront/${slug}/orders/${recoverableOrderId}/cancel`)).status,
    404,
  );

  const cancelled = await request(app)
    .post(`/api/storefront/${slug}/orders/${recoverableOrderId}/cancel`)
    .set("x-order-token", recoverableOrderToken);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.cancelled, true);
  const [cancelledOrder, restoredProduct, paymentAttempt] = await Promise.all([
    database.order.findUniqueOrThrow({ where: { id: recoverableOrderId } }),
    database.product.findUniqueOrThrow({ where: { id: recoverableProduct.id } }),
    database.paymentAttempt.findFirstOrThrow({ where: { orderId: recoverableOrderId } }),
  ]);
  assert.equal(cancelledOrder.status, "CANCELLED");
  assert.equal(cancelledOrder.paymentStatus, "CANCELLED");
  assert.equal(cancelledOrder.stockStatus, "RELEASED");
  assert.equal(restoredProduct.stock, 2);
  assert.equal(paymentAttempt.status, "CANCELLED");
  assert.equal(
    (await request(app)
      .post(`/api/storefront/${slug}/orders/${recoverableOrderId}/cancel`)
      .set("x-order-token", recoverableOrderToken)).status,
    409,
  );
  assert.equal(
    (await request(app)
      .post(`/api/storefront/${slug}/orders/${recoverableOrderId}/mercadopago`)
      .set("x-order-token", recoverableOrderToken)).status,
    404,
  );
});
