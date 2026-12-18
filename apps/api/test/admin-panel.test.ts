import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import bcrypt from "bcryptjs";
import request from "supertest";

import { app } from "../src/app.js";
import { database } from "../src/database.js";

const ownerEmail = "owner@admin-panel-test.local";
const otherEmail = "other@admin-panel-test.local";
const staffEmail = "staff@admin-panel-test.local";
const ownerSlug = "admin-panel-alpha";
const otherSlug = "admin-panel-beta";
const password = "StrongPass123!";

const ownerAgent = request.agent(app);
const otherAgent = request.agent(app);
const staffAgent = request.agent(app);
let ownerCategoryId = "";
let otherCategoryId = "";
let ownerProductId = "";
let otherProductId = "";

async function cleanup(): Promise<void> {
  await database.order.deleteMany({ where: { tenant: { slug: { in: [ownerSlug, otherSlug] } } } });
  await database.tenant.deleteMany({ where: { slug: { in: [ownerSlug, otherSlug] } } });
  await database.user.deleteMany({
    where: { email: { in: [ownerEmail, otherEmail, staffEmail] } },
  });
}

before(async () => {
  await cleanup();

  for (const [agent, email, slug, name] of [
    [ownerAgent, ownerEmail, ownerSlug, "Tienda Alpha"],
    [otherAgent, otherEmail, otherSlug, "Tienda Beta"],
  ] as const) {
    const response = await agent.post("/api/auth/register").send({
      email,
      password,
      firstName: "Admin",
      lastName: "Test",
      storeName: name,
      storeSlug: slug,
    });
    assert.equal(response.status, 201);
  }
});

after(async () => {
  await cleanup();
  await database.$disconnect();
});

test("cada tienda crea y lista únicamente sus categorías", async () => {
  const rejectedTenantId = await ownerAgent.post("/api/admin/categories").send({
    name: "Manipulada",
    slug: "manipulada",
    tenantId: "otro-tenant",
  });
  assert.equal(rejectedTenantId.status, 400);

  const ownerCategory = await ownerAgent
    .post("/api/admin/categories")
    .send({ name: "Ropa", slug: "ropa" });
  const otherCategory = await otherAgent
    .post("/api/admin/categories")
    .send({ name: "Hogar", slug: "hogar" });

  assert.equal(ownerCategory.status, 201);
  assert.equal(otherCategory.status, 201);
  ownerCategoryId = ownerCategory.body.category.id;
  otherCategoryId = otherCategory.body.category.id;

  const ownerList = await ownerAgent.get("/api/admin/categories");
  assert.equal(ownerList.status, 200);
  assert.deepEqual(ownerList.body.categories.map(({ slug }: { slug: string }) => slug), ["ropa"]);
});

test("productos controlan precio, stock, imágenes, categoría y estado", async () => {
  const crossTenantCategory = await ownerAgent.post("/api/admin/products").send({
    categoryId: otherCategoryId,
    sku: "ALPHA-INVALID",
    slug: "producto-invalido",
    name: "Producto inválido",
    priceInCents: 1000,
    stock: 1,
    images: [],
    active: true,
  });
  assert.equal(crossTenantCategory.status, 400);

  const ownerProduct = await ownerAgent.post("/api/admin/products").send({
    categoryId: ownerCategoryId,
    sku: "ALPHA-001",
    slug: "campera-alpha",
    name: "Campera Alpha",
    description: "Producto de prueba",
    priceInCents: 125000,
    stock: 9,
    images: ["https://images.example.com/campera-alpha.jpg"],
    active: true,
  });
  const otherProduct = await otherAgent.post("/api/admin/products").send({
    categoryId: otherCategoryId,
    sku: "BETA-001",
    slug: "lampara-beta",
    name: "Lámpara Beta",
    priceInCents: 89000,
    stock: 4,
    images: [],
    active: true,
  });

  assert.equal(ownerProduct.status, 201);
  assert.equal(otherProduct.status, 201);
  ownerProductId = ownerProduct.body.product.id;
  otherProductId = otherProduct.body.product.id;

  const update = await ownerAgent.patch(`/api/admin/products/${ownerProductId}`).send({
    priceInCents: 135000,
    stock: 7,
    active: false,
    images: [
      "https://images.example.com/campera-alpha.jpg",
      "https://images.example.com/campera-alpha-2.jpg",
    ],
  });
  assert.equal(update.status, 200);
  assert.equal(update.body.product.priceInCents, 135000);
  assert.equal(update.body.product.stock, 7);
  assert.equal(update.body.product.active, false);
  assert.equal(update.body.product.images.length, 2);

  const ownerList = await ownerAgent.get("/api/admin/products");
  assert.equal(ownerList.body.products.length, 1);
  assert.equal(ownerList.body.products[0].sku, "ALPHA-001");

  const crossTenantUpdate = await ownerAgent
    .patch(`/api/admin/products/${otherProductId}`)
    .send({ stock: 999 });
  assert.equal(crossTenantUpdate.status, 404);
});

