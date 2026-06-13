/**
 * Frontend client for the orientation proxy (/api/detect-facing).
 *
 * Asks Qwen-VL which way a drawing faces and maps it to a faceSign the
 * tank understands: +1 (faces right) or -1 (faces left). Returns null when
 * the model is unavailable or unsure, so the caller keeps the default.
 */

/** JPEG data URL (small upload) of ImageData. */
function imageDataToJpegDataUrl(img: ImageData, quality = 0.85): string {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/jpeg", quality);
}

/**
 * @returns +1 (right) or -1 (left), or null if unavailable/unknown so the
 *          caller falls back to the default facing.
 */
export async function detectFaceSign(img: ImageData): Promise<1 | -1 | null> {
  let resp: Response;
  try {
    resp = await fetch("/api/detect-facing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: imageDataToJpegDataUrl(img) }),
    });
  } catch {
    return null; // network error → default facing
  }

  if (!resp.ok) return null; // 503 (no key), 502, etc. → default facing

  const { facing } = (await resp.json().catch(() => ({}))) as { facing?: string };
  if (facing === "right") return 1;
  if (facing === "left") return -1;
  return null; // unknown / faces viewer
}
