"use client";

import { useEffect, useState } from "react";

import { apiRequest } from "@/lib/api";
import { Field } from "./guided-panel";

type Suggestions = {
  recent: Array<{ sku: string; name: string }>;
  nextSku: string | null;
  inUse: boolean;
};

export function ProductSkuField({ defaultValue, categoryId, productId }: {
  defaultValue?: string;
  categoryId: string;
  productId?: string;
}) {
  const [input, setInput] = useState(defaultValue ?? "");
  const [response, setResponse] = useState<{ query: string; data: Suggestions } | null>(null);
  const params = new URLSearchParams({ sku: input.trim() });
  if (categoryId) params.set("categoryId", categoryId);
  if (productId) params.set("productId", productId);
  const query = params.toString();
  const suggestions = response?.query === query ? response.data : null;

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void apiRequest<Suggestions>(`/admin/products/sku-suggestions?${query}`, { signal: controller.signal })
        .then((data) => { if (!controller.signal.aborted) setResponse({ query, data }); })
        .catch(() => undefined);
    }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [query]);

  return (
    <div>
      <Field label="Código interno (SKU)" help="Debe ser único en tu tienda." example="Ejemplo: CIN-TOR-001">
        <input autoComplete="off" maxLength={64} minLength={2} name="sku" onChange={(event) => setInput(event.target.value)} placeholder="CIN-TOR-001" required value={input} />
      </Field>
      {suggestions?.inUse && <p className="mt-2 text-xs font-semibold text-amber-800" role="status">Este SKU ya está en uso.</p>}
      {suggestions && suggestions.recent.length > 0 && (
        <div className="mt-2 rounded-xl border border-[#e6dfe8] bg-[#fbf8fc] px-3 py-2.5 text-xs">
          <p className="font-semibold text-[#4b3a50]">SKU recientes</p>
          <ul className="mt-1.5 space-y-1 text-stone-600">
            {suggestions.recent.map(({ sku, name }) => (
              <li className="flex items-baseline gap-2" key={sku}>
                <span className="break-all font-mono font-semibold text-[#4b3a50]">{sku}</span>
                <span className="min-w-0 truncate" title={name}>{name}</span>
              </li>
            ))}
          </ul>
          {suggestions.nextSku && <p className="mt-2 border-t border-[#e6dfe8] pt-2 text-[#4b3a50]">Siguiente sugerido <strong className="break-all font-mono">{suggestions.nextSku}</strong></p>}
        </div>
      )}
    </div>
  );
}
