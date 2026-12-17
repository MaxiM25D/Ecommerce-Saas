ALTER TABLE "Order" ADD COLUMN "paidAt" TIMESTAMP(3);

WITH confirmations AS (
    SELECT "orderId", MIN("createdAt") AS "paidAt"
    FROM "NotificationLog"
    WHERE "event" = 'ORDER_PAID' AND "orderId" IS NOT NULL
    GROUP BY "orderId"
)
UPDATE "Order" AS orders SET "paidAt" = confirmations."paidAt"
FROM confirmations WHERE orders.id = confirmations."orderId" AND orders.channel = 'ONLINE';

UPDATE "Order"
SET "paidAt" = COALESCE("pickupCompletedAt", "createdAt")
WHERE "paidAt" IS NULL AND (
    channel = 'LOCAL' OR "pickupCompletedAt" IS NOT NULL OR
    ("paymentStatus" = 'APPROVED' AND status <> 'CANCELLED' AND "stockStatus" <> 'RELEASED')
);

CREATE INDEX "Order_tenantId_paidAt_idx" ON "Order"("tenantId", "paidAt");

CREATE TABLE "PurchaseReceiptShare" (
    "tokenHash" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PurchaseReceiptShare_pkey" PRIMARY KEY ("tokenHash"),
    CONSTRAINT "PurchaseReceiptShare_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PurchaseReceiptShare_orderId_expiresAt_idx" ON "PurchaseReceiptShare"("orderId", "expiresAt");