test("los encuadres siguen a cada foto cuando se cambia la portada o se elimina una imagen", async () => {
  const url = "/api/admin/products";
  const images = ["https://images.example.com/front.jpg", "https://images.example.com/back.jpg"];
  const frame = { url: images[1], index: 1, aspectRatio: 1.5, zoom: 1.2, x: 0.25, y: 0.75 };
  const created = await ownerAgent.post(url).send({
    sku: "ALPHA-FRAME", slug: "campera-con-fotos", name: "Campera con fotos",
    priceInCents: 2000, stock: 1, images, imageFrames: [frame],
  }).expect(201);
  const productUrl = `${url}/${created.body.product.id}`;
  const publicUrl = `/api/storefront/${ownerSlug}/products/campera-con-fotos`;
  assert.deepEqual((await request(app).get(publicUrl).expect(200)).body.product.imageFrames, [frame]);

  await ownerAgent.patch(productUrl).send({ images: [images[1]], imageFrames: [frame] }).expect(400);
  const coverFrame = { ...frame, index: 0 };
  const cover = await ownerAgent.patch(productUrl).send({ images: [images[1]], imageFrames: [coverFrame] }).expect(200);
  assert.deepEqual(cover.body.product.images, [images[1]]);
  assert.deepEqual(cover.body.product.imageFrames, [coverFrame]);
  const removed = await ownerAgent.patch(productUrl).send({ images: [], imageFrames: [] }).expect(200);
  assert.deepEqual(removed.body.product.images, []);
  assert.deepEqual(removed.body.product.imageFrames, []);
  await ownerAgent.delete(productUrl).expect(204);
});

test("el catálogo pagina, busca y filtra los productos en el servidor", async () => {
  const response = await ownerAgent
    .get("/api/admin/products")
    .query({ search: "campera", visibility: "HIDDEN", page: 1, pageSize: 1 });

  assert.equal(response.status, 200);
  assert.equal(response.body.products.length, 1);
  assert.equal(response.body.products[0].sku, "ALPHA-001");
  assert.deepEqual(response.body.pagination, { page: 1, pageSize: 1, total: 1, totalPages: 1 });
  assert.equal(response.body.summary.total, 1);
  assert.equal(response.body.summary.active, 0);
  assert.equal(typeof response.body.summary.limit, "number");
});

