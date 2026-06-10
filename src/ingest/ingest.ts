/**
 * Turn a user-selected image File into ImageData ready for cutout.
 *
 * Photos from phones can be 12MP+, which would make the flood-fill and
 * GPU upload slow. We downscale so the longest edge is at most MAX_EDGE,
 * preserving aspect ratio. Quality stays plenty high for an on-screen
 * swimming creature.
 */

const MAX_EDGE = 720;

export async function fileToImageData(file: File): Promise<ImageData> {
  const bitmap = await createImageBitmap(file);

  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D canvas context unavailable");

  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  return ctx.getImageData(0, 0, w, h);
}
