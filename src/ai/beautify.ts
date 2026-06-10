/**
 * Frontend client for the AI beautify proxy (/api/beautify).
 *
 * Sends the ingested drawing to the serverless function, which calls
 * Qwen-Image-Edit and returns a polished version. Returns null when AI is
 * unavailable (no key / 503) so the caller can fall back to plain cutout.
 */

/** Encode ImageData as a JPEG data URL (smaller upload than PNG). */
function imageDataToJpegDataUrl(img: ImageData, quality = 0.9): string {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/jpeg", quality);
}

/** Decode a data URL back into ImageData for the cutout stage. */
function dataUrlToImageData(dataUrl: string): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return reject(new Error("2D canvas context unavailable"));
      ctx.drawImage(image, 0, 0);
      resolve(ctx.getImageData(0, 0, canvas.width, canvas.height));
    };
    image.onerror = () => reject(new Error("failed to decode beautified image"));
    image.src = dataUrl;
  });
}

/**
 * Beautify a drawing via the proxy.
 *
 * @returns the beautified ImageData, or null if the AI service is not
 *          configured (caller should fall back to the original image).
 * @throws  on a real failure (network, model error) so the caller can warn.
 */
export async function beautify(img: ImageData, prompt?: string): Promise<ImageData | null> {
  const resp = await fetch("/api/beautify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: imageDataToJpegDataUrl(img), prompt }),
  });

  if (resp.status === 503) return null; // AI not configured → graceful fallback

  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(`beautify failed (${resp.status}): ${detail.slice(0, 200)}`);
  }

  const { image } = (await resp.json()) as { image: string };
  return dataUrlToImageData(image);
}
