import { Sprite, type Texture } from "pixi.js";

export interface Bounds {
  width: number;
  height: number;
}

/**
 * Motion parameters a scene assigns to a creature. Different scenes can
 * make the same drawing behave differently (swim vs. drift vs. fly) just
 * by handing over different numbers.
 */
export interface MotionConfig {
  /** Base horizontal cruise speed, px/sec. */
  speed: number;
  /** Vertical bob amplitude, px. */
  bobAmplitude: number;
  /** Vertical bob frequency, rad/sec. */
  bobFrequency: number;
  /** Body skew amplitude, radians (the "swimming wiggle"). */
  wobble: number;
  /** Tail/body wiggle frequency, rad/sec. */
  wobbleFrequency: number;
}

export interface CreatureInit extends MotionConfig {
  texture: Texture;
  /** Spawn center, px. */
  x: number;
  y: number;
  /** Target longest-edge size on screen, px. */
  size: number;
}

/**
 * One drawing brought to life. Owns a Pixi Sprite and advances its own
 * procedural motion every frame. Self-contained: give it a texture and
 * motion numbers, call update(dt) each frame.
 */
export class Creature {
  readonly sprite: Sprite;

  private readonly cfg: MotionConfig;
  private readonly baseScaleX: number;
  private readonly baseScaleY: number;
  private readonly phase = Math.random() * Math.PI * 2;

  private t = 0;
  private dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
  private baseY: number;
  /** Slow vertical drift target, re-rolled when reached. */
  private driftY: number;

  constructor(init: CreatureInit) {
    const { texture, x, y, size, ...cfg } = init;
    this.cfg = cfg;

    const longest = Math.max(texture.width, texture.height) || 1;
    const target = size / longest;
    this.baseScaleX = target;
    this.baseScaleY = target;

    const sprite = new Sprite(texture);
    sprite.anchor.set(0.5);
    sprite.position.set(x, y);
    this.sprite = sprite;

    this.baseY = y;
    this.driftY = y;
  }

  update(dt: number, bounds: Bounds): void {
    this.t += dt;
    const s = this.sprite;

    // Horizontal cruise, bounce off the side walls with a margin.
    const margin = (s.width || 40) * 0.5 + 12;
    s.x += this.dir * this.cfg.speed * dt;
    if (s.x < margin) this.dir = 1;
    if (s.x > bounds.width - margin) this.dir = -1;

    // Slow vertical drift toward a wandering target, plus a gentle bob.
    if (Math.abs(this.baseY - this.driftY) < 2) {
      const top = bounds.height * 0.12;
      const bottom = bounds.height * 0.88;
      this.driftY = top + Math.random() * (bottom - top);
    }
    this.baseY += (this.driftY - this.baseY) * Math.min(1, dt * 0.2);
    s.y = this.baseY + Math.sin(this.t * this.cfg.bobFrequency + this.phase) * this.cfg.bobAmplitude;

    // Body wiggle (skew) + tiny heading tilt + breathing scale.
    const wiggle = Math.sin(this.t * this.cfg.wobbleFrequency + this.phase) * this.cfg.wobble;
    s.skew.x = wiggle;
    s.rotation = this.dir === 1 ? wiggle * 0.4 : -wiggle * 0.4;

    const breathe = 1 + Math.sin(this.t * 0.9 + this.phase) * 0.03;
    // Flip horizontally to face travel direction.
    s.scale.x = this.dir * this.baseScaleX * breathe;
    s.scale.y = this.baseScaleY * breathe;
  }

  destroy(): void {
    this.sprite.destroy();
  }
}
