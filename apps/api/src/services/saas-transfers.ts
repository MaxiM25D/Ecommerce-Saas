import { randomBytes } from "node:crypto";
import type { SaasTransferPaymentModel } from "@infinityshop/database";
import type { z } from "zod";

import { database } from "../database.js";
import { HttpError } from "../errors.js";
import {
  transferAccountSnapshotSchema,
  type transferAccountSchema,
  type transferReviewSchema,
} from "../modules/billing/transfer-schemas.js";
import { addBillingMonth, daysUntilBillingDate, subscriptionExpiry, transferReviewDeadline } from "./billing-dates.js";
import { openTransferStatuses, withBillingLock } from "./billing-lock.js";
import { deleteStoredReceipt, uploadReceiptFile } from "./storage.js";

const accountId = "platform";
const openWhere = { in: [...openTransferStatuses] };

export function getTransferAccount() {
  return database.saasTransferAccount.findUnique({ where: { id: accountId } });
}

export function saveTransferAccount(input: z.infer<typeof transferAccountSchema>, userId: string) {
  const data = { ...input, updatedById: userId };
  return database.saasTransferAccount.upsert({ where: { id: accountId }, create: { id: accountId, ...data }, update: data });
}

export function hasAutomaticBilling(subscription: {
  billingProvider: string | null;
  providerSubscriptionId: string | null;
  providerStatus: string | null;
}) {
  return subscription.billingProvider !== "BANK_TRANSFER" &&
    Boolean(subscription.providerSubscriptionId && subscription.providerStatus !== "canceled");
}

export function transferSummary(payment: SaasTransferPaymentModel) {
  const { id, reference, tenantName, status, planName, amountInCents, currency, rejectionReason,
    reportedOperation, bankOperation, createdAt, submittedAt, reviewedAt, paidAt, periodFrom, periodTo } = payment;
  return { id, reference, tenantName, status, planName, amountInCents, currency, rejectionReason,
    reportedOperation, bankOperation, createdAt, submittedAt, reviewedAt, paidAt, periodFrom, periodTo,
    hasProof: Boolean(payment.storageKey),
    bankAccount: transferAccountSnapshotSchema.parse(payment.bankAccount),
  };
}

export async function getTenantTransfers(tenantId: string) {
  const [account, subscription, history, open] = await Promise.all([
    getTransferAccount(),
    database.subscription.findUnique({ where: { tenantId } }),
    database.saasTransferPayment.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 24 }),
    database.saasTransferPayment.findFirst({ where: { tenantId, status: openWhere } }),
  ]);
  const expiry = subscription && subscriptionExpiry(subscription);
  const blockedReason = subscription && hasAutomaticBilling(subscription)
    ? "La tienda tiene un cobro automático vinculado. Finalizá ese cobro antes de pagar por transferencia."
    : expiry && daysUntilBillingDate(expiry) > 3
      ? "La renovación por transferencia se habilita tres días antes del vencimiento."
      : null;
  return { enabled: Boolean(account?.enabled), blockedReason, open: open ? transferSummary(open) : null, history: history.map(transferSummary) };
}

export async function getBillingAlert(tenantId: string) {
  const [subscription, review] = await Promise.all([
    database.subscription.findUnique({ where: { tenantId } }),
    database.saasTransferPayment.findFirst({ where: { tenantId, status: "IN_REVIEW" }, select: { reference: true } }),
  ]);
  if (!subscription) return null;
  const expiry = subscriptionExpiry(subscription);
  if (review) return { state: "review" as const, expiresAt: expiry, days: null, reference: review.reference };
  const now = new Date();
  const automatic = hasAutomaticBilling(subscription) && subscription.providerStatus === "authorized";
  if (subscription.status === "PAST_DUE" || subscription.status === "CANCELED" || (!automatic && expiry && expiry <= now)) {
    return { state: "expired" as const, expiresAt: expiry, days: null, reference: null };
  }
  if (!expiry) return null;
  const days = Math.max(0, daysUntilBillingDate(expiry, now));
  if (days > 3) return null;
  const state = subscription.cancelAtPeriodEnd ? "ending" : automatic
    ? "automatic" : subscription.status === "TRIALING" ? "trial" : "due";
  return { state, expiresAt: expiry, days, reference: null };
}

