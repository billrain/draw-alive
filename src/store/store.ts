import type { MotionConfig } from "../creatures/creature";

/**
 * A creature serialized for localStorage. The drawing itself is a
 * transparent PNG data URL; motion numbers are kept so a restored
 * creature swims the same way it did before the refresh.
 */
export interface StoredCreature extends MotionConfig {
  dataUrl: string;
  size: number;
  /** AI-detected facing (+1 right, -1 left); absent = default right. */
  faceSign?: 1 | -1;
}

const KEY = "draw-alive:creatures:v1";

/** Keep the most recent N to bound localStorage size and render load.
 *  Kept modest because AI-beautified PNGs are large even after downscaling. */
const MAX_STORED = 24;

export function loadCreatures(): StoredCreature[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredCreature[]) : [];
  } catch {
    // Corrupt or unavailable storage should never break the experience.
    return [];
  }
}

export function saveCreatures(list: StoredCreature[]): void {
  try {
    const trimmed = list.slice(-MAX_STORED);
    localStorage.setItem(KEY, JSON.stringify(trimmed));
  } catch {
    // Quota exceeded (too many big PNGs): drop the oldest half and retry once.
    try {
      localStorage.setItem(KEY, JSON.stringify(list.slice(-Math.floor(MAX_STORED / 2))));
    } catch {
      /* give up silently; in-memory creatures keep swimming */
    }
  }
}

export function clearCreatures(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
