import { ImageOff, X, ZoomIn } from "lucide-react";
import Image from "next/image";
import { useId, useRef } from "react";

export function OrderItemImage({ name, src }: { name: string; src?: string | null }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  if (!src) return <span aria-label="Sin foto" className="grid size-10 shrink-0 place-items-center rounded-xl bg-stone-100 text-stone-400"><ImageOff size={15} aria-hidden="true" /></span>;

  return (
    <>
      <button aria-label={`Ampliar foto de ${name}`} className="group relative size-10 shrink-0 overflow-hidden rounded-xl border border-stone-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#6E3482]" onClick={() => dialog.current?.showModal()} type="button">
        <Image alt="" className="size-full object-cover" height={40} src={src} unoptimized width={40} />
        <span className="absolute inset-0 grid place-items-center bg-black/25 text-white opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100"><ZoomIn aria-hidden="true" size={16} /></span>
      </button>
      <dialog aria-labelledby={heading} className="fixed inset-0 m-auto w-[min(90vw,24rem)] rounded-2xl border border-stone-200 bg-white p-4 text-stone-900 shadow-xl backdrop:bg-black/45" onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }} ref={dialog}>
        <div className="flex items-center justify-between gap-3 pb-3">
          <h3 className="text-sm font-semibold" id={heading}>{name}</h3>
          <button aria-label="Cerrar foto" className="grid size-9 shrink-0 place-items-center rounded-full bg-stone-100 hover:bg-stone-200" onClick={() => dialog.current?.close()} type="button"><X size={17} aria-hidden="true" /></button>
        </div>
        <Image alt={name} className="max-h-[58vh] w-full rounded-xl bg-stone-50 object-contain" height={400} src={src} unoptimized width={400} />
      </dialog>
    </>
  );
}
