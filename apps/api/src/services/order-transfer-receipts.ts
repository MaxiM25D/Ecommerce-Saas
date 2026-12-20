import type { OrderModel, PaymentReceiptModel } from "@infinityshop/database";
import multer from "multer";

import { database } from "../database.js";
import { HttpError } from "../errors.js";
import { assertReceiptFileSignature, deleteStoredReceipt, uploadReceiptFile } from "./storage.js";

export const orderReceiptUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => {
    const allowed = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.mimetype)) {
      callback(new HttpError(400, "El comprobante debe ser PDF, JPG, PNG o WEBP"));
      return;
    }
    callback(null, true);
  },
});

type TransferOrder = Pick<OrderModel, "id" | "tenantId" | "paymentMethod" | "paymentStatus" | "status" | "stockStatus" | "stockExpiresAt"> & {
  paymentReceipt: PaymentReceiptModel | null;
};

function assertReceiptUploadAllowed(order: TransferOrder, merchant: boolean) {
  if (order.paymentMethod !== "BANK_TRANSFER") throw new HttpError(400, "El pedido usa otro medio de pago");
  if (merchant && order.paymentStatus === "APPROVED" && order.stockStatus === "COMMITTED" && order.status !== "CANCELLED" && !order.paymentReceipt) return;

  const acceptsPendingProof = merchant
    ? order.paymentStatus === "PENDING" && ["PENDING", "CONFIRMED", "PREPARING"].includes(order.status)
    : order.status === "PENDING";
  if (order.stockStatus !== "RESERVED" || !acceptsPendingProof) throw new HttpError(409, "El pedido ya no acepta comprobantes");
  if (order.stockExpiresAt && order.stockExpiresAt <= new Date()) throw new HttpError(409, "La reserva del pedido ya venció");
}

export async function saveOrderTransferReceipt(order: TransferOrder, file: Express.Multer.File, merchantId?: string) {
  assertReceiptUploadAllowed(order, Boolean(merchantId));
  assertReceiptFileSignature(file);
  const stored = await uploadReceiptFile(file, order.tenantId, order.id);

  const saved = await database.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} AND "tenantId" = ${order.tenantId} FOR UPDATE`;
    const current = await transaction.order.findUnique({
      where: { tenantId_id: { id: order.id, tenantId: order.tenantId } },
      include: { paymentReceipt: true },
    });
    if (!current) throw new HttpError(404, "Pedido no encontrado");
    assertReceiptUploadAllowed(current, Boolean(merchantId));

    const receipt = await transaction.paymentReceipt.upsert({
      where: { orderId: order.id },
      update: stored,
      create: { ...stored, tenantId: order.tenantId, orderId: order.id },
      select: { originalName: true, updatedAt: true },
    });
    const history = merchantId ? await transaction.orderStatusHistory.create({
      data: {
        tenantId: order.tenantId, orderId: order.id, changedByUserId: merchantId, status: current.status,
        note: current.paymentReceipt ? "Comprobante de transferencia reemplazado por la tienda" : "Comprobante de transferencia adjuntado por la tienda",
      },
      select: { id: true, status: true, note: true, createdAt: true },
    }) : null;
    return { receipt, history, replaced: current.paymentReceipt };
  }).catch(async (error) => {
    await deleteStoredReceipt(stored).catch(() => undefined);
    throw error;
  });

  if (saved.replaced) await deleteStoredReceipt(saved.replaced).catch(() => undefined);
  return { receipt: saved.receipt, history: saved.history };
}
