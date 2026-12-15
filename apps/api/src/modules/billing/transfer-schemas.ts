import { z } from "zod";

export const transferIdSchema = z.string().trim().min(1).max(64);

const accountFields = {
  holder: z.string().trim().min(2).max(120),
  bank: z.string().trim().min(2).max(100),
  taxId: z.string().trim().regex(/^\d{11}$/, "Ingresá el CUIT de 11 dígitos sin guiones"),
  accountCode: z.string().trim().regex(/^\d{22}$/, "Ingresá un CBU o CVU de 22 dígitos"),
  alias: z.string().trim().max(20).nullable(),
  instructions: z.string().trim().max(500).nullable(),
};

export const transferAccountSnapshotSchema = z.object(accountFields);
export const transferAccountSchema = z.object({ ...accountFields, enabled: z.boolean() }).strict();
export const transferProofSchema = z.object({
  operation: z.string().trim().min(3).max(100),
}).strict();
export const transferReviewSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"),
    operation: z.string().trim().regex(/^[\p{L}\p{N}][\p{L}\p{N} ./_-]{2,99}$/u, "Ingresá la referencia de la operación acreditada"),
    amountInCents: z.number().int().positive().max(2_000_000_000),
  }).strict(),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(5).max(500) }).strict(),
]);
