import { frameScale, type PhotoFrame } from "@/lib/product-image-frame";

export function ProductImage({ image, frame, name, className }: {
  image?: string;
  frame?: PhotoFrame;
  name: string;
  className: string;
}) {
  const backgroundImage = image ? `url(${JSON.stringify(image)})` : undefined;
  const scale = frame ? frameScale(frame) : undefined;

  return (
    <div
      aria-label={name}
      className={`relative grid place-items-center overflow-hidden bg-stone-100 bg-cover bg-center ${className}`}
      role="img"
      style={image ? (frame ? undefined : { backgroundImage }) : { background: "linear-gradient(145deg, #e7e5e4, #fafaf9)" }}
    >
      {image && frame && scale && (
        <div aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
          <div className="aspect-square h-full shrink-0 bg-no-repeat" style={{
            backgroundImage,
            backgroundSize: `${scale.width * 100}% ${scale.height * 100}%`,
            backgroundPosition: `${frame.x * 100}% ${frame.y * 100}%`,
          }} />
        </div>
      )}
      {!image && <span className="font-serif text-2xl text-stone-400">{name.slice(0, 1)}</span>}
    </div>
  );
}
