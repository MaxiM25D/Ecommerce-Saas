import { Download, MessageCircle } from "lucide-react";
import { useState } from "react";

import { ApiError, apiAbsoluteUrl, apiRequest } from "@/lib/api";

type ReceiptOrder = {
  id: string;
  customerPhone: string | null;
  paymentStatus: string;
  status: string;
  stockStatus: string;
};

export function PurchaseReceiptActions({ order }: { order: ReceiptOrder }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const endpoint = `/admin/orders/${order.id}/purchase-receipt`;
  const hasPhone = Boolean(order.customerPhone?.trim());

  async function share() {
    setBusy(true);
    setError("");
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const { whatsappUrl } = await apiRequest<{ whatsappUrl: string }>(`${endpoint}/share`, { method: "POST" });
      if (tab && !tab.closed) tab.location.replace(whatsappUrl);
      else window.location.assign(whatsappUrl);
    } catch (caught) {
      tab?.close();
      setError(caught instanceof ApiError ? caught.message : "No pudimos abrir WhatsApp. Volvé a intentarlo.");
    } finally {
      setBusy(false);
    }
  }

  if (order.status === "CANCELLED" || order.stockStatus === "RELEASED" || order.paymentStatus === "REFUNDED") {
    return <p className="text-sm text-stone-500">El comprobante no está disponible para esta operación.</p>;
  }
  if (order.paymentStatus !== "APPROVED") {
    return <p className="text-sm text-stone-500">El comprobante estará disponible al confirmar el cobro.</p>;
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap gap-2">
        <button className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50" disabled={!hasPhone || busy} onClick={() => void share()} type="button">
          <MessageCircle aria-hidden="true" size={16} /> {busy ? "Abriendo WhatsApp…" : "Enviar por WhatsApp"}
        </button>
        <a className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-[#e6dfe8] bg-white px-3 py-2 text-sm font-semibold text-[#6E3482] hover:bg-[#f8f4fa]" href={apiAbsoluteUrl(endpoint)}>
          <Download aria-hidden="true" size={16} /> Descargar PDF
        </a>
      </div>
      {!hasPhone && <p className="text-xs text-stone-500">WhatsApp deshabilitado. El cliente no dejó un número de teléfono.</p>}
      {error && <p className="text-xs text-red-700" role="alert">{error}</p>}
    </div>
  );
}
