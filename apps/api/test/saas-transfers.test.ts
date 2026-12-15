import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { PDFDocument } from "pdf-lib";
import request from "supertest";

import { app } from "../src/app.js";
import { database } from "../src/database.js";
import { addBillingMonth, daysUntilBillingDate, transferReviewDeadline } from "../src/services/billing-dates.js";
import { deleteStoredReceipt } from "../src/services/storage.js";

const [owner, otherOwner, superadmin] = [request.agent(app), request.agent(app), request.agent(app)];
const slugs = ["transfer-alpha", "transfer-beta", "transfer-platform"];
const emails = slugs.map((slug) => `owner@${slug}.test`);
const expiry = new Date(Date.now() + 2 * 86_400_000);
const bank = {
  enabled: true,
  holder: "InfinityShop Pruebas",
  bank: "Banco de prueba",
  taxId: "20123456789",
  accountCode: "0000000000000000000001",
  alias: "infinity.pruebas",
  instructions: null,
};
const merchantRoute = "/api/billing/bank-transfers";
const platformRoute = "/api/platform/billing";
let tenantId: string;
let proof: Buffer;

async function cleanFixtures() {
  const tenantFilter = { slug: { in: slugs } };
  const userFilter = { email: { in: emails } };
  const proofs = await database.saasTransferPayment.findMany({
    where: { subscription: { tenant: tenantFilter } },
    select: { storageKey: true, storageProvider: true },
  });
  for (const { storageKey, storageProvider } of proofs) {
    if (storageKey && storageProvider) await deleteStoredReceipt({ storageKey, storageProvider });
  }
  const users = await database.user.findMany({ where: userFilter, select: { id: true } });
  await database.saasTransferAccount.deleteMany({ where: { updatedById: { in: users.map(({ id }) => id) } } });
  await database.tenant.deleteMany({ where: tenantFilter });
  await database.user.deleteMany({ where: userFilter });
}

before(async () => {
  await cleanFixtures();
  assert.equal(await database.saasTransferAccount.count(), 0, "Las pruebas requieren una base sin cuenta bancaria configurada");
  for (const [index, agent] of [owner, otherOwner, superadmin].entries()) {
    await agent.post("/api/auth/register").send({
      email: emails[index], password: "StrongPass123!", firstName: "Billing", lastName: "Owner",
      storeName: `Comercio de prueba ${index}`, storeSlug: slugs[index],
    }).expect(201);
  }
  await database.user.update({ where: { email: emails[2] }, data: { platformRole: "SUPERADMIN" } });
  tenantId = (await database.tenant.findUniqueOrThrow({ where: { slug: slugs[0] } })).id;
  const document = await PDFDocument.create();
  document.addPage();
  proof = Buffer.from(await document.save());
});

after(async () => {
  await cleanFixtures();
  await database.$disconnect();
});

test("los avisos siguen el calendario de Buenos Aires y las renovaciones ajustan los finales de mes", () => {
  const dec11InBuenosAires = new Date("2026-12-12T02:59:00.000Z");
  const dec14InBuenosAires = new Date("2026-12-15T02:59:00.000Z");
  assert.equal(daysUntilBillingDate(dec14InBuenosAires, dec11InBuenosAires), 3);
  assert.equal(daysUntilBillingDate(new Date("2026-12-15T03:00:00.000Z"), dec11InBuenosAires), 4);
  assert.equal(addBillingMonth(new Date("2027-01-31T12:00:00.000Z")).toISOString(), "2027-02-28T12:00:00.000Z");
  assert.equal(transferReviewDeadline(expiry, expiry), null);
});

