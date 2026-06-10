import { Application, Container, type Texture } from "pixi.js";
import { Creature, type Bounds, type MotionConfig } from "../creatures/creature";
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
}

/**
 * The running world: a Pixi application with a background layer (owned by
 * the active scene) and a creature layer. Drives one ticker loop that
 * advances the scene and every creature, and mirrors live creatures into
 * localStorage so a refresh brings them back.
 */
export class World {
  private readonly app = new Application();
  private readonly background = new Container();
  private readonly creatureLayer = new Container();
  private readonly creatures: Creature[] = [];
  private readonly records: StoredCreature[] = [];
  /** Bumped on clear() so an in-flight restore() knows to stop adding. */
  private generation = 0;

  /** Notified whenever the live creature count changes. */
  onCountChange?: (count: number) => void;

  constructor(private readonly scene: Scene) {}

  async init(canvas: HTMLCanvasElement): Promise<void> {
    await this.app.init({
      canvas,
      resizeTo: window,
      antialias: true,
      background: "#04243f",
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
      for (const c of this.creatures) c.update(dt, b);
    });

    await this.restore();
  }

  private bounds(): Bounds {
    return { width: this.app.screen.width, height: this.app.screen.height };
  }

  /** The active scene's AI beautify instruction, if it defines one. */
  get aiPrompt(): string | undefined {
    return this.scene.aiPrompt;
  }

  /** Build the per-creature spawn spec (size + motion) from the scene. */
  motionFor(): MotionConfig & { size: number } {
    return this.scene.motionFor(this.bounds());
  }

  /** Add a new creature, persist it, and recycle the oldest if over cap. */
  add(spec: SpawnSpec, persist = true): void {
    const b = this.bounds();
    const creature = new Creature({
      texture: spec.texture,
      x: spec.size + Math.random() * Math.max(1, b.width - spec.size * 2),
      y: b.height * (0.2 + Math.random() * 0.6),
      size: spec.size,
      speed: spec.speed,
      bobAmplitude: spec.bobAmplitude,
      bobFrequency: spec.bobFrequency,
      wobble: spec.wobble,
      wobbleFrequency: spec.wobbleFrequency,
    });
    this.creatures.push(creature);
    this.creatureLayer.addChild(creature.sprite);

    if (persist) {
      const { texture: _t, ...record } = spec;
      void _t;
      this.records.push(record);
      saveCreatures(this.records);
    }

    while (this.creatures.length > MAX_LIVE) {
      const old = this.creatures.shift();
      old?.destroy();
      this.records.shift();
    }

    this.onCountChange?.(this.creatures.length);
  }

  clear(): void {
    this.generation++; // cancel any in-flight restore
    for (const c of this.creatures) c.destroy();
    this.creatures.length = 0;
    this.records.length = 0;
    clearCreatures();
    this.onCountChange?.(0);
  }

  /** Bring stored creatures back to life on page load. */
  private async restore(): Promise<void> {
    const stored = loadCreatures();
    const generation = this.generation;
    for (const rec of stored) {
      try {
        const texture = await dataURLToTexture(rec.dataUrl);
        if (generation !== this.generation) return; // cleared mid-restore
        this.records.push(rec);
        this.add({ ...rec, texture }, false);
      } catch {
        /* skip a single unreadable record */
      }
    }
    this.onCountChange?.(this.creatures.length);
  }
}
