CREATE TABLE "ProductSkuSequence" (
    "tenantId" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "lastNumber" TEXT NOT NULL,
    CONSTRAINT "ProductSkuSequence_pkey" PRIMARY KEY ("tenantId", "prefix"),
    CONSTRAINT "ProductSkuSequence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
