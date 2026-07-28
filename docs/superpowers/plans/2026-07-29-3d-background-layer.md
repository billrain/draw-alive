# 3D 背景层(Terrain3D)实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Pixi 生物层下方垫一层 Three.js 渲染的真 3D 海底(地形 + 水体雾 + 体积光 + 焦散),失败时静默回退到现有 2D 背景。

**Architecture:** 双 canvas 叠加:`#stage3d`(Three.js,在下)+ `#stage`(Pixi,透明背景,在上),浏览器 compositor 合成。`Terrain3D` 自包含于 `src/scenes/terrain3d.ts`(动态 `import("three")`,不 import Pixi),由 `UnderwaterScene` 持有并在 `update/resize` 中驱动。Spec:`docs/superpowers/specs/2026-07-29-3d-background-design.md`。

**Tech Stack:** Vite 6 · TypeScript(strict)· PixiJS 8 · three@^0.185 · 无测试框架(验证 = `npm run typecheck` + `npm run build` + Playwright 截图)

---

### Task 1: 依赖与双 canvas 骨架

**Files:**
- Modify: `package.json`(经 npm install 自动改)
- Modify: `index.html:10`
- Modify: `src/ui/style.css:20-24`

- [ ] **Step 1: 安装 three**

```bash
npm install three
npm install -D @types/three
```

预期:package.json dependencies 出现 `"three": "^0.185.1"`,devDependencies 出现 `@types/three`。

- [ ] **Step 2: index.html 加入 3D canvas**

在 `<canvas id="stage"></canvas>` **之前**插入:

```html
    <canvas id="stage3d"></canvas>
```

- [ ] **Step 3: style.css 叠放规则**

把现有的:

```css
#stage {
  position: fixed;
  inset: 0;
  display: block;
}
```

替换为:

```css
#stage3d,
#stage {
  position: fixed;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}

/* Three.js seabed layer, composited under the Pixi stage. Hidden until the
   3D layer flips opacity to 1 after its first rendered frame. */
#stage3d {
  z-index: 0;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.3s ease;
}

#stage {
  z-index: 1;
}
```

- [ ] **Step 4: 验证编译**

Run: `npm run typecheck && npm run build`
Expected: 无错误;dist 产物生成。

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json index.html src/ui/style.css
git commit -m "Add three.js dependency and stacked 3D canvas skeleton"
```

---

### Task 2: Pixi 背景透明化

**Files:**
- Modify: `src/stage/world.ts:53-61`

此时 `#stage3d` 还没有内容(opacity 0),body 底色 `#04243f` 与原 Pixi 背景同色,视觉无变化 —— 本任务是安全的独立提交。

- [ ] **Step 1: 修改 world.ts 的 Application.init**

把:

```typescript
    await this.app.init({
      canvas,
      resizeTo: window,
      antialias: true,
      background: "#04243f",
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });
```

改为:

```typescript
    await this.app.init({
      canvas,
      resizeTo: window,
      antialias: true,
      // Transparent: the 3D seabed canvas (or the body's #04243f fallback
      // color) shows through. The 2D scene draws its own gradient when the
      // 3D layer is unavailable.
      backgroundAlpha: 0,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });
```

- [ ] **Step 2: 验证编译**

Run: `npm run typecheck`
Expected: 无错误。

- [ ] **Step 3: Commit**

```bash
git add src/stage/world.ts
git commit -m "Make Pixi stage transparent for the 3D underlay"
```

---

### Task 3: Terrain3D —— 自包含的 Three.js 海底层

**Files:**
- Create: `src/scenes/terrain3d.ts`

完整新文件。要点:运行时只有动态 `import("three")`(首屏不被 ~150KB 阻塞);类型用 `import("three").X` 形式(tsconfig `verbatimModuleSyntax` 兼容);任何失败 `create` 返回 `null`;只在 `update(dt)` 里渲染(页面隐藏时 Pixi ticker 停 → 3D 自然停)。

- [ ] **Step 1: 创建 src/scenes/terrain3d.ts**