export function startSaasTransfer(input: { tenantId: string; tenantName: string; userId: string }) {
  return withBillingLock(input.tenantId, async (transaction) => {
    const open = await transaction.saasTransferPayment.findFirst({ where: { tenantId: input.tenantId, status: openWhere } });
    if (open) return transferSummary(open);
    const subscription = await transaction.subscription.findUnique({ where: { tenantId: input.tenantId }, include: { plan: true } });
    if (!subscription || !subscription.plan.active) throw new HttpError(409, "La tienda no tiene un plan disponible");
    if (hasAutomaticBilling(subscription)) throw new HttpError(409, "Finalizá el cobro automático antes de elegir transferencia");
    const expiry = subscriptionExpiry(subscription);
    if (expiry && daysUntilBillingDate(expiry) > 3) throw new HttpError(409, "La renovación se habilita tres días antes del vencimiento");
    const account = await transaction.saasTransferAccount.findUnique({ where: { id: accountId } });
    if (!account?.enabled) throw new HttpError(409, "InfinityShop todavía no habilitó las transferencias");
    const { plan } = subscription;
    if (plan.currency !== "ARS" || plan.priceInCents <= 0) throw new HttpError(409, "El plan no tiene un precio en pesos habilitado");
    return transferSummary(await transaction.saasTransferPayment.create({ data: {
      tenantId: input.tenantId, tenantName: input.tenantName, requestedById: input.userId,
      reference: "ISH-" + randomBytes(8).toString("hex").toUpperCase(),
      planId: plan.id, planCode: plan.code, planName: plan.name, amountInCents: plan.priceInCents, currency: plan.currency,
      bankAccount: transferAccountSnapshotSchema.parse(account), originalPeriodTo: expiry,
    } }));
  });
}

function assertAwaitingProof(status: string) {
  if (status !== "AWAITING_PROOF") throw new HttpError(409, "Esta solicitud ya no acepta comprobantes");
}

export function cancelSaasTransfer(tenantId: string, id: string) {
  return withBillingLock(tenantId, async (transaction) => {
    const result = await transaction.saasTransferPayment.updateMany({
      where: { id, tenantId, status: "AWAITING_PROOF" }, data: { status: "CANCELED" },
    });
    if (!result.count) throw new HttpError(409, "La solicitud ya no se puede cancelar");
  });
}

function checkFileSignature(file: Express.Multer.File) {
  const head = file.buffer;
  const matches = file.mimetype === "application/pdf" ? head.subarray(0, 5).equals(Buffer.from("%PDF-"))
    : file.mimetype === "image/png" ? head.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      : file.mimetype === "image/jpeg" ? head.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
        : file.mimetype === "image/webp" && head.subarray(0, 4).toString() === "RIFF" && head.subarray(8, 12).toString() === "WEBP";
  if (!matches) throw new HttpError(400, "El contenido del comprobante no coincide con su formato");
}

function assertSameRenewal(payment: SaasTransferPaymentModel, subscription: Parameters<typeof subscriptionExpiry>[0] & Parameters<typeof hasAutomaticBilling>[0]) {
  if (hasAutomaticBilling(subscription)) throw new HttpError(409, "La tienda tiene otro medio de renovación vinculado");
  if (subscriptionExpiry(subscription)?.getTime() !== payment.originalPeriodTo?.getTime()) {
    throw new HttpError(409, "El período de la suscripción cambió. Revisá la operación antes de continuar");
  }
}

