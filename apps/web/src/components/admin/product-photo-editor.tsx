import { Move, RotateCcw, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type PointerEvent } from "react";

import { ProductImage } from "@/components/product-photo";
import { frameScale, type PhotoFrame } from "@/lib/product-image-frame";
import { panelStyles as styles } from "./guided-panel";

const centered = { x: 0.5, y: 0.5, zoom: 1 };
const clamp = (value: number) => Math.min(1, Math.max(0, value));

export function ProductPhotoEditor({ image, initialFrame, onApply, onClose }: {
  image: string;
  initialFrame?: PhotoFrame;
  onApply: (frame?: PhotoFrame) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [position, setPosition] = useState(initialFrame ?? centered);
  const [aspectRatio, setAspectRatio] = useState<number>();
  const [error, setError] = useState(false);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; x: number; y: number; width: number; height: number } | null>(null);
  const frame = aspectRatio ? { ...position, aspectRatio } : undefined;
  const scale = frame ? frameScale(frame) : null;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const photo = new window.Image();
    photo.onload = () => setAspectRatio(photo.naturalWidth / photo.naturalHeight);
    photo.onerror = () => setError(true);
    photo.src = image;
    return () => { photo.onload = null; photo.onerror = null; };
  }, [image]);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!scale || !event.isPrimary || event.button !== 0) return;
    const { width, height } = event.currentTarget.getBoundingClientRect();
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: position.x, y: position.y,
      width: (scale.width - 1) * width, height: (scale.height - 1) * height };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function movePhoto(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    setPosition((current) => ({
      ...current,
      x: gesture.width > 0 ? clamp(gesture.x - (event.clientX - gesture.startX) / gesture.width) : current.x,
      y: gesture.height > 0 ? clamp(gesture.y - (event.clientY - gesture.startY) / gesture.height) : current.y,
    }));
  }

  return (
    <dialog
      aria-labelledby={title}
      className="fixed inset-0 m-auto max-h-[min(92dvh,52rem)] w-[min(92vw,44rem)] overflow-y-auto rounded-2xl border border-[#e6dfe8] bg-white p-0 text-[#302433] shadow-2xl backdrop:bg-[#211826]/60"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
      ref={dialog}
    >
      <div className="flex items-start justify-between gap-3 border-b border-[#eee9ef] px-5 py-4 sm:px-6">
        <div>
          <h3 className="text-lg font-semibold" id={title}>Encuadrar foto</h3>
          <p className="mt-1 text-sm text-[#807384]">Arrastrá la foto o usá los controles para ajustar el recorte.</p>
        </div>
        <button aria-label="Cerrar editor de foto" className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#f5eff8] text-[#6E3482]" onClick={onClose} type="button"><X aria-hidden="true" size={17} /></button>
      </div>
      <div className="grid gap-5 px-5 py-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,.68fr)] sm:px-6">
        <div>
          <div className="mb-2 flex items-center justify-between gap-3 text-xs font-semibold text-[#66586a]"><span>Ficha · 1:1</span><Move aria-hidden="true" size={15} /></div>
          <div className="touch-none cursor-grab overflow-hidden rounded-xl border border-[#e6dfe8] active:cursor-grabbing"
            onLostPointerCapture={() => { drag.current = null; }} onPointerDown={startDrag} onPointerMove={movePhoto}>
            <ProductImage className="aspect-square w-full" frame={frame} image={image} name="Vista previa en la ficha" />
          </div>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,.6fr)] gap-4 sm:grid-cols-1">
          <div className="space-y-3">
            <label className="block text-xs font-semibold">
              <span className="flex justify-between gap-2"><span>Zoom</span><span className="tabular-nums text-[#807384]">{Math.round(position.zoom * 100)}%</span></span>
              <input className="mt-1 w-full accent-[#6E3482]" disabled={!frame} max={4} min={1} onChange={(event) => setPosition({ ...position, zoom: Number(event.target.value) })} step={0.05} type="range" value={position.zoom} />
            </label>
            <label className="block text-xs font-semibold">Encuadre horizontal
              <input className="mt-1 w-full accent-[#6E3482]" disabled={!scale || scale.width <= 1} max={1} min={0} onChange={(event) => setPosition({ ...position, x: Number(event.target.value) })} step={0.01} type="range" value={position.x} />
            </label>
            <label className="block text-xs font-semibold">Encuadre vertical
              <input className="mt-1 w-full accent-[#6E3482]" disabled={!scale || scale.height <= 1} max={1} min={0} onChange={(event) => setPosition({ ...position, y: Number(event.target.value) })} step={0.01} type="range" value={position.y} />
            </label>
            <button className="inline-flex items-center gap-2 text-xs font-semibold text-[#6E3482] disabled:opacity-50" disabled={!frame} onClick={() => setPosition(centered)} type="button"><RotateCcw aria-hidden="true" size={14} /> Restablecer</button>
          </div>
          <figure className="max-w-32">
            <figcaption className="mb-2 text-xs font-semibold text-[#66586a]">Catálogo · 4:5</figcaption>
            <ProductImage className="aspect-[4/5] w-full rounded-xl border border-[#e6dfe8]" frame={frame} image={image} name="Vista previa en el catálogo" />
          </figure>
        </div>
        {error && <p className="text-sm text-red-700 sm:col-span-2" role="alert">No se pudo abrir la foto. Revisá el enlace o volvé a cargar el archivo.</p>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#eee9ef] px-5 py-4 sm:px-6">
        {initialFrame && <button className="mr-auto px-2 py-2 text-sm font-semibold text-[#6E3482]" onClick={() => onApply()} type="button">Quitar recorte</button>}
        <button className="rounded-xl border border-[#ddd3e1] px-4 py-2.5 text-sm font-semibold" onClick={onClose} type="button">Cancelar</button>
        <button className={`${styles.button} disabled:opacity-50`} disabled={!frame} onClick={() => onApply(frame)} type="button">Aplicar recorte</button>
      </div>
    </dialog>
  );
}
