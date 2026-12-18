import { Bell, X } from "lucide-react";
import { nanoid } from "nanoid";
import { useId, useRef, useState } from "react";
import { apiRequest } from "@/lib/api";
import type { StorefrontProduct } from "./types";

export function hasProductStock(product: Pick<StorefrontProduct, "variants" | "stock">): boolean {
  return product.variants.length > 0 ? product.variants.some((variant) => variant.stock > 0) : product.stock > 0;
}

export function RestockAlert({ slug, product, className = "" }: {
  slug: string;
  product: Pick<StorefrontProduct, "slug" | "name">;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const emailId = useId();
  const visitor = useRef("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"new" | "anonymous" | "with-email">("new");
  const [error, setError] = useState("");

  async function register(email?: string) {
    setBusy(true);
    setError("");
    if (!visitor.current) visitor.current = nanoid();
    let token: string | null = null;
    try {
      const key = `infinityshop:restock-visitor:${slug}`;
      const saved = localStorage.getItem(key);
      if (saved && /^[\w-]{21,64}$/.test(saved)) visitor.current = saved;
      else localStorage.setItem(key, visitor.current);
      token = localStorage.getItem(`infinityshop:customer:${slug}`);
    } catch { /* The request still works when browser storage is unavailable. */ }
    try {
      const receipt = await apiRequest<{ hasEmail: boolean }>(`/storefront/${slug}/products/${product.slug}/stock-alert`, {
        method: "POST",
        headers: token ? { "x-customer-session": token } : undefined,
        body: JSON.stringify({ email, visitorId: visitor.current }),
      });
      setStatus(receipt.hasEmail ? "with-email" : "anonymous");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo registrar la solicitud. Volvé a intentar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button aria-haspopup="dialog" className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-[var(--store-secondary-border)] bg-white px-3 py-2.5 text-sm font-semibold text-[var(--store-secondary)] transition-colors hover:bg-[var(--store-secondary-soft)] ${className}`} onClick={() => {
        dialog.current?.showModal();
        if (status === "new" && !busy) void register();
      }} type="button">
        <Bell aria-hidden="true" className="shrink-0" size={15} /> {status === "new" ? "Solicitar reposición" : "Reposición solicitada"}
      </button>
      <dialog aria-labelledby={title} className="fixed inset-0 m-auto w-[min(90vw,26rem)] rounded-2xl border border-stone-200 bg-white p-5 text-stone-900 shadow-xl backdrop:bg-black/45 sm:p-6" ref={dialog} onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}>
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold" id={title}>Solicitud de reposición</h2>
            <p className="mt-1 text-sm text-stone-600">{product.name}</p>
          </div>
          <button aria-label="Cerrar aviso" className="grid size-9 shrink-0 place-items-center rounded-full bg-stone-100 hover:bg-stone-200" onClick={() => dialog.current?.close()} type="button"><X aria-hidden="true" size={17} /></button>
        </header>
        {status === "with-email" ? (
          <p className="mt-5 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900" role="status">Registramos tu solicitud. Te avisaremos por correo si vuelve a estar disponible.</p>
        ) : status === "new" ? (
          <div className="mt-5 space-y-3">
            {busy && <p className="text-sm text-stone-600" role="status">Guardando tu solicitud…</p>}
            {error && <><p className="text-sm text-red-800" role="alert">{error}</p><button className="text-sm font-semibold underline" onClick={() => void register()} type="button">Volver a intentar</button></>}
          </div>
        ) : (
          <form className="mt-5 space-y-3" onSubmit={(event) => {
            event.preventDefault();
            void register(String(new FormData(event.currentTarget).get("email") ?? ""));
          }}>
            <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900" role="status">Registramos tu solicitud. Si querés un aviso cuando vuelva, dejá tu correo.</p>
            <label className="block text-sm font-semibold" htmlFor={emailId}>Tu email</label>
            <input autoComplete="email" className="h-11 w-full rounded-xl border border-stone-300 px-3 text-sm focus-visible:outline-2 focus-visible:outline-[var(--store-secondary)]" id={emailId} maxLength={254} name="email" required type="email" />
            {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
            <button className="w-full rounded-xl bg-[var(--store-secondary)] px-4 py-3 text-sm font-semibold text-[var(--store-secondary-foreground)] disabled:opacity-50" disabled={busy} type="submit">
              {busy ? "Guardando…" : "Avisarme por correo"}
            </button>
          </form>
        )}
      </dialog>
    </>
  );
}
