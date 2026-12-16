ALTER TABLE "Category" ADD COLUMN "parentId" TEXT;

CREATE INDEX "Category_tenantId_parentId_idx" ON "Category"("tenantId", "parentId");

ALTER TABLE "Category" ADD CONSTRAINT "Category_tenantId_parentId_fkey"
    FOREIGN KEY ("tenantId", "parentId") REFERENCES "Category"("tenantId", "id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;
