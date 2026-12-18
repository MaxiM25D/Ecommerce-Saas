import { Crop, ImagePlus, Link as LinkIcon, Plus, Star, Trash2 } from "lucide-react";
import { useId, useState } from "react";

import { ProductImage } from "@/components/product-photo";
import { type PhotoFrame } from "@/lib/product-image-frame";
import { ProductPhotoEditor } from "./product-photo-editor";

export const maxProductPhotos = 8;

export type ProductPhoto = {
  id: string;
  url: string;
  file?: File;
  frame?: PhotoFrame;
};

const photoTypes = ["image/jpeg", "image/png", "image/webp", "image/avif"];
const maxPhotoBytes = 5 * 1024 * 1024;
const iconButton = "grid min-h-9 min-w-0 place-items-center rounded-md text-[#6E3482] hover:bg-[#f5eff8] focus-visible:outline-2 focus-visible:outline-[#6E3482] disabled:opacity-50";

export function ProductPhotoGallery({ photos, missingFiles, disabled, onAddFiles, onAddUrl, onChange }: {
  photos: ProductPhoto[];
  missingFiles: boolean;
  disabled: boolean;
  onAddFiles: (files: File[]) => void;
  onAddUrl: (urls: string[]) => void;
  onChange: (photos: ProductPhoto[]) => void;
}) {
  const fileId = useId();
  const urlId = useId();
  const [imageUrl, setImageUrl] = useState("");
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<string>();
  const editingPhoto = photos.find(({ id }) => id === editingId);
  const atLimit = photos.length >= maxProductPhotos;

  function addFiles(files: File[]) {
    if (!files.length) return;
    const available = maxProductPhotos - photos.length;
    const accepted = files.filter((file) => photoTypes.includes(file.type) && file.size > 0 && file.size <= maxPhotoBytes);
    onAddFiles(accepted.slice(0, available));
    if (accepted.length !== files.length) setError("Algunas fotos no se agregaron. Usá JPG, PNG, WEBP o AVIF de hasta 5 MB.");
    else setError(accepted.length > available ? `La galería admite hasta ${maxProductPhotos} fotos.` : "");
  }

  function addUrl() {
    const urls = [...new Set(imageUrl.split("\n").map((url) => url.trim()).filter(Boolean))];
    const invalid = urls.some((value) => {
      try {
        return !["http:", "https:"].includes(new URL(value).protocol) || value.length > 2048;
      } catch { return true; }
    });
    if (invalid) {
      setError("Ingresá URLs completas de imágenes que empiecen con https:// o http://.");
      return;
    }
    const newUrls = urls.filter((url) => !photos.some((photo) => photo.url === url));
    if (!newUrls.length) {
      setError("Esas fotos ya están en la galería.");
      return;
    }
    if (photos.length + newUrls.length > maxProductPhotos) {
      setError(`La galería admite hasta ${maxProductPhotos} fotos. Quitá una foto o elegí menos enlaces.`);
      return;
    }
    onAddUrl(newUrls);
    setImageUrl("");
    setError("");
  }

  return (
    <div className="space-y-4" data-product-photo-gallery>
      {missingFiles && <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">Volvé a seleccionar las fotos que habías elegido desde tu equipo.</p>}
      {photos.length > 0 && (
        <ul aria-label="Galería de fotos" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {photos.map((photo, index) => (
            <li className="min-w-0 overflow-hidden rounded-xl border border-[#e6dfe8] bg-white" key={photo.id}>
              <button aria-label={`Encuadrar foto ${index + 1}`} className="group relative block w-full text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#6E3482]" disabled={disabled} onClick={() => setEditingId(photo.id)} title="Encuadrar foto" type="button">
                <ProductImage className="aspect-square w-full" frame={photo.frame} image={photo.url} name={`Foto ${index + 1}`} />
                {index === 0 && <span className="absolute top-2 left-2 rounded-full bg-[#49225B] px-2 py-1 text-[10px] font-semibold text-white">Portada</span>}
                <span className="absolute right-2 bottom-2 grid size-8 place-items-center rounded-lg bg-white/95 text-[#6E3482] shadow-sm group-hover:bg-[#f5eff8]"><Crop aria-hidden="true" size={16} /></span>
              </button>
              <div className="grid grid-cols-2 gap-1 px-1.5 py-1.5">
                <button aria-label={`Usar foto ${index + 1} como portada`} className={iconButton} disabled={disabled || index === 0} onClick={() => onChange([photo, ...photos.filter(({ id }) => id !== photo.id)])} title="Usar como portada" type="button"><Star aria-hidden="true" fill={index === 0 ? "currentColor" : "none"} size={17} /></button>
                <button aria-label={`Quitar foto ${index + 1}`} className={`${iconButton} text-red-700 hover:bg-red-50`} disabled={disabled} onClick={() => { setError(""); onChange(photos.filter(({ id }) => id !== photo.id)); }} title="Quitar foto" type="button"><Trash2 aria-hidden="true" size={17} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <label className={`flex items-center justify-center gap-2 rounded-xl border border-dashed border-[#d9c7e0] px-4 py-3 text-sm font-semibold text-[#6E3482] focus-within:ring-2 focus-within:ring-[#6E3482] ${atLimit || disabled ? "opacity-50" : "cursor-pointer hover:bg-[#f8f4fa]"}`} htmlFor={fileId}>
        <input accept={photoTypes.join(",")} className="sr-only" disabled={atLimit || disabled} id={fileId} multiple onChange={(event) => {
          addFiles(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }} type="file" />
        <ImagePlus aria-hidden="true" size={18} /> Agregar fotos
      </label>
      <div className="flex justify-between gap-2 text-xs text-[#807384]">
        <span>JPG, PNG, WEBP o AVIF · hasta 5 MB por foto</span>
        <span className="shrink-0 tabular-nums">{photos.length} / {maxProductPhotos}</span>
      </div>
      <details className="rounded-xl border border-[#e6dfe8] px-3 py-2.5">
        <summary className="cursor-pointer text-sm font-medium text-[#6E3482]">Agregar desde una URL</summary>
        <div className="mt-3 flex items-start gap-2">
          <label className="sr-only" htmlFor={urlId}>URLs de las fotos, una por línea</label>
          <span className="relative min-w-0 flex-1">
            <LinkIcon aria-hidden="true" className="pointer-events-none absolute top-3 left-3 text-[#918495]" size={15} />
            <textarea className="w-full rounded-lg border border-[#e6dfe8] py-2 pr-2 pl-9! text-sm" disabled={atLimit || disabled} id={urlId} onChange={(event) => setImageUrl(event.target.value)} placeholder="Una URL de imagen por línea" rows={2} value={imageUrl} />
          </span>
          <button className="inline-flex items-center gap-1 rounded-lg border border-[#e6dfe8] px-3 py-2 text-sm font-semibold text-[#6E3482] disabled:opacity-50" disabled={atLimit || disabled || !imageUrl.trim()} onClick={addUrl} type="button"><Plus aria-hidden="true" size={15} /> Agregar</button>
        </div>
      </details>
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      {editingPhoto && (
        <ProductPhotoEditor image={editingPhoto.url} initialFrame={editingPhoto.frame} key={editingPhoto.id} onApply={(frame) => {
          onChange(photos.map((photo) => photo.id === editingPhoto.id ? { ...photo, frame } : photo));
          setEditingId(undefined);
        }} onClose={() => setEditingId(undefined)} />
      )}
    </div>
  );
}