export async function submitSaasTransferProof(tenantId: string, id: string, operation: string, file: Express.Multer.File) {
  checkFileSignature(file);
  const current = await database.saasTransferPayment.findFirst({ where: { id, tenantId } });
  if (!current) throw new HttpError(404, "Solicitud de transferencia no encontrada");
  assertAwaitingProof(current.status);
  const stored = await uploadReceiptFile(file, tenantId, id);
  try {
    return await withBillingLock(tenantId, async (transaction) => {
      const payment = await transaction.saasTransferPayment.findUniqueOrThrow({ where: { id } });
      assertAwaitingProof(payment.status);
      const subscription = await transaction.subscription.findUniqueOrThrow({ where: { tenantId } });
      assertSameRenewal(payment, subscription);
      const now = new Date();
      await transaction.subscription.update({ where: { tenantId }, data: {
        transferReviewUntil: subscription.cancelAtPeriodEnd ? null : transferReviewDeadline(payment.originalPeriodTo, now),
      } });
      return transferSummary(await transaction.saasTransferPayment.update({ where: { id }, data: {
        ...stored, reportedOperation: operation, status: "IN_REVIEW", submittedAt: now,
      } }));
    });
  } catch (error) {
    await deleteStoredReceipt(stored).catch(() => undefined);
    throw error;
  }
}

export async function reviewSaasTransfer(id: string, userId: string, input: z.infer<typeof transferReviewSchema>) {
  const current = await database.saasTransferPayment.findUnique({ where: { id }, select: { tenantId: true } });
  if (!current) throw new HttpError(404, "Transferencia no encontrada");
  try {
    return await withBillingLock(current.tenantId, async (transaction) => {
      const payment = await transaction.saasTransferPayment.findUniqueOrThrow({ where: { id } });
      const now = new Date();
      const reviewed = { reviewedById: userId, reviewedAt: now };
      if (input.action === "approve" && input.amountInCents !== payment.amountInCents)
        throw new HttpError(400, "El importe acreditado no coincide con el importe de la solicitud");
      if (input.action === "approve" && payment.status === "PAID" && payment.bankOperation === input.operation)
        return transferSummary(payment);
      if (payment.status !== "IN_REVIEW") throw new HttpError(409, "La transferencia ya fue revisada o no tiene comprobante");
      const tenantId = payment.tenantId;
      if (input.action === "reject") {
        await transaction.subscription.update({ where: { tenantId }, data: { transferReviewUntil: null } });
        return transferSummary(await transaction.saasTransferPayment.update({ where: { id }, data: {
          ...reviewed, status: "REJECTED", rejectionReason: input.reason,
        } }));
      }

      const subscription = await transaction.subscription.findUniqueOrThrow({ where: { tenantId } });
      assertSameRenewal(payment, subscription);
      if (payment.planId !== subscription.planId) throw new HttpError(409, "El plan cambió después de solicitar la transferencia");
      const bank = transferAccountSnapshotSchema.parse(payment.bankAccount);
      const operationKey = bank.accountCode + ":" + input.operation.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toUpperCase();
      const periodFrom = new Date(Math.max(now.getTime(), payment.originalPeriodTo?.getTime() ?? 0));
      const periodTo = addBillingMonth(periodFrom);
      await transaction.subscription.update({ where: { tenantId }, data: {
        status: "ACTIVE", billingProvider: "BANK_TRANSFER",
        providerStatus: null, providerCheckoutUrl: null, payerEmail: null, pendingPlanId: null,
        currentPeriodFrom: periodFrom, currentPeriodTo: periodTo, transferReviewUntil: null,
        cancelAtPeriodEnd: false, lastPaymentAt: now, lastPaymentFailedAt: null,
      } });
      await transaction.billingInvoice.create({ data: {
        tenantId, provider: "BANK_TRANSFER", providerInvoiceId: payment.reference,
        planCode: payment.planCode, planName: payment.planName, amountInCents: payment.amountInCents,
        currency: payment.currency, status: "PAID", paidAt: now, periodFrom, periodTo,
      } });
      return transferSummary(await transaction.saasTransferPayment.update({ where: { id }, data: {
        ...reviewed, status: "PAID", bankOperation: input.operation, operationKey, paidAt: now, periodFrom, periodTo,
      } }));
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      throw new HttpError(409, "La operación bancaria ya acreditó otro pago");
    }
    throw error;
  }
}

export async function expireManualSubscriptions(now = new Date()) {
  const result = await database.subscription.updateMany({
    where: {
      billingProvider: "BANK_TRANSFER", status: "ACTIVE", currentPeriodTo: { lte: now },
      OR: [{ transferReviewUntil: null }, { transferReviewUntil: { lte: now } }],
    },
    data: { status: "PAST_DUE" },
  });
  return result.count;
}
