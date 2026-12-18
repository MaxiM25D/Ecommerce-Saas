import { ChevronDown, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { ApiError, apiRequest } from "@/lib/api";
import { EmptyState } from "./guided-panel";

type RestockPeriod = {
  product: { id: string; name: string; sku: string; active: boolean; outOfStockSince: string | null; stockArchivedAt: string | null };
  stockoutStartedAt: string;
  requests: number;
  contacts: number;
};
type Contact = { id: string; email: string; customerName: string | null; createdAt: string };
type PeriodPage = { periods: RestockPeriod[]; hasMore: boolean };
type ContactPage = { contacts: Contact[]; hasMore: boolean };

const date = new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeZone: "America/Argentina/Buenos_Aires" });
const pageButton = "rounded-lg border border-[#e6dfe8] bg-white px-3 py-1.5 text-xs font-semibold text-[#6E3482] hover:bg-[#f5eff8] disabled:opacity-40";

function PageControls({ page, hasMore, goTo }: { page: number; hasMore: boolean; goTo: (page: number) => void }) {
  if (page === 1 && !hasMore) return null;
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-[#807384]">
      <span>Página {page}</span>
      <div className="flex gap-2">
        <button className={pageButton} disabled={page === 1} onClick={() => goTo(page - 1)} type="button">Anterior</button>
        <button className={pageButton} disabled={!hasMore} onClick={() => goTo(page + 1)} type="button">Siguiente</button>
      </div>
    </div>
  );
}

function ContactList({ period }: { period: RestockPeriod }) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ page: number; data?: ContactPage; error?: string }>();

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page), stockoutStartedAt: period.stockoutStartedAt });
    void apiRequest<ContactPage>(`/admin/products/${period.product.id}/restock-requests?${params}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setResult({ page, data }); })
      .catch((caught) => {
        if (!controller.signal.aborted) setResult({ page, error: caught instanceof ApiError ? caught.message : "No se pudieron cargar los contactos." });
      });
    return () => controller.abort();
  }, [page, period.product.id, period.stockoutStartedAt]);

  if (result?.page !== page) return <p className="px-4 py-3 text-sm text-[#807384]" role="status">Cargando contactos…</p>;
  if (result.error) return <p className="px-4 py-3 text-sm text-red-700" role="alert">{result.error}</p>;
  if (!result.data?.contacts.length) return <p className="px-4 py-3 text-sm text-[#807384]">Todavía no hay contactos para este período.</p>;

  return (
    <div className="space-y-3 border-t border-[#eee9ef] bg-[#fbf9fc] px-4 py-3">
      <ul aria-label="Contactos de reposición" className="divide-y divide-[#eee9ef]">
        {result.data.contacts.map((contact) => (
          <li className="flex items-start justify-between gap-3 py-2 text-sm" key={contact.id}>
            <div className="min-w-0">
              {contact.customerName && <p className="break-words font-semibold">{contact.customerName}</p>}
              <p className="break-all text-[#66586a]">{contact.email}</p>
            </div>
            <time className="shrink-0 pt-0.5 text-xs text-[#807384]" dateTime={contact.createdAt}>{date.format(new Date(contact.createdAt))}</time>
          </li>
        ))}
      </ul>
      <PageControls goTo={setPage} hasMore={result.data.hasMore} page={page} />
    </div>
  );
}

function PeriodRow({ period }: { period: RestockPeriod }) {
  const [expanded, setExpanded] = useState(false);
  const contactListId = useId();
  const { product, stockoutStartedAt, requests, contacts } = period;
  const currentStockout = product.outOfStockSince === stockoutStartedAt;
  return (
    <article className="overflow-hidden rounded-xl border border-[#e6dfe8] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-4 p-4">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-sm font-semibold text-[#302433]">{product.name}</h3>
          <p className="mt-1 text-xs text-[#807384]">{product.sku} · {currentStockout ? "Agotado desde" : "Período iniciado el"} {date.format(new Date(stockoutStartedAt))}</p>
          {product.stockArchivedAt && !product.active && <p className="mt-1 text-xs font-semibold text-amber-800">Oculto por falta de stock</p>}
        </div>
        <div className="text-right">
          <p className="text-sm font-semibold">{requests} {requests === 1 ? "solicitud" : "solicitudes"}</p>
          <p className="mt-1 text-xs text-[#807384]">{contacts} con correo · {requests - contacts} anónimas</p>
        </div>
        {contacts > 0 && <button aria-controls={contactListId} aria-expanded={expanded} className="inline-flex items-center gap-1 rounded-lg border border-[#e6dfe8] px-3 py-2 text-xs font-semibold text-[#6E3482] hover:bg-[#f5eff8]" onClick={() => setExpanded((open) => !open)} type="button">
          {expanded ? "Ocultar contactos" : "Ver contactos"} <ChevronDown aria-hidden="true" className={expanded ? "rotate-180" : undefined} size={15} />
        </button>}
      </div>
      {contacts > 0 && <div hidden={!expanded} id={contactListId}>{expanded && <ContactList period={period} />}</div>}
    </article>
  );
}

export function RestockRequestsDialog({ onClose }: { onClose: () => void }) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ page: number; data?: PeriodPage; error?: string }>();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<PeriodPage>(`/admin/products/restock-requests?page=${page}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setResult({ page, data }); })
      .catch((caught) => {
        if (!controller.signal.aborted) setResult({ page, error: caught instanceof ApiError ? caught.message : "No se pudieron cargar las solicitudes." });
      });
    return () => controller.abort();
  }, [page]);

  const current = result?.page === page ? result : undefined;
  return (
    <dialog aria-labelledby={title} className="fixed inset-0 m-auto max-h-[min(90dvh,48rem)] w-[min(94vw,52rem)] overflow-y-auto overscroll-contain rounded-2xl border border-[#e6dfe8] bg-[#fbf9fc] p-0 text-[#302433] shadow-2xl backdrop:bg-[#211826]/50" onCancel={(event) => { event.preventDefault(); onClose(); }} ref={dialog}>
      <header className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-[#e6dfe8] bg-white px-5 py-4 sm:px-6">
        <div>
          <h2 className="text-lg font-semibold" id={title}>Solicitudes de reposición</h2>
          <p className="mt-1 text-sm text-[#807384]">Demanda por período sin stock, ordenada por cantidad de solicitudes.</p>
        </div>
        <button aria-label="Cerrar solicitudes" className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#f5eff8] text-[#6E3482]" onClick={onClose} type="button"><X aria-hidden="true" size={17} /></button>
      </header>
      <div className="space-y-3 p-4 sm:p-6">
        {!current && <p className="text-sm text-[#807384]" role="status">Cargando solicitudes…</p>}
        {current?.error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700" role="alert">{current.error}</p>}
        {current?.data && (
          <>
            {current.data.periods.length === 0 && <EmptyState title="Todavía no hay solicitudes">Acá vas a ver qué productos agotados quieren tus clientes.</EmptyState>}
            {current.data.periods.map((period) => <PeriodRow key={`${period.product.id}:${period.stockoutStartedAt}`} period={period} />)}
            <PageControls goTo={setPage} hasMore={current.data.hasMore} page={page} />
          </>
        )}
      </div>
    </dialog>
  );
}
