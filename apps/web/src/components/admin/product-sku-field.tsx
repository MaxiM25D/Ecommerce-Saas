"use client";

import { useEffect, useState } from "react";

import { apiRequest } from "@/lib/api";
import { Field } from "./guided-panel";

type Suggestions = {
  recent: Array<{ sku: string; name: string }>;
  nextSku: string | null;
  automaticSku: string | null;
  inUse: boolean;
};

export type SkuDraft = { mode: "manual" | "automatic"; value: string };

export function ProductSkuField({ defaultValue, defaultMode, categoryId, productId, onDraftChange }: {
  defaultValue?: string;
  defaultMode?: string;
  categoryId: string;
  productId?: string;
  onDraftChange: (sku: SkuDraft) => void;
}) {
  const [mode, setMode] = useState<SkuDraft["mode"]>(() => productId || defaultMode === "manual" || (!defaultMode && defaultValue) ? "manual" : "automatic");
  const [input, setInput] = useState(defaultValue ?? "");
  const [response, setResponse] = useState<{ query: string; data: Suggestions } | null>(null);
  const automatic = !productId && mode === "automatic" && Boolean(categoryId);
  const params = new URLSearchParams({ sku: automatic ? "" : input.trim() });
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
      <input name="skuMode" type="hidden" value={mode} />
      <Field label="Código interno (SKU)" help={automatic ? "Se confirma al guardar. Podés escribir tu propio código." : "Debe ser único en tu tienda."}>
        <input autoComplete="off" maxLength={64} minLength={automatic ? undefined : 2} name="sku" onChange={(event) => {
          event.stopPropagation();
          const value = event.target.value;
          setMode("manual");
          setInput(value);
          onDraftChange({ mode: "manual", value });
        }} placeholder={automatic ? "Se genera según la categoría" : "Ejemplo: CAR-1"} required={!automatic} value={automatic ? suggestions?.automaticSku ?? "" : input} />
      </Field>
      {!productId && categoryId && mode === "manual" && (
        <button className="mt-2 text-xs font-semibold text-[#6E3482] underline underline-offset-2" onClick={() => {
          setMode("automatic");
          setInput("");
          onDraftChange({ mode: "automatic", value: "" });
        }} type="button">Usar SKU automático</button>
      )}
      {!automatic && suggestions?.inUse && <p className="mt-2 text-xs font-semibold text-amber-800" role="status">Este SKU ya está en uso.</p>}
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
          {!automatic && suggestions.nextSku && <p className="mt-2 border-t border-[#e6dfe8] pt-2 text-[#4b3a50]">Siguiente sugerido <strong className="break-all font-mono">{suggestions.nextSku}</strong></p>}
        </div>
      )}
    </div>
  );
}