```typescript
/**
 * True 3D seabed rendered with Three.js, composited UNDER the Pixi stage.
 *
 * Loaded lazily via dynamic import so the three bundle (~150KB gz) never
 * blocks first paint. Any failure (no WebGL, import error, init throw)
 * makes create() resolve to null, and UnderwaterScene falls back to its
 * flat 2D background — the tank must never break.
 *
 * Self-contained: no Pixi imports. Driven entirely by the scene through
 * update(dt)/resize(w,h); renders only inside update(), so a hidden tab
 * (paused Pixi ticker) stops all 3D work too.
 *
 * Cheap on purpose for mid-range phones: low-poly Lambert terrain,
 * billboard light shafts, a scrolling emissive caustics texture, no
 * shadows or post-processing, rendered at ~0.7x pixel ratio upscaled by CSS.
 */

type ThreeModule = typeof import("three");

type Vec3 = import("three").Vector3;
type PerspectiveCamera = import("three").PerspectiveCamera;
type WebGLRenderer = import("three").WebGLRenderer;
type Scene3 = import("three").Scene;
type Mesh = import("three").Mesh;
type MeshBasicMaterial = import("three").MeshBasicMaterial;
type CanvasTexture = import("three").CanvasTexture;
type BufferAttribute = import("three").BufferAttribute;

/** Render at this fraction of (capped) device pixels; CSS upscales. */
const RESOLUTION_SCALE = 0.7;
const MAX_DPR = 1.5;

const WATER_COLOR = 0x2f86b4; // matches the middle of the old 2D gradient
const FOG_COLOR = 0x0f4a74;
const FOG_DENSITY = 0.028;

const TERRAIN_SIZE = 120;
const TERRAIN_SEGMENTS = 64;

const RAY_COUNT = 6;
const CORAL_COLORS = [0x7a3258, 0x1f6f6a, 0x6e3a6b]; // same palette as the 2D corals

/** Rolling-dune height field shared by the terrain mesh and prop placement. */
function heightAt(x: number, z: number): number {
  return (
    Math.sin(x * 0.08 + 1.7) * Math.cos(z * 0.06) * 1.8 +
    Math.sin(x * 0.21 + 0.3) * Math.cos(z * 0.17 + 2.1) * 0.7 +
    Math.sin(x * 0.53 + 4.2) * Math.cos(z * 0.41 + 0.8) * 0.25
  );
}

/** Soft vertical beam texture for the god-ray billboards. */
function makeRayCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "rgba(200,240,255,0.85)");
  grad.addColorStop(0.6, "rgba(200,240,255,0.25)");
  grad.addColorStop(1, "rgba(200,240,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 256);
  // Fade the side edges so the shaft is a soft column, not a hard quad.
  const side = ctx.createLinearGradient(0, 0, 64, 0);
  side.addColorStop(0, "rgba(0,0,0,0)");
  side.addColorStop(0.5, "rgba(0,0,0,1)");
  side.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = side;
  ctx.fillRect(0, 0, 64, 256);
  return canvas;
}

/** Tileable caustics: overlapping bright arcs on black, wrapped at edges. */
function makeCausticsCanvas(): HTMLCanvasElement {
  const S = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, S, S);
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  for (let i = 0; i < 46; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    const r = 14 + Math.random() * 26;
    const start = Math.random() * Math.PI * 2;
    const span = 1.5 + Math.random() * 2.5;
    ctx.lineWidth = 1 + Math.random() * 1.6;
    // Wrapped copies keep the texture tileable — same arc at ±S offsets.
    for (const dx of [-S, 0, S]) {
      for (const dy of [-S, 0, S]) {
        ctx.beginPath();
        ctx.arc(x + dx, y + dy, r, start, start + span);
        ctx.stroke();
      }
    }
  }
  return canvas;
}

interface Ray {
  mesh: Mesh;
  x0: number;
  baseOpacity: number;
  phase: number;
}

export class Terrain3D {
  private readonly renderer: WebGLRenderer;
  private readonly scene: Scene3;
  private readonly camera: PerspectiveCamera;
  private readonly lookTarget: Vec3;
  private readonly rays: Ray[] = [];
  private caustics: CanvasTexture | null = null;
  private t = 0;
  private disposed = false;

  private constructor(THREE: ThreeModule, canvas: HTMLCanvasElement, onLost: () => void) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR) * RESOLUTION_SCALE);
    canvas.addEventListener(
      "webglcontextlost",
      (e) => {
        e.preventDefault();
        onLost();
      },
      { once: true },
    );

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(WATER_COLOR);
    this.scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 200);
    this.camera.position.set(0, 6, 14);
    this.lookTarget = new THREE.Vector3(0, 2.5, -6);

    const hemi = new THREE.HemisphereLight(0x9fd4e8, 0x0a2438, 0.9);
    const sun = new THREE.DirectionalLight(0xdff4ff, 1.6);
    sun.position.set(3, 12, 2);
    this.scene.add(hemi, sun);

    this.buildTerrain(THREE);
    this.buildScatter(THREE);
    this.buildRays(THREE);
  }

  /**
   * Build a Terrain3D, or null on any failure (caller falls back to 2D).
   * On success the canvas is sized, the first frame rendered, and the
   * canvas faded in via its CSS opacity transition.
   */
  static async create(canvas: HTMLCanvasElement, onLost: () => void): Promise<Terrain3D | null> {
    try {
      const THREE = await import("three");
      const terrain = new Terrain3D(THREE, canvas, onLost);
      terrain.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
      terrain.update(0); // first frame, still behind opacity: 0
      canvas.style.opacity = "1";
      return terrain;
    } catch {
      return null;
    }
  }

  /** Low-poly dune field, vertex-colored, with the scrolling caustics skin. */
  private buildTerrain(THREE: ThreeModule): void {
    const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const high = new THREE.Color(0x74886a); // sand catching the light
    const low = new THREE.Color(0x24464e); // hollows sink into blue-green
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      let y = heightAt(x, z);
      // Lift the edge nearest the camera so the frame bottom is all seabed.
      y += THREE.MathUtils.smoothstep(z, TERRAIN_SIZE * 0.08, TERRAIN_SIZE * 0.5) * 2.0;
      pos.setY(i, y);
      c.lerpColors(low, high, THREE.MathUtils.clamp((y + 3) / 8, 0, 1));
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    this.caustics = new THREE.CanvasTexture(makeCausticsCanvas());
    this.caustics.wrapS = this.caustics.wrapT = THREE.RepeatWrapping;
    this.caustics.repeat.set(8, 8);

    const mat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      emissive: new THREE.Color(0x9fd8e8),
      emissiveIntensity: 0.22,
      emissiveMap: this.caustics,
    });
    this.scene.add(new THREE.Mesh(geo, mat));
  }

  /** Scattered rocks and coral clusters, seated on the height field. */
  private buildScatter(THREE: ThreeModule): void {
    const rockMat = new THREE.MeshLambertMaterial({ color: 0x3d4f58 });
    for (let i = 0; i < 14; i++) {
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 0), rockMat);
      const x = -34 + ((i * 53) % 68);
      const z = -42 + ((i * 31) % 52);
      rock.position.set(x, heightAt(x, z) + 0.1, z);
      rock.scale.set(0.7 + ((i * 7) % 10) / 6, 0.5 + ((i * 3) % 8) / 10, 0.7 + ((i * 5) % 10) / 7);
      rock.rotation.set(i * 1.3, i * 2.1, i * 0.7);
      this.scene.add(rock);
    }
    for (let i = 0; i < 9; i++) {
      const mat = new THREE.MeshLambertMaterial({ color: CORAL_COLORS[i % CORAL_COLORS.length] });
      const x = -30 + ((i * 41) % 60);
      const z = -38 + ((i * 23) % 42);
      const cluster = new THREE.Group();
      for (let k = 0; k < 4; k++) {
        const h = 1.2 + ((i + k) % 4) * 0.55;
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.28, h, 6), mat);
        cone.position.set(Math.cos(k * 1.9) * 0.4, h / 2, Math.sin(k * 1.9) * 0.4);
        cone.rotation.z = (k - 1.5) * 0.18;
        cluster.add(cone);
      }
      cluster.position.set(x, heightAt(x, z), z);
      this.scene.add(cluster);
    }
  }

  /** God-ray billboards hanging from the surface. */
  private buildRays(THREE: ThreeModule): void {
    const tex = new THREE.CanvasTexture(makeRayCanvas());
    for (let i = 0; i < RAY_COUNT; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      });
      const geo = new THREE.PlaneGeometry(2.5 + (i % 3), 34);
      geo.translate(0, -17, 0); // pivot at the top edge
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.order = "YXZ";
      mesh.rotation.z = 0.12 + (i % 3) * 0.05;
      const x0 = -16 + i * (32 / RAY_COUNT) + (i % 2) * 1.5;
      mesh.position.set(x0, 16, -14 - (i % 3) * 6);
      this.scene.add(mesh);
      this.rays.push({ mesh, x0, baseOpacity: 0.05 + ((i * 7) % 10) / 130, phase: i * 1.37 });
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.t += dt;
    const t = this.t;

    // Slow diver-like drift: two sines per axis so it never loops obviously.
    this.camera.position.x = Math.sin(t * 0.11) * 2.2 + Math.sin(t * 0.043) * 1.1;
    this.camera.position.y = 6 + Math.sin(t * 0.07) * 0.6;
    this.camera.position.z = 14 + Math.sin(t * 0.05) * 1.5;
    this.lookTarget.set(Math.sin(t * 0.037) * 3, 2.5 + Math.sin(t * 0.061) * 0.8, -6);
    this.camera.lookAt(this.lookTarget);

    // Shafts sway and breathe; cylindrical-billboard around Y toward camera.
    for (const ray of this.rays) {
      const m = ray.mesh;
      m.position.x = ray.x0 + Math.sin(t * 0.05 + ray.phase) * 1.2;
      (m.material as MeshBasicMaterial).opacity =
        ray.baseOpacity * (0.65 + 0.35 * Math.sin(t * 0.3 + ray.phase));
      m.rotation.y = Math.atan2(this.camera.position.x - m.position.x, this.camera.position.z - m.position.z);
    }

    if (this.caustics) {
      this.caustics.offset.x = t * 0.008;
      this.caustics.offset.y = Math.sin(t * 0.05) * 0.05;
    }

    this.renderer.render(this.scene, this.camera);
  }

  resize(width: number, height: number): void {
    if (this.disposed || width <= 0 || height <= 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false); // CSS owns the layout size
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          (m as MeshBasicMaterial).map?.dispose();
          m.dispose();
        }
      }
    });
    this.renderer.dispose();
  }
}
```

