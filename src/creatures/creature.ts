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
  /**
   * Which way the artwork naturally faces: +1 if the head/front points
   * right in the source image, -1 if it points left. The sprite is flipped
   * relative to this so the creature always swims head-first. Defaults to
   * +1 (assume the drawing faces right) for user uploads, whose orientation
   * we can't know.
   */
  faceSign?: 1 | -1;
}

/** How long a startle dart lasts before normal cruising resumes, seconds. */
const DART_DURATION = 0.65;
/** Extra cruise-speed multiplier at the instant of the tap (decays to 0). */
const DART_SPEED_MULTIPLIER = 3.4;
/** Fraction of cruise speed used for the vertical escape component. */
const DART_VERTICAL_FACTOR = 0.55;

/**
 * One drawing brought to life. Owns a Pixi Sprite and advances its own
 * procedural motion every frame. Self-contained: give it a texture and
 * motion numbers, call update(dt) each frame.
 */
export class Creature {
  readonly sprite: Sprite;

  private readonly cfg: MotionConfig;
  private readonly faceSign: 1 | -1;
  private readonly baseScaleX: number;
  private readonly baseScaleY: number;
  private readonly phase = Math.random() * Math.PI * 2;

  private t = 0;
  private dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
  private baseY: number;
  /** Slow vertical drift target, re-rolled when reached. */
  private driftY: number;
  private dartTime = 0;
  private dartVy = 0;
  private lastBounds: Bounds = { width: 0, height: 0 };

  constructor(init: CreatureInit) {
    const { texture, x, y, size, faceSign = 1, ...cfg } = init;
    this.cfg = cfg;
    this.faceSign = faceSign;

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

  /** True when stage point (x, y) falls within the sprite's on-screen box. */
  containsPoint(x: number, y: number): boolean {
    const b = this.sprite.getBounds();
    return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
  }

  /**
   * Startle the creature away from a tap at (awayFromX, awayFromY). The
   * burst is bounded: repeated taps only restart the timer, and the creature
   * stays inside the same screen/swim bounds.
   */
  dart(awayFromX: number, awayFromY: number): void {
    const s = this.sprite;
    const dx = s.x - awayFromX;
    const dy = s.y - awayFromY;
    // Escape horizontally away from the tap; if tapped dead-center (within
    // a small deadzone), keep swimming the way it already was so repeated
    // taps on the body don't flip-flop the creature in place.
    const deadzone = Math.max(2, (s.width || 40) * 0.06);
    let dir: 1 | -1 = dx > deadzone ? 1 : dx < -deadzone ? -1 : this.dir;

    // Near an edge, never aim into the wall: bounce inward instead so the
    // creature can't stick or jitter against the border while darting.
    const b = this.lastBounds;
    if (b.width > 0) {
      const margin = Math.min((s.width || 40) * 0.5 + 12, b.width * 0.5);
      if ((s.x <= margin && dir < 0) || (s.x >= b.width - margin && dir > 0)) {
        dir = (-dir) as 1 | -1;
      }
    }
    this.dir = dir;

    const dist = Math.hypot(dx, dy) || 1;
    const maxVert = this.cfg.speed * DART_VERTICAL_FACTOR;
    this.dartVy = Math.max(-maxVert, Math.min(maxVert, (dy / dist) * maxVert));
    this.dartTime = DART_DURATION;
  }

  update(dt: number, bounds: Bounds): void {
    this.t += dt;
    this.lastBounds = bounds;
    const s = this.sprite;

    // A startle dart is a short decaying speed burst; once its timer runs out
    // the creature is back to ordinary cruising with no residual velocity.
    let speed = this.cfg.speed;
    let dartScale = 1;
    if (this.dartTime > 0) {
      this.dartTime = Math.max(0, this.dartTime - dt);
      const remaining = this.dartTime / DART_DURATION;
      dartScale = 1 + DART_SPEED_MULTIPLIER * remaining;
      speed *= dartScale;
    } else {
      this.dartVy = 0;
    }

    // Horizontal cruise (or dart), bounce off the side walls with a margin.
    const margin = Math.min((s.width || 40) * 0.5 + 12, bounds.width * 0.5);
    s.x += this.dir * speed * dt;
    if (s.x < margin) {
      s.x = margin;
      this.dir = 1;
    }
    if (s.x > bounds.width - margin) {
      s.x = bounds.width - margin;
      this.dir = -1;
    }

    // The illustrated cavern is intentionally dense around its edges;
    // creatures wander through the bright central opening instead.
    const top = bounds.height * 0.14;
    const bottom = bounds.height * 0.78;
    if (this.dartTime > 0 && this.dartVy !== 0) {
      this.baseY += this.dartVy * dartScale * dt;
      this.baseY = Math.max(top, Math.min(bottom, this.baseY));
    } else if (this.dartTime <= 0) {
      // Slow vertical drift toward a wandering target, plus a gentle bob.
      if (Math.abs(this.baseY - this.driftY) < 2) {
        this.driftY = top + Math.random() * (bottom - top);
      }
      this.baseY += (this.driftY - this.baseY) * Math.min(1, dt * 0.2);
    }
    s.y = this.baseY + Math.sin(this.t * this.cfg.bobFrequency + this.phase) * this.cfg.bobAmplitude;

    // Body wiggle (skew) + tiny heading tilt + breathing scale.
    const wiggle = Math.sin(this.t * this.cfg.wobbleFrequency + this.phase) * this.cfg.wobble;
    s.skew.x = wiggle;
    s.rotation = this.dir === 1 ? wiggle * 0.4 : -wiggle * 0.4;

    const breathe = 1 + Math.sin(this.t * 0.9 + this.phase) * 0.03;
    // Flip so the artwork's front faces the travel direction. faceSign
    // accounts for sprites drawn facing left in the first place.
    s.scale.x = this.dir * this.faceSign * this.baseScaleX * breathe;
    s.scale.y = this.baseScaleY * breathe;
  }

  destroy(): void {
    this.sprite.destroy();
  }
}
