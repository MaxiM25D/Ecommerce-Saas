import { Router } from "express";
import multer from "multer";
import { z } from "zod";

import { database } from "../../database.js";
import { HttpError } from "../../errors.js";
import { transferReceiptPdf } from "../../services/saas-transfer-pdf.js";
import {
  cancelSaasTransfer, getTransferAccount, getTenantTransfers, reviewSaasTransfer, saveTransferAccount,
  startSaasTransfer, submitSaasTransferProof, transferSummary,
} from "../../services/saas-transfers.js";
import { getStoredReceiptAccess } from "../../services/storage.js";
import { getAuthContext, requireRoles, requireVerifiedEmail } from "../auth/session.js";
import { transferAccountSchema, transferIdSchema, transferProofSchema, transferReviewSchema } from "./transfer-schemas.js";

export const merchantTransferRouter = Router();
export const platformBillingRouter = Router();

const uploadProof = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 1, fieldSize: 500 },
  fileFilter: (_request, file, callback) => {
    if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      callback(new HttpError(400, "Adjuntá un PDF, JPG, PNG o WEBP"));
      return;
    }
    callback(null, true);
  },
});

merchantTransferRouter.use(requireRoles("OWNER"));
merchantTransferRouter.get("/", async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json(await getTenantTransfers(getAuthContext(request).tenant.id));
});
merchantTransferRouter.post("/", requireVerifiedEmail, async (request, response) => {
  const { tenant, user } = getAuthContext(request);
  response.json({ payment: await startSaasTransfer({ tenantId: tenant.id, tenantName: tenant.name, userId: user.id }) });
});
merchantTransferRouter.post("/:id/cancel", async (request, response) => {
  await cancelSaasTransfer(getAuthContext(request).tenant.id, transferIdSchema.parse(request.params.id));
  response.sendStatus(204);
});
merchantTransferRouter.post("/:id/proof", requireVerifiedEmail, uploadProof.single("receipt"), async (request, response) => {
  if (!request.file) throw new HttpError(400, "Adjuntá el comprobante de transferencia");
  const { operation } = transferProofSchema.parse(request.body);
  const payment = await submitSaasTransferProof(getAuthContext(request).tenant.id, transferIdSchema.parse(request.params.id), operation, request.file);
  response.json({ payment });
});
merchantTransferRouter.get("/:id/receipt", async (request, response) => {
  const payment = await database.saasTransferPayment.findFirst({ where: {
    id: transferIdSchema.parse(request.params.id), tenantId: getAuthContext(request).tenant.id, status: "PAID",
  } });
  if (!payment) throw new HttpError(404, "Constancia de pago no disponible");
  response.set("Cache-Control", "private, no-store");
  response.type("pdf").attachment(payment.reference + ".pdf").send(await transferReceiptPdf(payment));
});

platformBillingRouter.get("/transfer-account", async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ account: await getTransferAccount() });
});
platformBillingRouter.put("/transfer-account", async (request, response) => {
  response.json({ account: await saveTransferAccount(transferAccountSchema.parse(request.body), getAuthContext(request).user.id) });
});

const listQuery = z.object({
  status: z.enum(["IN_REVIEW", "PAID", "REJECTED"]).default("IN_REVIEW"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
platformBillingRouter.get("/transfers", async (request, response) => {
  const { status, page } = listQuery.parse(request.query);
  const where = { status };
  const limit = 25;
  const [payments, total] = await Promise.all([
    database.saasTransferPayment.findMany({ where, orderBy: [{ submittedAt: "desc" }, { id: "desc" }], take: limit, skip: (page - 1) * limit }),
    database.saasTransferPayment.count({ where }),
  ]);
  response.set("Cache-Control", "private, no-store");
  response.json({ payments: payments.map(transferSummary), total, page, pageSize: limit });
});
platformBillingRouter.post("/transfers/:id/review", async (request, response) => {
  const payment = await reviewSaasTransfer(
    transferIdSchema.parse(request.params.id), getAuthContext(request).user.id, transferReviewSchema.parse(request.body),
  );
  response.json({ payment });
});
platformBillingRouter.get("/transfers/:id/proof", async (request, response) => {
  const proof = await database.saasTransferPayment.findUnique({ where: { id: transferIdSchema.parse(request.params.id) } });
  if (!proof?.storageKey || !proof.storageProvider || !proof.mimeType || !proof.originalName) {
    throw new HttpError(404, "Comprobante de transferencia no disponible");
  }
  const access = getStoredReceiptAccess({ storageKey: proof.storageKey, storageProvider: proof.storageProvider });
  response.set("Cache-Control", "private, no-store");
  if (access.kind === "redirect") {
    response.redirect(access.url);
    return;
  }
  response.type(proof.mimeType).set("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(proof.originalName));
  access.stream.on("error", () => response.destroy()).pipe(response);
});
