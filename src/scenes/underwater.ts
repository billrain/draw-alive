import { Container, Graphics, Sprite, Texture, type Application } from "pixi.js";
import type { Bounds, MotionConfig } from "../creatures/creature";
import type { Scene } from "./scene";

interface Bubble {
  g: Graphics;
  speed: number; // px/sec upward
  swayPhase: number;
  swayAmp: number;
  r: number;
}

interface Ray {
  s: Sprite;
  xFrac: number;
  baseAlpha: number;
  phase: number;
}

interface Weed {
  g: Graphics;
  xFrac: number;
  heightFrac: number;
  segments: number;
  phase: number;
  speed: number;
  width: number;
  color: number;
  alpha: number;
  baseX: number;
  baseY: number;
  maxH: number;
}

interface Mote {
  g: Graphics;
  vx: number;
  phase: number;
}

const BUBBLE_COUNT = 56;
const RAY_COUNT = 5;
const WEED_COUNT = 14;
const FG_WEED_COUNT = 6;
const MOTE_COUNT = 36;

const WEED_COLORS = [0x1e6b4f, 0x2a8563, 0x17574a, 0x35936b];
/** Foreground strands are darker — closer to the glass, in shadow. */
const FG_WEED_COLORS = [0x0f4a3a, 0x123f33, 0x1a5c47];

/** Build a vertical water gradient as a 1x256 texture, stretched to fill. */
function makeGradientTexture(): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "#54cdec"); // sunlit surface
  grad.addColorStop(0.35, "#1e86b8");
  grad.addColorStop(0.7, "#0b4a78");
  grad.addColorStop(1, "#021c30"); // deep water
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1, 256);
  return Texture.from(canvas);
}

/** Tall soft beam fading downward, for god rays from the surface. */
function makeRayTexture(): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, "rgba(200,240,255,0.85)");
  grad.addColorStop(0.6, "rgba(200,240,255,0.25)");
  grad.addColorStop(1, "rgba(200,240,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 512);
  return Texture.from(canvas);
}

/** Darkened edges so the tank feels deep and framed. */
function makeVignetteTexture(): Texture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.3, size / 2, size / 2, size * 0.72);
  grad.addColorStop(0, "rgba(2,12,28,0)");
  grad.addColorStop(1, "rgba(2,12,28,0.5)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return Texture.from(canvas);
}

export class UnderwaterScene implements Scene {
  readonly id = "underwater";

  // Sea-flavored prompts for the three beautify styles. "refine" must never
  // say "transform into a sea creature" — that invites redrawing a different
  // animal, and the child must recognize their own drawing when it swims.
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

  private readonly bg = new Sprite(makeGradientTexture());
  private readonly rays: Ray[] = [];
  private readonly caustics = new Container();
  private readonly lights: Sprite[] = [];
  private readonly seabedFar = new Graphics();
  private readonly corals = new Graphics();
  private readonly seabedNear = new Graphics();
  private readonly surface = new Graphics();
  private readonly weedLayer = new Container();
  private readonly weeds: Weed[] = [];
  private readonly fgWeedLayer = new Container();
  private readonly fgWeeds: Weed[] = [];
  private readonly moteLayer = new Container();
  private readonly motes: Mote[] = [];
  private readonly bubbleLayer = new Container();
  private readonly bubbles: Bubble[] = [];
  private readonly vignette = new Sprite(makeVignetteTexture());

  private t = 0;

