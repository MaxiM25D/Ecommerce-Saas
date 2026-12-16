ALTER TYPE "NotificationEvent" ADD VALUE 'PRODUCT_BACK_IN_STOCK' AFTER 'ORDER_READY_FOR_PICKUP';

ALTER TABLE "OrderItem" ADD COLUMN "productImageUrl" TEXT;

CREATE TABLE "ProductStockAlert" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProductStockAlert_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProductStockAlert_tenantId_productId_fkey" FOREIGN KEY ("tenantId", "productId")
        REFERENCES "Product"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ProductStockAlert_tenantId_productId_email_key" ON "ProductStockAlert"("tenantId", "productId", "email");
CREATE INDEX "ProductStockAlert_createdAt_idx" ON "ProductStockAlert"("createdAt");