- [ ] **Step 2: 验证编译**

Run: `npm run typecheck`
Expected: 无错误(注意 `@types/three` 已装;若报找不到模块 'three' 的类型,确认 Task 1 已提交)。

- [ ] **Step 3: 验证构建**

Run: `npm run build`
Expected: 无错误;`dist/assets/` 中 three 被拆成独立 chunk(动态 import 的结果)。

- [ ] **Step 4: Commit**

```bash
git add src/scenes/terrain3d.ts
git commit -m "Add self-contained Three.js seabed layer (Terrain3D)"
```

---

### Task 4: UnderwaterScene 集成与 2D 降级链

**Files:**
- Modify: `src/scenes/underwater.ts`(import、字段、mount、resize、update)
- Modify: `CLAUDE.md`(Architecture 加一行)

原则:被 3D 取代的 2D 元素(渐变、神光、焦散、海床、珊瑚)收进 `layer2D` 子容器,只在 3D 不可用时挂载,插到背景容器**最底**(`addChildAt(layer2D, 0)`),z 序仍低于水面带/水草/气泡。`rays`/`lights` 数组在 3D 模式下保持为空,update 里的循环自然 no-op,无需额外判断。

- [ ] **Step 1: underwater.ts 加 import 和字段**

文件顶部 import 区,在 `import type { Scene } from "./scene";` 后加:

