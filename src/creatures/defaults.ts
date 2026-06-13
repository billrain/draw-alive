/**
 * The resident starter creatures every tank begins with, so the sea is
 * never empty before the first drawing arrives. Bundled transparent PNGs
 * (baked with the project's own sketch → Qwen photo-style → cutout
 * pipeline), served from public/creatures/ — they work without an API key.
 *
 * `faceSign` is the way the artwork naturally points (+1 right, -1 left) so
 * the creature swims head-first instead of backwards.
 * Relative URLs so they resolve under any deploy base (GitHub Pages etc.).
 */
export interface DefaultCreature {
  url: string;
  faceSign: 1 | -1;
}

export const DEFAULT_CREATURES: DefaultCreature[] = [
  { url: "creatures/clownfish.png", faceSign: -1 }, // head points left
  { url: "creatures/turtle.png", faceSign: 1 }, // head points right
  { url: "creatures/lobster.png", faceSign: -1 }, // claws/head point left
];
