import { database } from "../database.js";
import { HttpError } from "../errors.js";

type BillingTransaction = Parameters<Parameters<typeof database.$transaction>[0]>[0];

export const openTransferStatuses = ["AWAITING_PROOF", "IN_REVIEW"] as const;

export function withBillingLock<T>(
  tenantId: string,
  operation: (transaction: BillingTransaction) => Promise<T>,
  timeout = 5_000,
) {
  return database.$transaction(async (transaction) => {
    const tenant = await transaction.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Tenant" WHERE id = ${tenantId} FOR UPDATE`;
    if (!tenant.length) throw new HttpError(404, "Tienda no encontrada");
    return operation(transaction);
  }, { timeout });
}
