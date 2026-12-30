import {
  Assets,
  Container,
  Graphics,
  RendererType,
  Sprite,
  Texture,
  type Application,
} from "pixi.js";
import type { Bounds, MotionConfig } from "../creatures/creature";
import type { Scene } from "./scene";
import { Terrain3D } from "./terrain3d";

interface Bubble {
  g: Graphics;
  speed: number;
  phase: number;
  sway: number;
  radius: number;
}

interface Mote {
  g: Graphics;
  vx: number;
  vy: number;
  phase: number;
}

interface Vine {
  g: Graphics;
  xFrac: number;
  heightFrac: number;
  phase: number;
  speed: number;
  width: number;
  color: number;
  alpha: number;
  baseX: number;
  baseY: number;
  maxH: number;
}

const BACKDROP_URL = "scenes/underwater-cavern-v2.webp";
const BUBBLE_COUNT = 48;
const MOTE_COUNT = 54;
const VINE_COLORS = [0x092f5b, 0x0d5370, 0x126b70, 0x183f68];

/** Colorful first-paint fallback while the illustrated WebP is loading. */
function makeFallbackTexture(): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const horizontal = ctx.createLinearGradient(0, 0, canvas.width, 0);
  horizontal.addColorStop(0, "#783b96");
  horizontal.addColorStop(0.25, "#df587d");
  horizontal.addColorStop(0.48, "#35bce0");
  horizontal.addColorStop(0.76, "#16a987");
  horizontal.addColorStop(1, "#bd873b");
  ctx.fillStyle = horizontal;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const depth = ctx.createLinearGradient(0, 0, 0, canvas.height);
  depth.addColorStop(0, "rgba(4,32,76,0.08)");
  depth.addColorStop(1, "rgba(1,22,52,0.62)");
  ctx.fillStyle = depth;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return Texture.from(canvas);
}

function makeGlowTexture(): Texture {
  const size = 384;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  gradient.addColorStop(0, "rgba(205,255,255,0.85)");
  gradient.addColorStop(0.35, "rgba(103,235,255,0.28)");
  gradient.addColorStop(1, "rgba(68,186,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return Texture.from(canvas);
}

function makeVignetteTexture(): Texture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.35,
    size / 2,
    size / 2,
    size * 0.72,
  );
  gradient.addColorStop(0, "rgba(3,18,48,0)");
  gradient.addColorStop(1, "rgba(3,12,38,0.58)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return Texture.from(canvas);
}

export class UnderwaterScene implements Scene {
  readonly id = "underwater";

  readonly aiPrompts = {
    refine:
      "Clean up and refine this child's drawing while preserving it exactly. " +
      "Keep the original outline, shapes, proportions, pose, colors and composition " +
      "unchanged — every element stays in the same position. Only smooth the existing " +
      "lines, even out the coloring, add gentle soft shading, and make the colors " +
      "slightly more vivid so it looks lively underwater. Keep the hand-drawn " +
      "children's picture-book charm. Plain solid white background. Do not redraw or " +
      "reinterpret it as a different creature, and do not add or remove any body " +
      "parts, objects, characters, or text.",
    storybook:
      "Redraw this child's drawing as a polished children's picture-book " +
      "illustration of a sea creature: clean smooth line art, soft cel shading, " +
      "vibrant underwater colors. Keep the same creature with the same shapes, " +
      "proportions, pose and color pattern as the original drawing. Plain solid " +
      "white background. Do not add any new objects, characters, or text.",
    photo:
      "Turn this child's drawing into a photorealistic real sea creature: keep " +
      "the species suggested by the drawing, and match its pose, orientation, " +
      "proportions and color pattern. Realistic glossy wet skin, scale and fin " +
      "textures with natural lighting. Plain solid pure white background, no " +
      "water, no other objects, no text.",
  };