test("una transferencia verificada renueva una sola vez y entrega su constancia privada", async () => {
  await owner.put(platformRoute + "/transfer-account").send(bank).expect(403);
  await owner.post(merchantRoute).expect(403);
  await database.user.updateMany({ where: { email: { in: emails } }, data: { emailVerifiedAt: new Date() } });
  await database.subscription.update({ where: { tenantId }, data: {
    trialEndsAt: new Date(Date.now() + 5 * 86_400_000), currentPeriodTo: new Date(Date.now() + 5 * 86_400_000),
  } });
  const { body: early } = await owner.get("/api/billing/alert").expect(200);
  assert.equal(early.alert, null);
  await database.subscription.updateMany({ where: { tenant: { slug: { in: slugs } } }, data: {
    trialEndsAt: expiry, currentPeriodTo: expiry,
  } });
  const { body: upcoming } = await owner.get("/api/billing/alert").expect(200);
  assert.equal(upcoming.alert.state, "trial");
  assert.ok(upcoming.alert.days <= 3);
  await owner.post(merchantRoute).expect(409);
  await superadmin.put(platformRoute + "/transfer-account").send(bank).expect(200);

  const [initial, retry] = await Promise.all([owner.post(merchantRoute).expect(200), owner.post(merchantRoute).expect(200)]);
  const { id, reference, amountInCents } = initial.body.payment;
  assert.equal(id, retry.body.payment.id);
  await superadmin.put(platformRoute + "/transfer-account").send({ ...bank, alias: "nuevo.alias" }).expect(200);
  const { body: current } = await owner.get(merchantRoute).expect(200);
  assert.equal(current.open.bankAccount.alias, bank.alias);
  await owner.get(merchantRoute + `/${id}/receipt`).expect(404);
  await owner.post(merchantRoute + `/${id}/proof`).field("operation", "TEST-001")
    .attach("receipt", Buffer.from("un PDF falso"), { filename: "proof.pdf", contentType: "application/pdf" }).expect(400);
  await otherOwner.post(merchantRoute + `/${id}/proof`).field("operation", "TEST-001")
    .attach("receipt", proof, "proof.pdf").expect(404);
  await owner.post(merchantRoute + `/${id}/proof`).field("operation", "TEST-001")
    .attach("receipt", proof, "proof.pdf").expect(200);
  const { body: reviewing } = await owner.get("/api/billing/alert").expect(200);
  assert.equal(reviewing.alert.state, "review");
  assert.equal(reviewing.alert.reference, reference);
  const inReview = await database.subscription.findUniqueOrThrow({ where: { tenantId } });
  assert.equal(inReview.transferReviewUntil?.toISOString(), transferReviewDeadline(expiry, new Date())?.toISOString());
  await owner.get(platformRoute + `/transfers/${id}/proof`).expect(403);
  const { body: uploaded } = await superadmin.get(platformRoute + `/transfers/${id}/proof`)
    .expect("Content-Disposition", /attachment/).expect(200);
  assert.deepEqual(uploaded, proof);

  const approve = { action: "approve", operation: "TEST-001", amountInCents };
  await superadmin.post(platformRoute + `/transfers/${id}/review`).send({ ...approve, amountInCents: amountInCents - 1 }).expect(400);
  const [confirmed, duplicate] = await Promise.all([
    superadmin.post(platformRoute + `/transfers/${id}/review`).send(approve).expect(200),
    superadmin.post(platformRoute + `/transfers/${id}/review`).send(approve).expect(200),
  ]);
  assert.equal(confirmed.body.payment.status, "PAID");
  assert.equal(duplicate.body.payment.paidAt, confirmed.body.payment.paidAt);
  const renewed = await database.subscription.findUniqueOrThrow({ where: { tenantId } });
  assert.equal(renewed.status, "ACTIVE");
  assert.equal(renewed.billingProvider, "BANK_TRANSFER");
  assert.equal(renewed.currentPeriodFrom?.toISOString(), expiry.toISOString());
  assert.equal(renewed.currentPeriodTo?.toISOString(), addBillingMonth(expiry).toISOString());
  assert.equal(renewed.transferReviewUntil, null);
  assert.equal(await database.billingInvoice.count({ where: { tenantId, provider: "BANK_TRANSFER" } }), 1);
  await otherOwner.get(merchantRoute + `/${id}/receipt`).expect(404);
  const { body: receipt } = await owner.get(merchantRoute + `/${id}/receipt`).expect("Content-Type", /pdf/).expect(200);
  const document = await PDFDocument.load(receipt);
  assert.equal(document.getPageCount(), 1);
  assert.equal(document.getTitle(), "Constancia de pago " + reference);

  const { body: second } = await otherOwner.post(merchantRoute).expect(200);
  const secondId = second.payment.id;
  await otherOwner.post(merchantRoute + `/${secondId}/proof`).field("operation", "TEST001")
    .attach("receipt", proof, "proof.pdf").expect(200);
  await superadmin.post(platformRoute + `/transfers/${secondId}/review`)
    .send({ ...approve, operation: "test 001", amountInCents: second.payment.amountInCents }).expect(409);
  const reason = "La operación ya acredita otro pago";
  await superadmin.post(platformRoute + `/transfers/${secondId}/review`).send({ action: "reject", reason }).expect(200);
  const { body: rejected } = await otherOwner.get(merchantRoute).expect(200);
  assert.equal(rejected.history[0].rejectionReason, reason);
  assert.equal(rejected.open, null);
  const { body: newRequest } = await otherOwner.post(merchantRoute).expect(200);
  assert.notEqual(newRequest.payment.id, secondId);
  await otherOwner.post(merchantRoute + `/${newRequest.payment.id}/cancel`).expect(204);
});