test("la importación CSV valida primero y luego crea productos y categorías", async () => {
  const csv = [
    "SKU;Nombre;Precio;Stock;Categoría;Marca;Etiquetas;Activo",
    "ALPHA-CSV;Producto desde Excel;25.500,50;12;Importados;InfinityDev;hogar|nuevo;Sí",
  ].join("\r\n");

  const preview = await ownerAgent
    .post("/api/admin/products/import/preview")
    .field("mode", "CREATE_ONLY")
    .attach("file", Buffer.from(csv, "utf8"), { filename: "productos.csv", contentType: "text/csv" });

  assert.equal(preview.status, 200);
  assert.equal(preview.body.valid, true);
  assert.equal(preview.body.creates, 1);
  assert.equal(preview.body.updates, 0);
  assert.deepEqual(preview.body.categoriesToCreate, ["Importados"]);
  assert.equal(preview.body.sample[0].priceInCents, 2550050);

  const imported = await ownerAgent
    .post("/api/admin/products/import")
    .field("mode", "CREATE_ONLY")
    .attach("file", Buffer.from(csv, "utf8"), { filename: "productos.csv", contentType: "text/csv" });

  assert.equal(imported.status, 201);
  assert.deepEqual(imported.body, { created: 1, updated: 0, categoriesCreated: 1, total: 1 });

  const product = await database.product.findFirstOrThrow({ where: { sku: "ALPHA-CSV" }, include: { category: true } });
  assert.equal(product.tenantId, (await database.tenant.findUniqueOrThrow({ where: { slug: ownerSlug } })).id);
  assert.equal(product.priceInCents, 2550050);
  assert.equal(product.category?.name, "Importados");
  await database.product.delete({ where: { id: product.id } });
  await database.category.delete({ where: { id: product.categoryId! } });
});

test("configuración y dashboard pertenecen a la tienda de la sesión", async () => {
  const settings = await ownerAgent.patch("/api/admin/store").send({
    name: "Alpha renovada",
    description: "Tienda de indumentaria",
    logoUrl: "https://images.example.com/alpha-logo.png",
    bannerUrl: "/demo-store/coleccion-nebula.webp",
    primaryColor: "#B89B72",
    contactEmail: "ventas@alpha.test",
    whatsapp: "+5491100000000",
    instagramUrl: "https://instagram.com/alpha",
    facebookUrl: "https://facebook.com/alpha",
    tiktokUrl: "https://tiktok.com/@alpha",
    xUrl: "https://x.com/alpha",
    youtubeUrl: "https://youtube.com/@alpha",
    currency: "ars",
  });
  assert.equal(settings.status, 200);
  assert.equal(settings.body.store.name, "Alpha renovada");
  assert.equal(settings.body.store.settings.currency, "ARS");
  assert.equal(settings.body.store.settings.instagramUrl, "https://instagram.com/alpha");
  assert.equal(settings.body.store.settings.bannerUrl, "/demo-store/coleccion-nebula.webp");

  const publicStore = await request(app).get(`/api/storefront/${ownerSlug}`);
  assert.equal(publicStore.status, 200);
  assert.equal(publicStore.body.store.settings.youtubeUrl, "https://youtube.com/@alpha");
  assert.equal(
    (await ownerAgent.patch("/api/admin/store").send({ instagramUrl: "https://example.com/no-es-instagram" })).status,
    400,
  );

  const dashboard = await ownerAgent.get("/api/admin/dashboard");
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.body.metrics.categories, 1);
  assert.equal(dashboard.body.metrics.products, 1);
  assert.equal(dashboard.body.metrics.activeProducts, 0);
});

test("STAFF puede consultar pero no modificar el catálogo", async () => {
  const tenant = await database.tenant.findUniqueOrThrow({ where: { slug: ownerSlug } });
  const staff = await database.user.create({
    data: {
      email: staffEmail,
      passwordHash: await bcrypt.hash(password, 12),
      firstName: "Staff",
      lastName: "Test",
      memberships: { create: { tenantId: tenant.id, role: "STAFF" } },
    },
  });
  assert.ok(staff.id);

  const login = await staffAgent
    .post("/api/auth/login")
    .send({ email: staffEmail, password, tenantSlug: ownerSlug });
  assert.equal(login.status, 200);
  assert.equal((await staffAgent.get("/api/admin/products")).status, 200);
  assert.equal(
    (
      await staffAgent
        .post("/api/admin/categories")
        .send({ name: "Sin permiso", slug: "sin-permiso" })
    ).status,
    403,
  );
});

