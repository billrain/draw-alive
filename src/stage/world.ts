import { Application, Assets, Container, type Texture } from "pixi.js";
import { DEFAULT_STYLE_PROMPTS, type BeautifyStyle } from "../ai/styles";
import { Creature, type Bounds, type MotionConfig } from "../creatures/creature";
import { DEFAULT_CREATURES } from "../creatures/defaults";
import type { Scene } from "../scenes/scene";
import {
  clearCreatures,
  loadCreatures,
  saveCreatures,
  type StoredCreature,
} from "../store/store";
import { dataURLToTexture } from "./texture";

/** Hard cap on live creatures so the page stays at 60fps. */
const MAX_LIVE = 80;

export interface SpawnSpec extends MotionConfig {
  texture: Texture;
  dataUrl: string;
  size: number;
  /** Natural facing of the artwork (+1 right, -1 left); defaults to +1. */
  faceSign?: 1 | -1;
}

interface Entry {
  creature: Creature;
  /** Present only for user drawings — resident defaults aren't persisted. */
  record?: StoredCreature;
}

/**
 * The running world: a Pixi application with a background layer (owned by
 * the active scene) and a creature layer. Drives one ticker loop that
 * advances the scene and every creature. User drawings are mirrored into
 * localStorage so a refresh brings them back; the resident starter trio
 * (bundled assets) is spawned on every load and after every clear, so the
 * tank is never empty.
 */
export class World {
  private readonly app = new Application();
  private readonly background = new Container();
  private readonly creatureLayer = new Container();
  private readonly entries: Entry[] = [];
  private readonly records: StoredCreature[] = [];
  /** Bumped on clear() so in-flight restore/spawnDefaults stop adding. */
  private generation = 0;

  /** Notified with (total, userDrawn) whenever the population changes. */
  onCountChange?: (total: number, userDrawn: number) => void;

  constructor(private readonly scene: Scene) {}

  async init(canvas: HTMLCanvasElement): Promise<void> {
    await this.app.init({
      canvas,
      resizeTo: window,
      antialias: true,
      // Transparent so the Three.js reef canvas (or the scene's own 2D
      // fallback artwork) shows through underneath.
      backgroundAlpha: 0,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });

    this.app.stage.addChild(this.background);
    this.app.stage.addChild(this.creatureLayer);

    this.scene.mount(this.app, this.background);
    this.scene.resize(this.bounds());
    this.app.renderer.on("resize", () => this.scene.resize(this.bounds()));

    this.app.ticker.add((ticker) => {
      const dt = Math.min(ticker.deltaMS / 1000, 0.05); // clamp tab-switch jumps
      const b = this.bounds();
      this.scene.update(dt, b);
      for (const e of this.entries) e.creature.update(dt, b);
    });

    await this.spawnDefaults();
    await this.restore();
  }

  private bounds(): Bounds {
    return { width: this.app.screen.width, height: this.app.screen.height };
  }

  private notify(): void {
    this.onCountChange?.(this.entries.length, this.records.length);
  }

  /** Prompt for a beautify style: scene-flavored if available, else generic. */
  promptFor(style: BeautifyStyle): string {
    return this.scene.aiPrompts?.[style] ?? DEFAULT_STYLE_PROMPTS[style];
  }

  /** Build the per-creature spawn spec (size + motion) from the scene. */
  motionFor(): MotionConfig & { size: number } {
    return this.scene.motionFor(this.bounds());
  }

  /** Logical stage size in CSS pixels (creatures live in these coordinates). */
  get size(): Bounds {
    return this.bounds();
  }

  /**
   * Startle the topmost creature under stage point (x, y). Taps on empty
   * water do nothing. Returns true when a creature was hit.
   */
  tapAt(x: number, y: number): boolean {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const creature = this.entries[i].creature;
      if (creature.containsPoint(x, y)) {
        creature.dart(x, y);
        return true;
      }
    }
    return false;
  }

  /** Add a user drawing: spawn it and persist it. */
  add(spec: SpawnSpec): void {
    const { texture: _t, ...record } = spec;
    void _t;
    this.records.push(record);
    saveCreatures(this.records);
    this.spawn(spec, record);
  }

  /** Put a creature into the tank; recycle the oldest if over cap. */
  private spawn(
    spec: Omit<SpawnSpec, "dataUrl"> & { dataUrl?: string },
    record?: StoredCreature,
  ): void {
    const b = this.bounds();
    // Keep both newly added and restored drawings inside the cavern's open
    // center. Older localStorage records may carry the previous scene's much
    // larger size, so clamp them when spawning without rewriting user data.
    const size = Math.min(spec.size, Math.min(b.width, b.height) * 0.14);
    const creature = new Creature({
      texture: spec.texture,
      x: size + Math.random() * Math.max(1, b.width - size * 2),
      y: b.height * (0.18 + Math.random() * 0.58),
      size,
      speed: spec.speed,
      bobAmplitude: spec.bobAmplitude,
      bobFrequency: spec.bobFrequency,
      wobble: spec.wobble,
      wobbleFrequency: spec.wobbleFrequency,
      faceSign: spec.faceSign,
    });
    this.entries.push({ creature, record });
    this.creatureLayer.addChild(creature.sprite);

    while (this.entries.length > MAX_LIVE) {
      const old = this.entries.shift()!;
      old.creature.destroy();
      if (old.record) {
        const i = this.records.indexOf(old.record);
        if (i >= 0) {
          this.records.splice(i, 1);
          saveCreatures(this.records);
        }
      }
    }

    this.notify();
  }

  clear(): void {
    this.generation++; // cancel any in-flight restore/spawnDefaults
    for (const e of this.entries) e.creature.destroy();
    this.entries.length = 0;
    this.records.length = 0;
    clearCreatures();
    this.notify();
    // A cleared tank resets to the resident starter trio.
    void this.spawnDefaults();
  }

  /** Spawn the bundled resident creatures (clownfish, turtle, lobster…). */
  private async spawnDefaults(): Promise<void> {
    const generation = this.generation;
    for (const { url, faceSign } of DEFAULT_CREATURES) {
      try {
        const texture = await Assets.load<Texture>(url);
        if (generation !== this.generation) return;
        this.spawn({ texture, faceSign, ...this.motionFor() });
      } catch {
        /* a missing asset must never break the tank */
      }
    }
  }

  /** Bring stored user drawings back to life on page load. */
  private async restore(): Promise<void> {
    const stored = loadCreatures();
    const generation = this.generation;
    for (const rec of stored) {
      try {
        const texture = await dataURLToTexture(rec.dataUrl);
        if (generation !== this.generation) return; // cleared mid-restore
        this.records.push(rec);
        this.spawn({ ...rec, texture }, rec);
      } catch {
        /* skip a single unreadable record */
      }
    }
    this.notify();
  }
}
