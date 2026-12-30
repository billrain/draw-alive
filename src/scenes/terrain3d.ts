/**
 * The Blender-authored reef rendered by Three.js UNDER the transparent Pixi
 * stage.  The pixel/drawing layer stays 2D; this module supplies the depth:
 * seabed, cave-mouth rock frame, coral, kelp, fog, caustics and god rays.
 *
 * Everything is lazy: three + GLTFLoader are only imported after mount, and
 * any failure (no WebGL, failed import, bad asset, context loss) resolves to
 * null so UnderwaterScene keeps its illustrated 2D fallback.
 *
 * Rendering happens only in update(dt) — the scene's Pixi ticker drives it,
 * so a hidden tab stops both canvases together.  No per-frame allocations,
 * no shadows, no post-processing; the mesh is < 25k triangles.
 */

import type {
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  Quaternion,
  Scene as ThreeScene,
  Texture,
  Vector3,
  WebGLRenderer,
} from "three";

type ThreeModule = typeof import("three");

const MODEL_URL = "scenes/coral-reef.glb";

/** Render below capped device resolution; CSS upscales the soft ocean. */
const RESOLUTION_SCALE = 0.78;
const MAX_DPR = 1.5;

const BACKGROUND_TOP = 0x35a6cf;
const BACKGROUND_MID = 0x147aa4;
const BACKGROUND_BOTTOM = 0x042640;
const FOG_COLOR = 0x0f6188;
const FOG_DENSITY = 0.0175;

const BASE_FOV = 52;
const BASE_VIEW_Z = 14;
const BASE_CAMERA_Y = 4.5;

const RAY_COUNT = 6;
const CAUSTICS_REPEAT = 6.5;

interface Ray {
  mesh: Mesh;
  material: MeshBasicMaterial;
  x0: number;
  baseOpacity: number;
  phase: number;
}

interface Swayer {
  object: Object3D;
  baseQuaternion: Quaternion;
  amplitude: number;
  speed: number;
  phase: number;
}

interface CausticsMaterial {
  material: MeshStandardMaterial;
  baseEmissive: number;
}

/** Vertical soft beam, bright at the surface and gone by the seabed. */
function makeRayCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, "rgba(205,244,255,0.9)");
  grad.addColorStop(0.35, "rgba(185,238,255,0.34)");
  grad.addColorStop(0.72, "rgba(150,225,255,0.1)");
  grad.addColorStop(1, "rgba(140,220,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 96, 512);

  // Fade the sides so each shaft is a soft column, not a rectangle.
  const side = ctx.createLinearGradient(0, 0, 96, 0);
  side.addColorStop(0, "rgba(0,0,0,0)");
  side.addColorStop(0.32, "rgba(0,0,0,0.55)");
  side.addColorStop(0.5, "rgba(0,0,0,1)");
  side.addColorStop(0.68, "rgba(0,0,0,0.55)");
  side.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = side;
  ctx.fillRect(0, 0, 96, 512);
  return canvas;
}

/**
 * Tileable caustic network: overlapping luminous arcs on black.  Drawn as a
 * wrapped 512px tile so the terrain's emissiveMap can scroll forever.
 */
