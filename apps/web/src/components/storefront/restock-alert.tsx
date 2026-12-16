import { Bell, X } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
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
  const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = new FormData(event.currentTarget).get("email");
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/storefront/${slug}/products/${product.slug}/stock-alert`, {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setRegistered(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo registrar el aviso. Volvé a intentar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button aria-haspopup="dialog" className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-[var(--store-secondary-border)] bg-white px-3 py-2.5 text-sm font-semibold text-[var(--store-secondary)] transition-colors hover:bg-[var(--store-secondary-soft)] ${className}`} onClick={() => dialog.current?.showModal()} type="button">
        <Bell aria-hidden="true" className="shrink-0" size={15} /> {registered ? "Aviso solicitado" : "Avisame cuando vuelva"}
      </button>
      <dialog aria-labelledby={title} className="fixed inset-0 m-auto w-[min(90vw,26rem)] rounded-2xl border border-stone-200 bg-white p-5 text-stone-900 shadow-xl backdrop:bg-black/45 sm:p-6" ref={dialog} onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}>
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold" id={title}>Aviso de reposición</h2>
            <p className="mt-1 text-sm text-stone-600">{product.name}</p>
          </div>
          <button aria-label="Cerrar aviso" className="grid size-9 shrink-0 place-items-center rounded-full bg-stone-100 hover:bg-stone-200" onClick={() => dialog.current?.close()} type="button"><X aria-hidden="true" size={17} /></button>
        </header>
        {registered ? (
          <p className="mt-5 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900" role="status">Te enviaremos un correo cuando vuelva a haber stock.</p>
        ) : (
          <form className="mt-5 space-y-3" onSubmit={submit}>
            <label className="block text-sm font-semibold" htmlFor={emailId}>Tu email</label>
            <input autoComplete="email" className="h-11 w-full rounded-xl border border-stone-300 px-3 text-sm focus-visible:outline-2 focus-visible:outline-[var(--store-secondary)]" id={emailId} maxLength={254} name="email" required type="email" />
            {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
            <button className="w-full rounded-xl bg-[var(--store-secondary)] px-4 py-3 text-sm font-semibold text-[var(--store-secondary-foreground)] disabled:opacity-50" disabled={busy} type="submit">
              {busy ? "Guardando…" : "Solicitar aviso"}
            </button>
          </form>
        )}
      </dialog>
    </>
  );
}
