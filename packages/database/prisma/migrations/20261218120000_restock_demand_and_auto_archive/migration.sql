BEGIN;

ALTER TABLE "Product"
    ADD COLUMN "outOfStockSince" TIMESTAMP(3),
    ADD COLUMN "stockArchivedAt" TIMESTAMP(3);

-- Active variants determine availability when present. Otherwise use the base stock.
CREATE FUNCTION "product_has_stock"(product_id TEXT, tenant_id TEXT, base_stock INTEGER)
RETURNS BOOLEAN LANGUAGE SQL AS $$
    SELECT COALESCE(BOOL_OR(variant.stock > 0), base_stock > 0)
    FROM "ProductVariant" AS variant
    WHERE variant."productId" = product_id AND variant."tenantId" = tenant_id AND variant.active;
$$;

UPDATE "Product" AS product SET "outOfStockSince" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
WHERE NOT "product_has_stock"(product.id, product."tenantId", product.stock);

CREATE INDEX "Product_active_outOfStockSince_idx" ON "Product"("active", "outOfStockSince");

CREATE FUNCTION "track_product_stockout"() RETURNS TRIGGER LANGUAGE PLPGSQL AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.stock IS DISTINCT FROM OLD.stock THEN
        IF "product_has_stock"(NEW.id, NEW."tenantId", NEW.stock) THEN
            NEW."outOfStockSince" := NULL;
        ELSE
            NEW."outOfStockSince" := COALESCE(NEW."outOfStockSince", clock_timestamp() AT TIME ZONE 'UTC');
        END IF;
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.active AND NOT OLD.active THEN
        NEW."stockArchivedAt" := NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Product_track_stockout" BEFORE INSERT OR UPDATE OF stock, active ON "Product"
    FOR EACH ROW EXECUTE FUNCTION "track_product_stockout"();

CREATE FUNCTION "refresh_product_stockout"(product_id TEXT, tenant_id TEXT)
RETURNS VOID LANGUAGE PLPGSQL AS $$
DECLARE
    current_stock INTEGER;
    current_since TIMESTAMP(3);
    next_since TIMESTAMP(3);
BEGIN
    -- Serialize changes to availability across variants of the same product.
    SELECT stock, "outOfStockSince" INTO current_stock, current_since
    FROM "Product" WHERE id = product_id AND "tenantId" = tenant_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN; END IF;

    IF NOT "product_has_stock"(product_id, tenant_id, current_stock) THEN
        next_since := COALESCE(current_since, clock_timestamp() AT TIME ZONE 'UTC');
    END IF;
    IF current_since IS DISTINCT FROM next_since THEN
        UPDATE "Product" SET "outOfStockSince" = next_since WHERE id = product_id AND "tenantId" = tenant_id;
    END IF;
END;
$$;

CREATE FUNCTION "track_variant_stockout"() RETURNS TRIGGER LANGUAGE PLPGSQL AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM "refresh_product_stockout"(OLD."productId", OLD."tenantId");
    ELSE
        PERFORM "refresh_product_stockout"(NEW."productId", NEW."tenantId");
        IF TG_OP = 'UPDATE' AND (OLD."productId", OLD."tenantId") IS DISTINCT FROM (NEW."productId", NEW."tenantId") THEN
            PERFORM "refresh_product_stockout"(OLD."productId", OLD."tenantId");
        END IF;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER "ProductVariant_track_stockout" AFTER INSERT OR DELETE OR UPDATE OF stock, active, "productId", "tenantId" ON "ProductVariant"
    FOR EACH ROW EXECUTE FUNCTION "track_variant_stockout"();

ALTER TABLE "ProductStockAlert"
    ALTER COLUMN email DROP NOT NULL,
    ADD COLUMN "customerName" TEXT,
    ADD COLUMN "visitorKey" TEXT,
    ADD COLUMN "stockoutStartedAt" TIMESTAMP(3),
    ADD COLUMN "notificationProcessedAt" TIMESTAMP(3);

UPDATE "ProductStockAlert" AS alert
SET "stockoutStartedAt" = COALESCE(product."outOfStockSince", alert."createdAt")
FROM "Product" AS product WHERE product.id = alert."productId" AND product."tenantId" = alert."tenantId";

ALTER TABLE "ProductStockAlert" ALTER COLUMN "stockoutStartedAt" SET NOT NULL;
DROP INDEX "ProductStockAlert_tenantId_productId_email_key";
DROP INDEX "ProductStockAlert_createdAt_idx";
CREATE UNIQUE INDEX "ProductStockAlert_episode_email_key" ON "ProductStockAlert"("tenantId", "productId", "stockoutStartedAt", email);
CREATE UNIQUE INDEX "ProductStockAlert_episode_visitor_key" ON "ProductStockAlert"("tenantId", "productId", "stockoutStartedAt", "visitorKey");
CREATE INDEX "ProductStockAlert_notificationProcessedAt_createdAt_idx" ON "ProductStockAlert"("notificationProcessedAt", "createdAt");

COMMIT;