  mount(app: Application, background: Container): void {
    this.bg.anchor.set(0);
    background.addChild(this.bg);

    // God rays slanting down from the surface.
    const rayTexture = makeRayTexture();
    const rayLayer = new Container();
    for (let i = 0; i < RAY_COUNT; i++) {
      const s = new Sprite(rayTexture);
      s.anchor.set(0.5, 0);
      s.blendMode = "add";
      s.rotation = (Math.random() - 0.5) * 0.3;
      const ray: Ray = {
        s,
        xFrac: 0.1 + (i / RAY_COUNT) * 0.8 + Math.random() * 0.08,
        baseAlpha: 0.05 + Math.random() * 0.06,
        phase: Math.random() * Math.PI * 2,
      };
      s.alpha = ray.baseAlpha;
      this.rays.push(ray);
      rayLayer.addChild(s);
    }
    background.addChild(rayLayer);

    // Soft caustic light blobs drifting near the surface.
    for (let i = 0; i < 4; i++) {
      const light = new Sprite(this.makeLightTexture());
      light.anchor.set(0.5);
      light.alpha = 0.12;
      light.blendMode = "add";
      this.lights.push(light);
      this.caustics.addChild(light);
    }
    background.addChild(this.caustics);

    // Wavy light band hugging the top: the water surface seen from below.
    background.addChild(this.surface);

    // Seabed silhouettes, corals, swaying weeds.
    background.addChild(this.seabedFar);
    background.addChild(this.corals);
    background.addChild(this.seabedNear);

    for (let i = 0; i < WEED_COUNT; i++) {
      this.weeds.push(
        this.makeWeed(this.weedLayer, {
          xFrac: 0.03 + Math.random() * 0.94,
          heightFrac: 0.14 + Math.random() * 0.18,
          width: 5 + Math.random() * 4,
          color: WEED_COLORS[i % WEED_COLORS.length],
          alpha: 0.85,
        }),
      );
    }
    background.addChild(this.weedLayer);

    // Drifting plankton motes for water density.
    for (let i = 0; i < MOTE_COUNT; i++) {
      const r = 0.8 + Math.random() * 1.6;
      const g = new Graphics().circle(0, 0, r).fill({ color: 0xcfeaff, alpha: 0.14 });
      this.motes.push({ g, vx: (Math.random() - 0.3) * 8, phase: Math.random() * Math.PI * 2 });
      this.moteLayer.addChild(g);
    }
    background.addChild(this.moteLayer);

    for (let i = 0; i < BUBBLE_COUNT; i++) {
      const r = 1.5 + Math.random() * 4;
      const g = new Graphics().circle(0, 0, r).fill({ color: 0xffffff, alpha: 0.25 });
      const bubble: Bubble = {
        g,
        r,
        speed: 20 + Math.random() * 50,
        swayPhase: Math.random() * Math.PI * 2,
        swayAmp: 6 + Math.random() * 14,
      };
      this.bubbles.push(bubble);
      this.bubbleLayer.addChild(g);
    }
    background.addChild(this.bubbleLayer);

    // Foreground weeds sit on the stage itself, ABOVE the creature layer:
    // fish swim behind them, which sells the depth of the tank. Sparse and
    // mostly near the edges so drawings are never really hidden.
    for (let i = 0; i < FG_WEED_COUNT; i++) {
      const nearEdge = Math.random() < 0.7;
      this.fgWeeds.push(
        this.makeWeed(this.fgWeedLayer, {
          xFrac: nearEdge
            ? Math.random() < 0.5
              ? Math.random() * 0.18
              : 0.82 + Math.random() * 0.18
            : 0.35 + Math.random() * 0.3,
          heightFrac: 0.16 + Math.random() * 0.16,
          width: 9 + Math.random() * 6,
          color: FG_WEED_COLORS[i % FG_WEED_COLORS.length],
          alpha: 0.95,
        }),
      );
    }
    app.stage.addChild(this.fgWeedLayer);

    // Vignette goes on the stage itself so it frames the creatures too.
    this.vignette.alpha = 0.9;
    app.stage.addChild(this.vignette);
  }

  private makeWeed(
    layer: Container,
    opts: { xFrac: number; heightFrac: number; width: number; color: number; alpha: number },
  ): Weed {
    const g = new Graphics();
    layer.addChild(g);
    return {
      g,
      ...opts,
      segments: 7,
      phase: Math.random() * Math.PI * 2,
      speed: 0.7 + Math.random() * 0.9,
      baseX: 0,
      baseY: 0,
      maxH: 0,
    };
  }

