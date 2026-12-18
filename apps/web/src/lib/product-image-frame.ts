export type PhotoFrame = {
  aspectRatio: number;
  zoom: number;
  x: number;
  y: number;
};

export type ProductImageFrame = PhotoFrame & { url: string; index: number };

export function findProductImageFrame(frames: ProductImageFrame[] | undefined, images: string[], index: number) {
  return frames?.find((frame) => frame.index === index && frame.url === images[index]);
}

export function frameScale({ aspectRatio, zoom }: PhotoFrame) {
  return {
    width: Math.max(1, aspectRatio) * zoom,
    height: Math.max(1, 1 / aspectRatio) * zoom,
  };
}

export function isProductImageFrame(value: unknown): value is ProductImageFrame {
  if (!value || typeof value !== "object") return false;
  const { url, index, aspectRatio, zoom, x, y } = value as Partial<ProductImageFrame>;
  return typeof url === "string" && typeof index === "number" && Number.isInteger(index) && index >= 0 && index < 8 &&
    typeof aspectRatio === "number" && Number.isFinite(aspectRatio) && aspectRatio > 0 &&
    typeof zoom === "number" && zoom >= 1 && zoom <= 4 &&
    typeof x === "number" && x >= 0 && x <= 1 && typeof y === "number" && y >= 0 && y <= 1;
}
