import type { Application, Container } from "pixi.js";
import type { Bounds, MotionConfig } from "../creatures/creature";

/**
 * A Scene is a pluggable world theme. It owns the background and ambient
 * effects, and decides how a newly added drawing should move. Adding a
 * "sky" or "forest" theme later means writing one new file that
 * implements this interface — the core engine never changes.
 */
export interface Scene {
  readonly id: string;

  /**
   * Optional instruction for the AI beautify step, tuned to this theme
   * (e.g. "sea creature" underwater, "bird" in the sky). When omitted the
   * proxy uses a generic default.
   */
  readonly aiPrompt?: string;

  /** Build background + ambient layers into the provided container. */
  mount(app: Application, background: Container): void;

  /** Advance ambient effects (bubbles, light) by dt seconds. */
  update(dt: number, bounds: Bounds): void;

  /** Resize background/ambient layers to fill the stage. */
  resize(bounds: Bounds): void;

  /** Motion parameters + on-screen size for a creature spawned now. */
  motionFor(bounds: Bounds): MotionConfig & { size: number };
}
