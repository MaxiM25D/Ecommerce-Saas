ALTER TYPE "BillingProvider" ADD VALUE 'BANK_TRANSFER';
CREATE TYPE "SaasTransferStatus" AS ENUM ('AWAITING_PROOF', 'IN_REVIEW', 'REJECTED', 'PAID', 'CANCELED');

ALTER TABLE "Subscription" ADD COLUMN "transferReviewUntil" TIMESTAMP(3);

CREATE TABLE "SaasTransferAccount" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "holder" TEXT NOT NULL,
    "bank" TEXT NOT NULL,
    "taxId" TEXT NOT NULL,
    "accountCode" TEXT NOT NULL,
    "alias" TEXT,
    "instructions" TEXT,
    "updatedById" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SaasTransferAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SaasTransferPayment" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tenantName" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "planCode" "PlanCode" NOT NULL,
    "planName" TEXT NOT NULL,
    "amountInCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "SaasTransferStatus" NOT NULL DEFAULT 'AWAITING_PROOF',
    "bankAccount" JSONB NOT NULL,
    "originalPeriodTo" TIMESTAMP(3),
    "periodFrom" TIMESTAMP(3),
    "periodTo" TIMESTAMP(3),
    "reportedOperation" TEXT,
    "bankOperation" TEXT,
    "operationKey" TEXT,
    "rejectionReason" TEXT,
    "storageProvider" "StorageProvider",
    "storageKey" TEXT,
    "originalName" TEXT,
    "mimeType" TEXT,
    "sizeInBytes" INTEGER,
    "requestedById" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SaasTransferPayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SaasTransferPayment_tenantId_fkey" FOREIGN KEY ("tenantId")
        REFERENCES "Subscription"("tenantId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "SaasTransferPayment_reference_key" ON "SaasTransferPayment"("reference");
CREATE UNIQUE INDEX "SaasTransferPayment_operationKey_key" ON "SaasTransferPayment"("operationKey");
CREATE INDEX "SaasTransferPayment_tenantId_createdAt_idx" ON "SaasTransferPayment"("tenantId", "createdAt");
CREATE INDEX "SaasTransferPayment_status_submittedAt_idx" ON "SaasTransferPayment"("status", "submittedAt");
CREATE UNIQUE INDEX "SaasTransferPayment_one_open_per_tenant" ON "SaasTransferPayment"("tenantId")
    WHERE "status" IN ('AWAITING_PROOF', 'IN_REVIEW');

UPDATE "Plan" SET "maxProducts" = 1500, "updatedAt" = CURRENT_TIMESTAMP WHERE "code" = 'PRO';