  private readonly fallback = new Sprite(makeFallbackTexture());
  private readonly artwork = new Sprite(Texture.EMPTY);
  private readonly backdrop = new Container();
  private readonly glowLayer = new Container();
  private readonly glows: Sprite[] = [];
  private readonly moteLayer = new Container();
  private readonly motes: Mote[] = [];
  private readonly bubbleLayer = new Container();
  private readonly bubbles: Bubble[] = [];
  private readonly foreground = new Container();
  private readonly vines: Vine[] = [];
  private readonly vignette = new Sprite(makeVignetteTexture());

  private artworkReady = false;
  private artworkAlpha = 0;
  private artworkScale = 1;
  private pointerX = 0;
  private pointerY = 0;
  private parallaxX = 0;
  private parallaxY = 0;
  private lastBounds: Bounds = { width: 0, height: 0 };
  private terrain3d: Terrain3D | null = null;
  private terrainMix = 0;
  private terrainMixTarget = 0;
  private terrainGeneration = 0;
  private t = 0;

  mount(app: Application, background: Container): void {
    this.backdrop.addChild(this.fallback, this.artwork);
    background.addChild(this.backdrop);
    this.fallback.anchor.set(0);
    this.artwork.anchor.set(0.5);
    this.artwork.alpha = 0;

    const glowTexture = makeGlowTexture();
    // Pixi's CanvasRenderer (used when WebGL is unavailable) washes every
    // sprite out to a white silhouette when an additive-blended glow shares
    // the stage; skip additive blending there so creatures keep their colors.
    const supportsAdditiveBlend = app.renderer.type !== RendererType.CANVAS;
    for (let i = 0; i < 3; i++) {
      const glow = new Sprite(glowTexture);
      glow.anchor.set(0.5);
      if (supportsAdditiveBlend) glow.blendMode = "add";
      glow.alpha = 0.04 + i * 0.012;
      this.glows.push(glow);
      this.glowLayer.addChild(glow);
    }
    background.addChild(this.glowLayer);

    for (let i = 0; i < MOTE_COUNT; i++) {
      const radius = 0.7 + Math.random() * 1.8;
      const g = new Graphics().circle(0, 0, radius).fill({
        color: i % 5 === 0 ? 0xfff0a8 : 0xe0fbff,
        alpha: 0.12 + Math.random() * 0.18,
      });
      this.motes.push({
        g,
        vx: -2 + Math.random() * 7,
        vy: -1 + Math.random() * 2,
        phase: Math.random() * Math.PI * 2,
      });
      this.moteLayer.addChild(g);
    }
    background.addChild(this.moteLayer);

    for (let i = 0; i < BUBBLE_COUNT; i++) {
      const radius = 1.5 + Math.random() * 4.5;
      const g = new Graphics()
        .circle(0, 0, radius)
        .fill({ color: 0xdffbff, alpha: 0.06 })
        .stroke({ width: Math.max(0.7, radius * 0.16), color: 0xe8ffff, alpha: 0.25 });
      this.bubbles.push({
        g,
        radius,
        speed: 14 + Math.random() * 38,
        phase: Math.random() * Math.PI * 2,
        sway: 4 + Math.random() * 10,
      });
      this.bubbleLayer.addChild(g);
    }
    background.addChild(this.bubbleLayer);

    // A few illustrated foreground vines overlap creatures near the corners,
    // giving the flat artwork a convincing extra depth plane.
    const positions = [0.025, 0.095, 0.91, 0.975];
    positions.forEach((xFrac, index) => {
      const g = new Graphics();
      this.vines.push({
        g,
        xFrac,
        heightFrac: 0.2 + (index % 2) * 0.08,
        phase: index * 1.7,
        speed: 0.45 + index * 0.08,
        width: 5 + (index % 2) * 2,
        color: VINE_COLORS[index],
        alpha: 0.52,
        baseX: 0,
        baseY: 0,
        maxH: 0,
      });
      this.foreground.addChild(g);
    });
    app.stage.addChild(this.foreground);

    this.vignette.alpha = 0.38;
    app.stage.addChild(this.vignette);

    const updatePointer = (event: PointerEvent) => {
      const rect = app.canvas.getBoundingClientRect();
      this.pointerX = ((event.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2;
      this.pointerY = ((event.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2;
    };
    app.canvas.addEventListener("pointermove", updatePointer, { passive: true });
    app.canvas.addEventListener("pointerleave", () => {
      this.pointerX = 0;
      this.pointerY = 0;
    });

    void Assets.load<Texture>(BACKDROP_URL)
      .then((texture) => {
        this.artwork.texture = texture;
        this.artworkReady = true;
        this.resize(this.lastBounds);
      })
      .catch(() => {
        // The colorful fallback remains visible; decoration must never break the tank.
      });

    this.mountTerrain3d();
  }

  /**
   * Try the Three.js/Blender reef underneath the 2D layer.  Any failure simply
   * leaves the illustrated cavern in place; a runtime context loss fades back
   * and removes the canvas so the fallback path becomes permanent.
   */
  private mountTerrain3d(): void {
    const canvas3d = document.getElementById("stage3d") as HTMLCanvasElement | null;
    if (!canvas3d) return;
    const generation = this.terrainGeneration;
    void Terrain3D.create(canvas3d, () => {
      if (generation !== this.terrainGeneration) return;
      this.terrainGeneration++;
      this.terrain3d?.dispose();
      this.terrain3d = null;
      this.terrainMixTarget = 0;
      canvas3d.remove();
    }).then((terrain) => {
      if (generation !== this.terrainGeneration) {
        terrain?.dispose();
        return;
      }
      if (!terrain) {
        canvas3d.remove();
        return;
      }
      this.terrain3d = terrain;
      this.terrainMixTarget = 1;
    });
  }

  private drawVine(vine: Vine, t: number): void {
    const g = vine.g;
    const segments = 9;
    g.clear();
    g.moveTo(vine.baseX, vine.baseY);

    const points: Array<{ x: number; y: number }> = [];
    for (let i = 1; i <= segments; i++) {
      const progress = i / segments;
      const sway =
        Math.sin(t * vine.speed + vine.phase + i * 0.45) *
        vine.maxH *
        0.055 *
        progress *
        progress;
      const point = {
        x: vine.baseX + sway,
        y: vine.baseY - vine.maxH * progress,
      };
      points.push(point);
      g.lineTo(point.x, point.y);
    }
    g.stroke({ width: vine.width, color: vine.color, alpha: vine.alpha, cap: "round" });

    points.forEach((point, index) => {
      if (index < 2 || index % 2 !== 0) return;
      const side = index % 4 === 0 ? -1 : 1;
      const leafW = vine.width * 1.35;
      g.ellipse(point.x + side * leafW, point.y, leafW, leafW * 0.52).fill({
        color: vine.color,
        alpha: vine.alpha * 0.92,
      });
    });
  }

  resize(bounds: Bounds): void {
    this.lastBounds = bounds;
    const { width: w, height: h } = bounds;
    this.terrain3d?.resize(w, h);
    this.fallback.width = w;
    this.fallback.height = h;

    if (this.artworkReady) {
      const textureWidth = this.artwork.texture.width || 1;
      const textureHeight = this.artwork.texture.height || 1;
      this.artworkScale = Math.max(w / textureWidth, h / textureHeight) * 1.025;
      this.artwork.scale.set(this.artworkScale);
      this.artwork.position.set(w / 2, h / 2);
    }

    this.glows.forEach((glow, index) => {
      const diameter = Math.max(w, h) * (0.58 + index * 0.13);
      glow.width = glow.height = diameter;
      glow.position.set(w * (0.43 + index * 0.08), h * (0.38 + index * 0.08));
    });

    for (const mote of this.motes) {
      if (mote.g.x === 0 && mote.g.y === 0) {
        mote.g.position.set(Math.random() * w, Math.random() * h);
      }
    }
    for (const bubble of this.bubbles) {
      if (bubble.g.x === 0 && bubble.g.y === 0) {
        bubble.g.position.set(Math.random() * w, Math.random() * h);
      }
    }
    for (const vine of this.vines) {
      vine.baseX = w * vine.xFrac;
      vine.baseY = h * 1.015;
      vine.maxH = h * vine.heightFrac;
    }

    this.vignette.width = w;
    this.vignette.height = h;
  }

  update(dt: number, bounds: Bounds): void {
    this.t += dt;
    this.terrain3d?.update(dt);
    const { width: w, height: h } = bounds;

    if (this.artworkReady) {
      if (this.terrainMixTarget === 0) {
        this.artworkAlpha = Math.min(1, this.artworkAlpha + dt * 1.15);
      }
      const eased = 1 - Math.pow(1 - this.artworkAlpha, 3);
      this.artwork.alpha = eased;
      this.fallback.alpha = 1 - eased * 0.9;

      this.parallaxX += (this.pointerX * -8 - this.parallaxX) * Math.min(1, dt * 2.4);
      this.parallaxY += (this.pointerY * -5 - this.parallaxY) * Math.min(1, dt * 2.4);
      this.artwork.position.set(w / 2 + this.parallaxX, h / 2 + this.parallaxY);
      const breathe = this.artworkScale * (1 + Math.sin(this.t * 0.22) * 0.0025);
      this.artwork.scale.set(breathe);
    }

    // Crossfade between the 2D cavern art and the 3D reef.  Easing the mix
    // hides the moment the 3D canvas takes over (and the reverse on context loss).
    const mixDelta = this.terrainMixTarget - this.terrainMix;
    this.terrainMix += Math.sign(mixDelta) * Math.min(Math.abs(mixDelta), dt * 1.8);
    const easedMix = this.terrainMix * this.terrainMix * (3 - 2 * this.terrainMix);
    this.backdrop.alpha = 1 - easedMix;
    this.backdrop.visible = this.backdrop.alpha > 0.001;
    // The 2D corner vines belong to the illustrated scene; once the reef is
    // in place they read as stray wires, so let them recede with the backdrop.
    this.foreground.alpha = 1 - easedMix * 0.88;

    this.glows.forEach((glow, index) => {
      // A touch more bloom when the 3D reef is underneath: its flat water
      // dome benefits from the soft luminous patch the illustration already had.
      glow.alpha =
        (0.035 + 0.018 * (0.5 + 0.5 * Math.sin(this.t * 0.42 + index * 1.4))) *
        (1 + easedMix * 0.85);
      glow.x += Math.sin(this.t * 0.17 + index) * dt * 1.2;
    });

    for (const mote of this.motes) {
      mote.g.x += mote.vx * dt;
      mote.g.y += (mote.vy + Math.sin(this.t * 0.7 + mote.phase) * 2.2) * dt;
      if (mote.g.x < -4) mote.g.x = w + 4;
      if (mote.g.x > w + 4) mote.g.x = -4;
      if (mote.g.y < -4) mote.g.y = h + 4;
      if (mote.g.y > h + 4) mote.g.y = -4;
    }

    for (const bubble of this.bubbles) {
      bubble.phase += dt;
      bubble.g.y -= bubble.speed * dt;
      bubble.g.x += Math.sin(bubble.phase) * bubble.sway * dt;
      if (bubble.g.y < -bubble.radius) {
        bubble.g.y = h + bubble.radius;
        bubble.g.x = Math.random() * w;
      }
    }

    for (const vine of this.vines) this.drawVine(vine, this.t);
  }

  motionFor(bounds: Bounds): MotionConfig & { size: number } {
    const base = Math.min(bounds.width, bounds.height);
    return {
      size: base * (0.08 + Math.random() * 0.065),
      speed: 28 + Math.random() * 42,
      bobAmplitude: 7 + Math.random() * 12,
      bobFrequency: 0.55 + Math.random() * 0.75,
      wobble: 0.07 + Math.random() * 0.085,
      wobbleFrequency: 3 + Math.random() * 3,
    };
  }
}