```typescript
import { Terrain3D } from "./terrain3d";
```

字段区(`private t = 0;` 之后)加:

```typescript
  private terrain3d: Terrain3D | null = null;
  /** Flat background elements, only mounted when the 3D seabed is unavailable. */
  private readonly layer2D = new Container();
  private mounted2D = false;
  private backgroundLayer: Container | null = null;
  private lastBounds: Bounds = { width: 0, height: 0 };
```

- [ ] **Step 2: 重写 mount()**

把现有 `mount(app, background)` 整体替换为:

```typescript
  mount(app: Application, background: Container): void {
    this.backgroundLayer = background;

    // Persistent Pixi layers, in front of whatever is below (3D or 2D).
    background.addChild(this.surface);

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

    // The 3D seabed arrives asynchronously; any failure keeps the flat 2D
    // background. The tank must never break because of the decoration.
    const canvas3d = document.getElementById("stage3d") as HTMLCanvasElement | null;
    if (!canvas3d) {
      this.mount2DBackground();
      return;
    }
    void Terrain3D.create(canvas3d, () => {
      // WebGL context lost at runtime: drop 3D, restore the 2D background.
      this.terrain3d?.dispose();
      this.terrain3d = null;
      canvas3d.remove();
      this.mount2DBackground();
    }).then((t) => {
      if (t) {
        this.terrain3d = t;
      } else {
        canvas3d.remove();
        this.mount2DBackground();
      }
    });
  }

  /**
   * The flat 2D background the 3D terrain replaces — and the fallback when
   * 3D is unavailable. Mounted below the persistent layers, so z-order is
   * preserved whether it mounts at startup (sync) or after a 3D failure.
   */
  private mount2DBackground(): void {
    if (this.mounted2D || !this.backgroundLayer) return;
    this.mounted2D = true;
    const layer = this.layer2D;
    this.backgroundLayer.addChildAt(layer, 0);

    this.bg.anchor.set(0);
    layer.addChild(this.bg);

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
    layer.addChild(rayLayer);

    // Soft caustic light blobs drifting near the surface.
    for (let i = 0; i < 4; i++) {
      const light = new Sprite(this.makeLightTexture());
      light.anchor.set(0.5);
      light.alpha = 0.12;
      light.blendMode = "add";
      this.lights.push(light);
      this.caustics.addChild(light);
    }
    layer.addChild(this.caustics);

    layer.addChild(this.seabedFar);
    layer.addChild(this.corals);
    layer.addChild(this.seabedNear);
    if (this.lastBounds.width > 0) this.drawSeabed(this.lastBounds);
  }
```