test("gestión registra una venta local, descuenta stock y lo repone al anular", async () => {
  const tenant = await database.tenant.findUniqueOrThrow({ where: { slug: ownerSlug } });
  const managementCategory = await database.category.create({ data: { tenantId: tenant.id, name: "Gestión local", slug: "gestion-local" } });
  const product = await database.product.create({ data: {
    tenantId: tenant.id, categoryId: managementCategory.id, sku: "LOCAL-001", slug: "producto-local", name: "Producto del local",
    images: ["https://cdn.example.com/producto-local.jpg"], priceInCents: 100_000, cashPriceInCents: 90_000, stock: 8, active: true,
  } });

  const created = await staffAgent.post("/api/admin/management/sales").send({
    operationId: "9df5926f-8793-42e3-869c-1c369c42c1ed",
    items: [{ productId: product.id, quantity: 2 }],
    discount: { type: "PERCENTAGE", value: 10 },
    paymentMethod: "CASH",
    customer: { name: "Cliente mostrador", email: "", phone: "" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.sale.channel, "LOCAL");
  assert.equal(created.body.sale.subtotalInCents, 200_000);
  assert.equal(created.body.sale.paymentDiscountInCents, 20_000);
  assert.equal(created.body.sale.discountInCents, 18_000);
  assert.equal(created.body.sale.totalInCents, 162_000);
  assert.equal(created.body.sale.items[0].listUnitPriceInCents, 100_000);
  assert.equal(created.body.sale.items[0].unitPriceInCents, 90_000);
  assert.equal((await database.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 6);
  assert.equal(await database.stockMovement.count({ where: { orderId: created.body.sale.id, type: "LOCAL_SALE" } }), 1);

  const suggested = await staffAgent.get("/api/admin/management/catalog?mode=SUGGESTED&pageSize=8");
  assert.equal(suggested.status, 200);
  assert.equal(suggested.body.mode, "SUGGESTED");
  assert.equal(suggested.body.products[0].id, product.id);
  assert.equal(suggested.body.products[0].images[0], "https://cdn.example.com/producto-local.jpg");
  assert.ok(suggested.body.categories.some((category: { id: string }) => category.id === managementCategory.id));

  const categoryCatalog = await staffAgent.get(`/api/admin/management/catalog?mode=ALL&categoryId=${managementCategory.id}&pageSize=8`);
  assert.equal(categoryCatalog.status, 200);
  assert.ok(categoryCatalog.body.products.length > 0);
  assert.ok(categoryCatalog.body.products.every((item: { category: { id: string } | null }) => item.category?.id === managementCategory.id));

  const retried = await staffAgent.post("/api/admin/management/sales").send({
    operationId: "9df5926f-8793-42e3-869c-1c369c42c1ed",
    items: [{ productId: product.id, quantity: 2 }],
    discount: { type: "PERCENTAGE", value: 10 },
    paymentMethod: "CASH",
  });
  assert.equal(retried.status, 201);
  assert.equal(retried.body.sale.id, created.body.sale.id);
  assert.equal((await database.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 6);

  const cancelled = await ownerAgent.post(`/api/admin/management/sales/${created.body.sale.id}/cancel`);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.sale.status, "CANCELLED");
  assert.equal((await database.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 8);

  const adjusted = await ownerAgent.post("/api/admin/management/stock-adjustments").send({
    productId: product.id, newStock: 11, note: "Recuento físico",
  });
  assert.equal(adjusted.status, 201);
  assert.equal(adjusted.body.movement.quantityDelta, 3);
  assert.equal(adjusted.body.movement.stockAfter, 11);
});

test("el CRUD elimina recursos propios en orden seguro", async () => {
  const categoryInUse = await ownerAgent.delete(`/api/admin/categories/${ownerCategoryId}`);
  assert.equal(categoryInUse.status, 409);

  assert.equal((await ownerAgent.delete(`/api/admin/products/${ownerProductId}`)).status, 204);
  assert.equal((await ownerAgent.delete(`/api/admin/categories/${ownerCategoryId}`)).status, 204);
  assert.equal((await ownerAgent.delete(`/api/admin/products/${otherProductId}`)).status, 404);
});

test("las referencias de SKU muestran la serie de la tienda en orden de alta", async () => {
  const alpha = await database.tenant.findUniqueOrThrow({ where: { slug: ownerSlug } });
  const beta = await database.tenant.findUniqueOrThrow({ where: { slug: otherSlug } });
  const products = [
    { tenantId: alpha.id, sku: "CAD-003-AB", createdAt: new Date("2026-01-01T10:00:00Z") },
    { tenantId: alpha.id, sku: "CAD-004-AB", createdAt: new Date("2026-01-01T11:00:00Z") },
    { tenantId: beta.id, sku: "CAD-005-AB", createdAt: new Date("2026-01-01T12:00:00Z") },
    { tenantId: alpha.id, sku: "004", createdAt: new Date("2026-01-01T13:00:00Z") },
  ];
  await database.product.createMany({ data: products.map((item, index) => ({
    ...item, slug: `serie-sku-${index}`, name: `Referencia ${index}`, priceInCents: 1000, stock: 0, active: false,
  })) });

  const route = "/api/admin/products/sku-suggestions";
  const { body: family } = await ownerAgent.get(route).query({ sku: "cad-005-ab" }).expect(200);
  assert.deepEqual(family.recent.map(({ sku }: { sku: string }) => sku), ["CAD-004-AB", "CAD-003-AB"]);
  assert.equal(family.nextSku, "CAD-005-AB");
  assert.equal(family.inUse, false);
  const { body: numeric } = await ownerAgent.get(route).query({ sku: "005" }).expect(200);
  assert.equal(numeric.recent[0].sku, "004");
  assert.equal(numeric.nextSku, "005");
  const { body: taken } = await ownerAgent.get(route).query({ sku: "CAD-004-AB" }).expect(200);
  assert.equal(taken.inUse, true);
  await staffAgent.get(route).expect(403);
});

test("el SKU por categoría se confirma al guardar y evita duplicados y reutilizaciones", async () => {
  const categories = "/api/admin/categories";
  const products = "/api/admin/products";
  const { body: owner } = await ownerAgent.post(categories).send({ name: "Carteras", slug: "carteras" }).expect(201);
  const { body: similar } = await ownerAgent.post(categories).send({ name: "Carritos", slug: "carritos" }).expect(201);
  const { body: other } = await otherAgent.post(categories).send({ name: "Carteras", slug: "carteras" }).expect(201);
  const { body: child } = await ownerAgent.post(categories).send({ name: "Áros finos", slug: "aros-finos", parentId: owner.category.id }).expect(201);
  const item = { name: "Producto para serie", priceInCents: 1000, stock: 1 };
  const sku = async (categoryId: string) => (await ownerAgent.get(`${products}/sku-suggestions`).query({ categoryId }).expect(200)).body.automaticSku;

  await otherAgent.post(products).send({ ...item, categoryId: other.category.id, slug: "cartera-remota", sku: "CAR-80" }).expect(201);
  await ownerAgent.get(`${products}/sku-suggestions`).query({ categoryId: other.category.id }).expect(400);
  await ownerAgent.post(products).send({ ...item, categoryId: other.category.id, slug: "cartera-remota" }).expect(400);
  await ownerAgent.post(products).send({ ...item, slug: "sin-sku-ni-categoria" }).expect(400);
  assert.equal(await sku(owner.category.id), "CAR-1");
  assert.equal(await sku(child.category.id), "ARO-1");

  const created = await Promise.all(["cartera-uno", "cartera-dos"].map((slug) =>
    ownerAgent.post(products).send({ ...item, categoryId: owner.category.id, slug }).expect(201)));
  assert.deepEqual(created.map(({ body }) => body.product.sku).sort(), ["CAR-1", "CAR-2"]);
  const removed = created.find(({ body }) => body.product.sku === "CAR-2")!;
  await ownerAgent.delete(`${products}/${removed.body.product.id}`).expect(204);
  assert.equal(await sku(owner.category.id), "CAR-3");
  assert.equal(await sku(similar.category.id), "CAR-3");

  const manual = await ownerAgent.post(products).send({ ...item, categoryId: owner.category.id, slug: "cartera-manual", sku: "PERSONAL-7" }).expect(201);
  assert.equal(manual.body.product.sku, "PERSONAL-7");
  await ownerAgent.post(products).send({ ...item, categoryId: similar.category.id, slug: "carrito-existente", sku: "CAR-9" }).expect(201);
  assert.equal(await sku(owner.category.id), "CAR-10");

  const renamed = await ownerAgent.patch(`${categories}/${owner.category.id}`).send({ name: "Remeras" }).expect(200);
  assert.equal(renamed.body.category.slug, "carteras");
  assert.equal(await sku(owner.category.id), "REM-3");
  const ownerProducts = await ownerAgent.get(products).query({ category: owner.category.id }).expect(200);
  assert.deepEqual(ownerProducts.body.products.map(({ sku }: { sku: string }) => sku).sort(), ["CAR-1", "PERSONAL-7"]);
});

test("las subcategorías se aíslan por tienda y sus productos aparecen en la categoría principal", async () => {
  const categories = "/api/admin/categories";
  const { body: root } = await ownerAgent.post(categories).send({ name: "Aros", slug: "aros" }).expect(201);
  const { body: gold } = await ownerAgent.post(categories).send({
    name: "Acero dorado", slug: "aros-acero-dorado", parentId: root.category.id,
  }).expect(201);
  const { body: silver } = await ownerAgent.post(categories).send({
    name: "Acero blanco", slug: "aros-acero-blanco", parentId: root.category.id,
  }).expect(201);
  await ownerAgent.post(categories).send({ name: "Otro nivel", slug: "otro-nivel", parentId: gold.category.id }).expect(400);
  await ownerAgent.post(categories).send({ name: "Otra tienda", slug: "otra-tienda", parentId: otherCategoryId }).expect(400);
  await ownerAgent.patch(`${categories}/${root.category.id}`).send({ parentId: root.category.id }).expect(400);
  await ownerAgent.delete(`${categories}/${root.category.id}`).expect(409);

  const item = { priceInCents: 1000, stock: 1 };
  await ownerAgent.post("/api/admin/products").send({
    ...item, name: "Aro dorado", sku: "AR-DOR-001", slug: "aro-dorado", categoryId: gold.category.id,
  }).expect(201);
  await ownerAgent.post("/api/admin/products").send({
    ...item, name: "Aro blanco", sku: "AR-BLA-001", slug: "aro-blanco", categoryId: silver.category.id, active: false,
  }).expect(201);
  const { body: managed } = await ownerAgent.get("/api/admin/products").query({ category: root.category.id }).expect(200);
  assert.equal(managed.pagination.total, 2);
  const { body: inStore } = await ownerAgent.get("/api/admin/management/catalog").query({ categoryId: root.category.id }).expect(200);
  assert.deepEqual(inStore.products.map(({ sku }: { sku: string }) => sku), ["AR-DOR-001"]);
  const publicCatalog = `/api/storefront/${ownerSlug}`;
  const { body: { store } } = await request(app).get(publicCatalog).expect(200);
  assert.equal(store.categories.find(({ id }: { id: string }) => id === root.category.id)._count.products, 1);
  assert.equal(store.categories.find(({ id }: { id: string }) => id === gold.category.id).parentId, root.category.id);
  assert.equal(store.categories.some(({ id }: { id: string }) => id === silver.category.id), false);
  for (const slug of ["aros", "aros-acero-dorado"]) {
    const { body } = await request(app).get(publicCatalog + "/products").query({ category: slug }).expect(200);
    assert.deepEqual(body.products.map(({ sku }: { sku: string }) => sku), ["AR-DOR-001"]);
  }
  await ownerAgent.delete(`${categories}/${gold.category.id}`).expect(409);
});