function makeCausticsCanvas(): HTMLCanvasElement {
  const S = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, S, S);
  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";

  // Deterministic-ish seeded LCG so the texture is stable between reloads.
  let seed = 90210;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const arcs = 74;
  for (let i = 0; i < arcs; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 13 + rnd() * 44;
    const start = rnd() * Math.PI * 2;
    const span = 0.8 + rnd() * 2.0;
    const width = 0.8 + rnd() * 1.6;
    for (let ox = -S; ox <= S; ox += S) {
      for (let oy = -S; oy <= S; oy += S) {
        const cx = x + ox;
        const cy = y + oy;
        ctx.beginPath();
        ctx.arc(cx, cy, r + 3, start, start + span);
        ctx.strokeStyle = "rgba(36,120,152,0.20)";
        ctx.lineWidth = width + 5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, r + 3, start, start + span);
        ctx.strokeStyle = "rgba(180,244,255,0.72)";
        ctx.lineWidth = width;
        ctx.stroke();
        if (rnd() < 0.35) {
          ctx.beginPath();
          ctx.arc(cx, cy, r * 0.68, start + 0.3, start + span * 0.7);
          ctx.strokeStyle = "rgba(120,220,250,0.35)";
          ctx.lineWidth = width * 0.7;
          ctx.stroke();
        }
      }
    }
  }

  // A few soft patches break up the ring pattern into living light.
  for (let i = 0; i < 14; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const radius = 38 + rnd() * 70;
    const rad = ctx.createRadialGradient(x, y, 0, x, y, radius);
    rad.addColorStop(0, "rgba(76,186,215,0.14)");
    rad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = rad;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  return canvas;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export class Terrain3D {
  private readonly renderer: WebGLRenderer;
  private readonly scene: ThreeScene;
  private readonly camera: PerspectiveCamera;
  private readonly lookTarget: Vector3;
  private readonly canvas: HTMLCanvasElement;
  private readonly onLost: (event: Event) => void;
  private readonly rays: Ray[] = [];
  private readonly swayers: Swayer[] = [];
  private readonly causticsMaterials: CausticsMaterial[] = [];
  private readonly swayAxis: Vector3;
  private readonly swayQuaternion: Quaternion;

  private caustics: CanvasTexture | null = null;
  private viewZ = BASE_VIEW_Z;
  private t = 0;
  private disposed = false;

  private constructor(
    THREE: ThreeModule,
    canvas: HTMLCanvasElement,
    root: Object3D,
    onLost: () => void,
  ) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR) * RESOLUTION_SCALE);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.onLost = (event: Event) => {
      event.preventDefault();
      onLost();
    };
    canvas.addEventListener("webglcontextlost", this.onLost, { once: true });

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(FOG_COLOR);
    this.scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

    this.camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.1, 220);
    this.camera.position.set(0, BASE_CAMERA_Y, BASE_VIEW_Z);
    this.lookTarget = new THREE.Vector3(0, 3.05, -4);
    this.swayAxis = new THREE.Vector3(0, 0, 1);
    this.swayQuaternion = new THREE.Quaternion();

    // Skylight + a cool key from the surface.  No shadows: the fog carries depth.
    const hemi = new THREE.HemisphereLight(0x9de9ff, 0x123c55, 2.25);
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.6);
    sun.position.set(-4, 16, 10);
    const fill = new THREE.DirectionalLight(0x3cc9e4, 0.55);
    fill.position.set(6, 3, 12);
    this.scene.add(hemi, sun, fill);

    this.buildBackdrop(THREE);
    this.scene.add(root);
    this.setupReef(THREE, root);
    this.buildRays(THREE);
  }

  /**
   * Create the reef layer, or null on any failure.  The caller keeps its own
   * 2D fallback.  A successful layer has already rendered one frame here, so
   * the canvas can fade in without a blank flash.
   */
  static async create(
    canvas: HTMLCanvasElement,
    onLost: () => void,
  ): Promise<Terrain3D | null> {
    let terrain: Terrain3D | null = null;
    try {
      const THREE = await import("three");
      const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
      const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
      terrain = new Terrain3D(THREE, canvas, gltf.scene, onLost);
      const width = canvas.clientWidth || window.innerWidth;
      const height = canvas.clientHeight || window.innerHeight;
      terrain.resize(width, height);
      terrain.update(0);
      canvas.style.opacity = "1";
      return terrain;
    } catch {
      terrain?.dispose();
      return null;
    }
  }

  /** Inward-facing gradient dome.  Cheap: one sphere, one basic material. */
  private buildBackdrop(THREE: ThreeModule): void {
    const radius = 90;
    const geo = new THREE.SphereGeometry(radius, 24, 16);
    const pos = geo.getAttribute("position");
    const colors = new Float32Array(pos.count * 3);
    const bottom = new THREE.Color(BACKGROUND_BOTTOM);
    const middle = new THREE.Color(BACKGROUND_MID);
    const top = new THREE.Color(BACKGROUND_TOP);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const h = pos.getY(i) / radius;
      if (h < 0) {
        c.lerpColors(middle, bottom, smoothstep(0.12, -0.7, h));
      } else {
        c.lerpColors(middle, top, smoothstep(0.0, 0.66, h));
      }
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
      toneMapped: false,
    });
    const dome = new THREE.Mesh(geo, mat);
    dome.frustumCulled = false;
    dome.renderOrder = -10;
    this.scene.add(dome);
  }

  /** Hook caustics into the seabed material, find swaying plants. */
  private setupReef(THREE: ThreeModule, root: Object3D): void {
    this.caustics = new THREE.CanvasTexture(makeCausticsCanvas());
    this.caustics.wrapS = THREE.RepeatWrapping;
    this.caustics.wrapT = THREE.RepeatWrapping;
    this.caustics.repeat.set(CAUSTICS_REPEAT, CAUSTICS_REPEAT);
    this.caustics.colorSpace = THREE.SRGBColorSpace;
    this.caustics.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());

    root.traverse((obj) => {
      const mesh = obj as Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (material.name !== "M_Seabed") continue;
        const m = material as MeshStandardMaterial;
        m.emissive = new THREE.Color(0x8bdff5);
        m.emissiveIntensity = 0.62;
        m.emissiveMap = this.caustics;
        m.needsUpdate = true;
        this.causticsMaterials.push({ material: m, baseEmissive: 0.62 });
      }
    });

    // Kelp exports as a Group (one node per leaf-colour primitive) while each
    // sea fan is a single Mesh.  Sway the named node so multi-primitive kelp
    // moves as one plant instead of animating each child around its own origin.
    root.traverse((obj) => {
      const isKelp = obj.name.startsWith("Kelp_") && !(obj as Mesh).isMesh;
      const isFan = obj.name.startsWith("Fan_") && (obj as Mesh).isMesh;
      if (!isKelp && !isFan) return;
      this.swayers.push({
        object: obj,
        baseQuaternion: obj.quaternion.clone(),
        amplitude: isKelp ? 0.038 : 0.026,
        speed: 0.45 + (this.swayers.length % 5) * 0.11,
        phase: this.swayers.length * 1.61,
      });
    });
  }

  private buildRays(THREE: ThreeModule): void {
    const texture = new THREE.CanvasTexture(makeRayCanvas());
    texture.colorSpace = THREE.SRGBColorSpace;
    for (let i = 0; i < RAY_COUNT; i++) {
      const material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.07,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
        toneMapped: false,
      });
      const width = 2.4 + (i % 3) * 1.25;
      const geo = new THREE.PlaneGeometry(width, 31);
      geo.translate(0, -15.5, 0);
      const mesh = new THREE.Mesh(geo, material);
      mesh.rotation.order = "YXZ";
      mesh.rotation.z = (i % 2 === 0 ? 1 : -1) * (0.06 + (i % 3) * 0.035);
      const x0 = -11 + (i / (RAY_COUNT - 1)) * 22 + ((i % 2) * 2 - 1) * 1.5;
      // The plane is translated so its pivot sits at the top edge.  With the
      // mesh origin at y=23 the shaft spans from the surface (23) down to the
      // seabed (-8.5) instead of hanging almost entirely out of frame.
      mesh.position.set(x0, 23, -9 - (i % 3) * 5.5);
      mesh.renderOrder = 2;
      this.scene.add(mesh);
      this.rays.push({
        mesh,
        material,
        x0,
        baseOpacity: 0.15 + ((i * 7) % 10) / 90,
        phase: i * 1.37,
      });
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.t += dt;
    const t = this.t;

    // Slow diver drift — two incommensurate sines per axis, 30–60s periods.
    this.camera.position.x = Math.sin(t * 0.11) * 1.5 + Math.sin(t * 0.043) * 0.65;
    this.camera.position.y = BASE_CAMERA_Y + Math.sin(t * 0.07) * 0.36;
    this.camera.position.z = this.viewZ + Math.sin(t * 0.05) * 0.9;
    this.lookTarget.set(Math.sin(t * 0.037) * 1.8, 3.05 + Math.sin(t * 0.061) * 0.45, -4);
    this.camera.lookAt(this.lookTarget);

    for (const ray of this.rays) {
      const m = ray.mesh;
      m.position.x = ray.x0 + Math.sin(t * 0.05 + ray.phase) * 1.15;
      ray.material.opacity =
        ray.baseOpacity * (0.7 + 0.3 * Math.sin(t * 0.3 + ray.phase));
      m.rotation.y = Math.atan2(
        this.camera.position.x - m.position.x,
        this.camera.position.z - m.position.z,
      );
    }

    if (this.caustics) {
      this.caustics.offset.x = (t * 0.0085) % 1;
      this.caustics.offset.y = ((t * 0.0035 + Math.sin(t * 0.05) * 0.012) % 1 + 1) % 1;
      for (const entry of this.causticsMaterials) {
        entry.material.emissiveIntensity =
          entry.baseEmissive * (0.88 + 0.12 * Math.sin(t * 0.42));
      }
    }

    for (const swayer of this.swayers) {
      const angle = Math.sin(t * swayer.speed + swayer.phase) * swayer.amplitude;
      this.swayQuaternion.setFromAxisAngle(this.swayAxis, angle);
      swayer.object.quaternion.copy(this.swayQuaternion).multiply(swayer.baseQuaternion);
    }

    this.renderer.render(this.scene, this.camera);
  }

  resize(width: number, height: number): void {
    if (this.disposed || width <= 0 || height <= 0) return;
    const aspect = width / height;
    this.camera.aspect = aspect;
    // Portrait screens have a much narrower horizontal view.  Pull back and
    // open the lens a little so the reef frame survives the crop.
    if (aspect < 0.9) {
      this.camera.fov = 56;
      this.viewZ = BASE_VIEW_Z + (0.9 - aspect) * 9.0;
    } else {
      this.camera.fov = BASE_FOV;
      this.viewZ = BASE_VIEW_Z;
    }
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, MAX_DPR) * RESOLUTION_SCALE,
    );
    this.renderer.setSize(width, height, false);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.style.opacity = "0";

    const textures = new Set<Texture>();
    this.scene.traverse((obj) => {
      const mesh = obj as Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        const m = material as MeshStandardMaterial;
        if (m.map) textures.add(m.map);
        if (m.emissiveMap) textures.add(m.emissiveMap);
        material.dispose();
      }
    });
    for (const texture of textures) texture.dispose();
    if (this.caustics) this.caustics.dispose();
    this.renderer.dispose();
  }
}
