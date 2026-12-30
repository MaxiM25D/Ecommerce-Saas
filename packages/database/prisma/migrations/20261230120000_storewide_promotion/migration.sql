ALTER TABLE "StoreSettings"
  ADD COLUMN "storewideDiscountEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "storewideDiscountPercentage" INTEGER NOT NULL DEFAULT 20,
  ADD CONSTRAINT "StoreSettings_storewideDiscountPercentage_check"
    CHECK ("storewideDiscountPercentage" BETWEEN 1 AND 99);