注意:原 mount 开头的 `this.bg.anchor.set(0); background.addChild(this.bg);`、rays、caustics、surface、seabed 相关行随之移走或删除;weeds/motes/bubbles/fgWeeds/vignette 段落原样保留(上面代码已包含,可直接整段平移)。

- [ ] **Step 3: resize() 接入 3D 并给 2D 元素加守卫**

把整个 `resize` 方法替换为:

```typescript
  resize(bounds: Bounds): void {
    this.lastBounds = bounds;
    const { width: w, height: h } = bounds;

    this.terrain3d?.resize(w, h);

    if (this.mounted2D) {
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
    }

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
```

- [ ] **Step 4: update() 驱动 3D**

在 `update(dt, bounds)` 的 `this.t += dt;` 之后加一行:

```typescript
    this.terrain3d?.update(dt);
```

其余不动 —— `this.rays`/`this.lights` 在 3D 模式下是空数组,相关循环自动 no-op。

- [ ] **Step 5: CLAUDE.md 记录新模块**

在 `## Architecture` 的 `src/scenes/scene.ts` 条目后加一行:

```markdown
- `src/scenes/terrain3d.ts` (`Terrain3D`) — self-contained Three.js seabed (terrain + fog + god-ray billboards + caustics) composited on `#stage3d` under the transparent Pixi stage. Loaded via dynamic `import("three")`; `create()` returns null on any failure and `UnderwaterScene` falls back to its flat 2D background. Driven by the scene's `update`/`resize`; never renders on its own rAF.
```

- [ ] **Step 6: 验证编译与构建**

Run: `npm run typecheck && npm run build`
Expected: 无错误。

- [ ] **Step 7: Commit**

```bash
git add src/scenes/underwater.ts CLAUDE.md
git commit -m "Integrate Terrain3D into UnderwaterScene with 2D fallback chain"
```

---

### Task 5: 端到端视觉验证与调优

**Files:**
- 可能微调: `src/scenes/terrain3d.ts`(常量区)

**REQUIRED SUB-SKILL:** 用 `example-skills:webapp-testing`(Playwright)完成以下截图验证。dev 端口 5173(见 `.claude/launch.json`)。

- [ ] **Step 1: 启动 dev server 并截图正常路径**

`npm run dev` 后台启动。Playwright 打开 `http://localhost:5173`,等 4 秒(three 动态加载 + 淡入),截图。
检查:
- `#stage3d` 计算样式 opacity 为 1
- 截图可见:海底沙丘起伏、礁石/珊瑚、光束、焦散光斑;2D 气泡/水草/颗粒仍在;驻留生物(小丑鱼/海龟/龙虾)在游
- 控制台无 error 级日志

