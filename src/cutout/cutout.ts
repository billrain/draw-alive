/**
 * Background removal for scanned/photographed drawings on paper.
 *
 * Photos of "white" paper are rarely pure white — phone auto-exposure lands
 * the page around luminance 200–230, sometimes cream or grey, often shaded.
 * So we DON'T test against an absolute white constant. Instead:
 *
 *   1. Sample the photo's border ring and take the median color. The frame
 *      edge is almost always paper, so this is the real background color.
 *   2. Edge flood-fill: starting from the border, mark every pixel within a
 *      color `tolerance` of that background color, but only where it is
 *      CONNECTED to the border. White (or any color) trapped inside the
 *      drawing — a fish's belly, an eye — is preserved.
 *   3. Crop to the content bounding box so the sprite has no dead margin.
 *
 * Pure functions over ImageData: no DOM side effects, unit-testable.
 */

export interface CutoutResult {
  /** RGBA pixels with background made transparent, cropped to content. */
  image: ImageData;
  /** Aspect ratio (w / h) of the cropped content, for sane sprite sizing. */
  aspect: number;
  /** Fraction of pixels that survived (0..1). Used to detect "all gone". */
  coverage: number;
}

const median = (values: number[]): number => {
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
};

/** Estimate the background color from the 1px border ring of the image. */
function sampleBackgroundColor(data: Uint8ClampedArray, width: number, height: number) {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const sample = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    rs.push(data[i]);
    gs.push(data[i + 1]);
    bs.push(data[i + 2]);
  };
  for (let x = 0; x < width; x++) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    sample(0, y);
    sample(width - 1, y);
  }
  return { r: median(rs), g: median(gs), b: median(bs) };
}

/**
 * Remove the paper background.
 *
 * @param src        Source pixels (full photo).
 * @param tolerance  How far a pixel's color may be from the detected
 *                   background color (Euclidean RGB distance, ~10..120) and
 *                   still count as background. Higher = removes more.
 */
export function removeBackground(src: ImageData, tolerance = 48): CutoutResult {
  const { width, height, data } = src;
  const out = new Uint8ClampedArray(data); // copy; we only edit alpha
  const n = width * height;

  const bg = sampleBackgroundColor(data, width, height);
  const tol2 = tolerance * tolerance;

  // A pixel matches the background if it is close to the sampled bg color.
  const isBg = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const dr = data[i] - bg.r;
    const dg = data[i + 1] - bg.g;
    const db = data[i + 2] - bg.b;
    isBg[p] = dr * dr + dg * dg + db * db <= tol2 ? 1 : 0;
  }

  // Flood fill from every border pixel; only border-connected matches are
  // background. Iterative stack to avoid recursion limits on big photos.
  const bgMask = new Uint8Array(n);
  const stack: number[] = [];
  const pushIfBg = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const p = y * width + x;
    if (isBg[p] && !bgMask[p]) {
      bgMask[p] = 1;
      stack.push(p);
    }
  };
  for (let x = 0; x < width; x++) {
    pushIfBg(x, 0);
    pushIfBg(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    pushIfBg(0, y);
    pushIfBg(width - 1, y);
  }
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % width;
    const y = (p / width) | 0;
    pushIfBg(x - 1, y);
    pushIfBg(x + 1, y);
    pushIfBg(x, y - 1);
    pushIfBg(x, y + 1);
  }

  // Apply transparency + track content bounding box.
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let kept = 0;
  for (let p = 0; p < n; p++) {
    if (bgMask[p]) {
      out[p * 4 + 3] = 0;
    } else {
      kept++;
      const x = p % width;
      const y = (p / width) | 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }

  const coverage = kept / n;

  // Nothing survived (background filled the frame): caller falls back.
  if (maxX < minX || maxY < minY) {
    return { image: new ImageData(out, width, height), aspect: width / height, coverage };
  }

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const cropped = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const s = ((y + minY) * width + (x + minX)) * 4;
      const d = (y * cw + x) * 4;
      cropped[d] = out[s];
      cropped[d + 1] = out[s + 1];
      cropped[d + 2] = out[s + 2];
      cropped[d + 3] = out[s + 3];
    }
  }

  return { image: new ImageData(cropped, cw, ch), aspect: cw / ch, coverage };
}