  /** Redraw one strand, tip swaying more than the root. */
  private animateWeed(weed: Weed, t: number): void {
    const g = weed.g;
    g.clear();
    g.moveTo(weed.baseX, weed.baseY);
    for (let i = 1; i <= weed.segments; i++) {
      const prog = i / weed.segments;
      const sway =
        Math.sin(t * weed.speed + weed.phase + i * 0.7) * weed.maxH * 0.09 * prog * prog;
      g.lineTo(weed.baseX + sway, weed.baseY - weed.maxH * prog);
    }
    g.stroke({
      width: weed.width,
      color: weed.color,
      alpha: weed.alpha,
      cap: "round",
      join: "round",
    });
  }

  private makeLightTexture(): Texture {
    const size = 512;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(180,235,255,1)");
    grad.addColorStop(1, "rgba(180,235,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    return Texture.from(canvas);
  }

  /** Rolling silhouette hills + scattered stones + simple fan corals. */
  private drawSeabed(b: Bounds): void {
    const { width: w, height: h } = b;

    const hills = (g: Graphics, baseline: number, amp: number, color: number) => {
      g.clear();
      g.moveTo(0, h);
      g.lineTo(0, baseline);
      const bumps = 5;
      for (let i = 0; i < bumps; i++) {
        const x0 = (w / bumps) * i;
        const x1 = (w / bumps) * (i + 1);
        // Deterministic-ish variation so resize doesn't jitter wildly.
        const lift = amp * (0.4 + 0.6 * Math.abs(Math.sin(i * 2.7 + baseline)));
        g.quadraticCurveTo((x0 + x1) / 2, baseline - lift, x1, baseline + amp * 0.15);
      }
      g.lineTo(w, h);
      g.closePath();
      g.fill({ color });
    };

    hills(this.seabedFar, h * 0.92, h * 0.05, 0x0a2940);
    hills(this.seabedNear, h * 0.965, h * 0.035, 0x123a55);

    // Stones along the near bed.
    for (let i = 0; i < 6; i++) {
      const sx = w * (0.08 + i * 0.16 + 0.04 * Math.sin(i * 5));
      const sr = 6 + (i % 3) * 5;
      this.seabedNear.ellipse(sx, h * 0.985, sr * 1.6, sr).fill({ color: 0x0c2c44 });
    }

    // Fan corals: radiating strokes from a few base points.
    this.corals.clear();
    const bases = [
      { x: w * 0.16, color: 0x7a3258 },
      { x: w * 0.52, color: 0x1f6f6a },
      { x: w * 0.84, color: 0x6e3a6b },
    ];
    for (const { x: bx, color } of bases) {
      const by = h * 0.955;
      for (let k = 0; k < 6; k++) {
        const angle = -2.6 + k * 0.38;
        const len = 22 + (k % 3) * 12 + h * 0.015;
        this.corals
          .moveTo(bx, by)
          .quadraticCurveTo(
            bx + Math.cos(angle) * len * 0.5,
            by + Math.sin(angle) * len * 0.7,
            bx + Math.cos(angle) * len,
            by + Math.sin(angle) * len,
          )
          .stroke({ width: 5, color, alpha: 0.9, cap: "round" });
      }
    }
  }

  resize(bounds: Bounds): void {
    const { width: w, height: h } = bounds;
    this.bg.width = w;
    this.bg.height = h;

    for (const ray of this.rays) {
      ray.s.x = w * ray.xFrac;
      ray.s.y = -10;
      ray.s.width = w * 0.05 + 30;
      ray.s.height = h * 0.85;
    }

    this.lights.forEach((light, i) => {
      light.width = light.height = w * (0.5 + i * 0.15);
      light.y = h * 0.15;
    });

    this.drawSeabed(bounds);

    for (const weed of this.weeds) {
      weed.baseX = w * weed.xFrac;
      weed.baseY = h * 0.995;
      weed.maxH = h * weed.heightFrac;
    }
    for (const weed of this.fgWeeds) {
      weed.baseX = w * weed.xFrac;
      weed.baseY = h * 1.01; // rooted just below the frame edge
      weed.maxH = h * weed.heightFrac;
    }

    for (const m of this.motes) {
      if (m.g.x === 0 && m.g.y === 0) {
        m.g.x = Math.random() * w;
        m.g.y = Math.random() * h;
      }
    }

    for (const b of this.bubbles) {
      if (b.g.x === 0 && b.g.y === 0) {
        b.g.x = Math.random() * w;
        b.g.y = Math.random() * h;
      }
    }

    this.vignette.width = w;
    this.vignette.height = h;
  }

  update(dt: number, bounds: Bounds): void {
    this.t += dt;
    const { width: w, height: h } = bounds;
    const t = this.t;

    // God rays breathe and sway slowly.
    for (const ray of this.rays) {
      ray.s.alpha = ray.baseAlpha * (0.65 + 0.35 * Math.sin(t * 0.3 + ray.phase));
      ray.s.x = w * (ray.xFrac + 0.012 * Math.sin(t * 0.11 + ray.phase));
      ray.s.rotation += Math.sin(t * 0.07 + ray.phase) * 0.0002;
    }

    // Caustic blobs drift side to side.
    this.lights.forEach((light, i) => {
      const lt = t * (0.05 + i * 0.02) + i;
      light.x = w * (0.5 + 0.4 * Math.sin(lt));
      light.alpha = 0.08 + 0.05 * (0.5 + 0.5 * Math.sin(lt * 1.7));
    });

    // Water surface seen from below: a translucent band whose lower edge
    // ripples with two interfering sine waves, plus a shimmer line.
    const s = this.surface;
    s.clear();
    const step = 24;
    s.moveTo(0, 0);
    for (let px = 0; px <= w + step; px += step) {
      const y = 10 + 4 * Math.sin(px * 0.015 + t * 1.3) + 2.5 * Math.sin(px * 0.033 - t * 0.7);
      s.lineTo(px, y);
    }
    s.lineTo(w + step, 0);
    s.closePath();
    s.fill({ color: 0xbfeaff, alpha: 0.1 });
    let first = true;
    for (let px = 0; px <= w + step; px += step) {
      const y = 16 + 4 * Math.sin(px * 0.015 + t * 1.3) + 2.5 * Math.sin(px * 0.033 - t * 0.7);
      if (first) {
        s.moveTo(px, y);
        first = false;
      } else {
        s.lineTo(px, y);
      }
    }
    s.stroke({ width: 2, color: 0xe2f7ff, alpha: 0.28 });

    // Seaweed sways, both layers.
    for (const weed of this.weeds) this.animateWeed(weed, t);
    for (const weed of this.fgWeeds) this.animateWeed(weed, t);

    // Plankton drifts sideways with a slight vertical wave; wraps around.
    for (const m of this.motes) {
      m.g.x += m.vx * dt;
      m.g.y += Math.sin(t * 0.6 + m.phase) * 3 * dt;
      if (m.g.x < -4) m.g.x = w + 4;
      if (m.g.x > w + 4) m.g.x = -4;
      if (m.g.y < -4) m.g.y = h + 4;
      if (m.g.y > h + 4) m.g.y = -4;
    }

    // Bubbles rise and sway; recycle from the bottom when off the top.
    for (const b of this.bubbles) {
      b.g.y -= b.speed * dt;
      b.swayPhase += dt;
      b.g.x += Math.sin(b.swayPhase) * b.swayAmp * dt;
      if (b.g.y < -b.r) {
        b.g.y = h + b.r;
        b.g.x = Math.random() * w;
      }
    }
  }

  motionFor(bounds: Bounds): MotionConfig & { size: number } {
    const base = Math.min(bounds.width, bounds.height);
    return {
      size: base * (0.1 + Math.random() * 0.08),
      speed: 30 + Math.random() * 45,
      bobAmplitude: 8 + Math.random() * 14,
      bobFrequency: 0.6 + Math.random() * 0.8,
      wobble: 0.08 + Math.random() * 0.1,
      wobbleFrequency: 3 + Math.random() * 3,
    };
  }
}
