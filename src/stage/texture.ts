import { Texture } from "pixi.js";

/** Draw ImageData onto a fresh canvas (Pixi textures need a drawable source). */
function imageDataToCanvas(img: ImageData): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** GPU texture for rendering a creature. */
export function imageDataToTexture(img: ImageData): Texture {
  return Texture.from(imageDataToCanvas(img));
}

/** Transparent PNG data URL for localStorage persistence. */
export function imageDataToDataURL(img: ImageData): string {
  return imageDataToCanvas(img).toDataURL("image/png");
}

/**
 * Compact transparent-PNG data URL for localStorage, downscaled so the
 * longest edge is at most `maxEdge`. Creatures render small on screen, so a
 * smaller stored copy keeps quality while avoiding the ~5MB storage quota —
 * important now that AI-beautified images can be ~1MB each.
 */
export function imageDataToStorageDataURL(img: ImageData, maxEdge = 320): string {
  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
  if (scale === 1) return imageDataToDataURL(img);

  const source = imageDataToCanvas(img);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** Inverse of imageDataToDataURL: load a stored PNG back into a texture. */
export function dataURLToTexture(dataURL: string): Promise<Texture> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(Texture.from(image));
    image.onerror = () => reject(new Error("failed to load stored creature image"));
    image.src = dataURL;
  });
}
