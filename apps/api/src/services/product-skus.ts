import { database } from "../database.js";
import { HttpError } from "../errors.js";

type SkuDatabase = Pick<typeof database, "product" | "productSkuSequence">;

export async function nextCategorySku(client: SkuDatabase, tenantId: string, category: { id: string; name: string }) {
  const prefix = category.name.normalize("NFKD").replace(/[^a-z]/gi, "").slice(0, 3).toUpperCase() || "PRO";
  const start = `${prefix}-`;
  const [categorySize, sequence, products] = await Promise.all([
    client.product.count({ where: { tenantId, categoryId: category.id } }),
    client.productSkuSequence.findUnique({ where: { tenantId_prefix: { tenantId, prefix } }, select: { lastNumber: true } }),
    client.product.findMany({ where: { tenantId, sku: { startsWith: start, mode: "insensitive" } }, select: { sku: true } }),
  ]);

  let highest = BigInt(categorySize);
  const last = BigInt(sequence?.lastNumber ?? "0");
  if (last > highest) highest = last;
  for (const { sku } of products) {
    const suffix = sku.slice(start.length);
    if (!/^\d+$/.test(suffix)) continue;
    const number = BigInt(suffix);
    if (number > highest) highest = number;
  }

  const lastNumber = (highest + 1n).toString();
  const sku = start + lastNumber;
  if (sku.length > 64) throw new HttpError(409, "La serie alcanzó el largo máximo. Ingresá un SKU personalizado.");
  return { sku, prefix, lastNumber };
}
