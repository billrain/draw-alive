import type { Application, Container } from "pixi.js";
import type { BeautifyStyle } from "../ai/styles";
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
   * Optional theme-flavored prompts for the AI beautify styles (e.g. the
   * underwater scene words them around sea creatures). Any style not
   * provided here falls back to the generic DEFAULT_STYLE_PROMPTS.
   */
  readonly aiPrompts?: Partial<Record<BeautifyStyle, string>>;

  /** Build background + ambient layers into the provided container. */
  mount(app: Application, background: Container): void;

  /** Advance ambient effects (bubbles, light) by dt seconds. */
  update(dt: number, bounds: Bounds): void;

  /** Resize background/ambient layers to fill the stage. */
  resize(bounds: Bounds): void;

  /** Motion parameters + on-screen size for a creature spawned now. */
  motionFor(bounds: Bounds): MotionConfig & { size: number };
}