- [ ] **Step 2: 验证 2D 降级路径**

Playwright 以 `--disable-webgl` 启动 Chromium,打开页面等 4 秒截图。
检查:
- DOM 中 `#stage3d` 已被移除(`document.getElementById("stage3d") === null`)
- 截图可见原有 2D 渐变水体、神光、海床剪影、珊瑚 —— 与改动前一致
- 生物正常游动

- [ ] **Step 3: 验证 resize 同步**

1280×800 打开,缩放到 700×900,等 1 秒截图。
检查:3D 地形与 2D 元素衔接正常(水草根部仍贴在 3D 海床前缘附近),无拉伸/错位/黑边。

- [ ] **Step 4: 移动视口验证**

375×667 视口重新加载,等 4 秒截图。
检查:构图正常(地形填满底部,光束不穿帮),页面无横向滚动。

- [ ] **Step 5: 视觉调优(按需)**

若截图观感不对,只调 `terrain3d.ts` 顶部常量,每次改完重新截图对比:

| 症状 | 调哪里 |
|------|--------|
| 水太浅/太远看不清地形 | `FOG_DENSITY` 降到 0.02 |
| 雾太浓像牛奶 | `FOG_DENSITY` 升到 0.035 |
| 相机晕 | `update` 里漂移振幅(2.2/1.1/0.6/1.5)减半 |
| 光束太亮/太密 | `RAY_COUNT`、`baseOpacity` 公式 |
| 焦散太抢眼 | `emissiveIntensity` 0.22 → 0.12 |
| 地形太平/太陡 | `heightAt` 三个振幅(1.8/0.7/0.25) |

- [ ] **Step 6: 最终验证与提交**

Run: `npm run typecheck && npm run build`
Expected: 无错误。

```bash
git add -A
git commit -m "Tune 3D seabed visuals after screenshot verification"
```

---

## Self-Review 记录

- **Spec 覆盖**:双 canvas(T1)/ Pixi 透明(T2)/ Terrain3D 全部内容 + 降级链(T3)/ 集成 + 保留元素 + 移除元素 + context-lost(T4)/ 验证与调参(T5)/ CLAUDE.md(T4)。Spec 无遗漏。
- **类型一致性**:`Terrain3D.create(canvas, onLost)` / `update(dt)` / `resize(w, h)` / `dispose()` 在 T3 定义,T4 的调用签名一致;`mount2DBackground()`、`layer2D`、`mounted2D`、`lastBounds` 在 T4 各 Step 间命名一致;underwater.ts 的 `Ray` interface 与 T3 的 `Ray` interface 分属两文件,互不冲突。
- **占位符扫描**:无 TBD/TODO;所有代码块完整。
