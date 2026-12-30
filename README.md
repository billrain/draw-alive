# Draw Alive 🐟 画动起来

Children draw on paper, photograph their drawing, and watch it come alive —
swimming around a shared underwater canvas. Inspired by interactive
installations like teamLab's *Sketch Aquarium*, but built as a **zero-backend,
pure-frontend web app** anyone can host on GitHub Pages.

![demo placeholder](docs/demo.gif)

## How it works

```
Photo of a drawing
   │  ingest    downscale the photo to a manageable size
   │  beautify  (optional) Qwen-Image-Edit polishes the sketch into a
   │            scene-appropriate creature, keeping the original shapes
   │  cutout    remove the paper background (auto-detected border color)
   │  spawn     turn the cutout into a "creature" sprite
   │  scene     the underwater scene assigns swimming behavior
   │  render    PixiJS loop: float + body wiggle + bubbles + caustic light
   │  persist   save to localStorage so a refresh brings them back
```

The **cutout** step samples the photo's border to learn the real paper color,
then flood-fills it away from the edges — so off-white, cream, or shaded paper
all work, while white *inside* the drawing (a belly, an eye) is preserved.

**AI beautify is optional.** With no key configured the app runs fully in the
browser — photos never leave the device. Turn AI on and the drawing is sent to
a tiny serverless proxy that calls Qwen-Image-Edit; the proxy holds the key so
it never reaches the browser.

## Quick start

```bash
npm install
npm run dev      # open the printed localhost URL
```

Click **＋ 添加我的画 (Add my drawing)**, pick a photo of a drawing on white
paper, and it starts swimming. The **去白底强度 (cutout strength)** slider tunes
the white-background threshold for different lighting.

Build a static site for hosting:

```bash
npm run build    # outputs to dist/  → deploy to GitHub Pages, Netlify, etc.
```

## AI beautify (optional)

Polishing drawings with Qwen-Image-Edit needs an Alibaba Cloud Model Studio
(百炼) key. Copy the example env and add yours:

```bash
cp .env.example .env
# edit .env → DASHSCOPE_API_KEY=sk-...
npm run dev      # the /api/beautify proxy now works locally
```

- **Key + region must match.** A key from the Singapore console uses
  `https://dashscope-intl.aliyuncs.com`; a Beijing key uses
  `https://dashscope.aliyuncs.com`. Set `DASHSCOPE_BASE_URL` accordingly.
- **Deploying with AI:** the `api/beautify.ts` file is a standard Node
  serverless function. On Vercel it is auto-detected — just set
  `DASHSCOPE_API_KEY` as an environment variable in the project settings.
  (For a pure static host like GitHub Pages, leave AI off; the app still runs.)
- **No key?** Fine — the AI toggle disables itself and the app falls back to
  plain cutout. Nothing breaks.

The key is **only** ever read server-side in `api/beautify.ts`; it is never
shipped to the browser.

## Architecture

Each module has one job and a clear interface, so the project is easy to
read and extend:

| Module | Responsibility |
|--------|----------------|
| `src/ingest/` | File → downscaled `ImageData` |
| `src/ai/` | Frontend client for the beautify proxy |
| `api/` | Serverless proxy holding the DashScope key (Qwen-Image-Edit) |
| `src/cutout/` | Background removal (border-color flood-fill, pure, testable) |
| `src/creatures/` | A creature entity + its procedural swimming motion |
| `src/scenes/` | **Pluggable theme interface** + layered Pixi environments |
| `src/scenes/terrain3d.ts` | Blender-made Three.js reef under the transparent Pixi stage |
| `tools/blender/` | Reproducible low-poly reef generator and `.blend` source |
| `src/stage/` | PixiJS app, render loop, texture helpers |
| `src/store/` | localStorage persistence |
| `src/ui/` | HUD styling |

### The 3D reef background

![The 3D coral reef behind the drawings and HUD](docs/screenshots/reef-3d-desktop.webp)

The underwater scene boots with the illustrated 2D cavern, then lazily loads a
Three.js reef on `#stage3d` behind the transparent Pixi stage. The seabed,
cave-mouth rocks, coral, kelp and starfish are modelled procedurally in Blender
(`tools/blender/build_reef.py` → `tools/blender/coral-reef.blend`) and committed
as `public/scenes/coral-reef.glb`. Three.js adds fog, a slowly drifting camera,
god rays, scrolling caustics and a gentle sway; the children's drawings stay
2D sprites on top.

Any failure (three.js import, missing GLB, WebGL) leaves the 2D illustration
in place, and a runtime WebGL context loss returns to it. Regenerate the model
with Blender 4.5 LTS:

```bash
blender --background --factory-startup --python tools/blender/build_reef.py
```

Blender is not needed to run or build the site — both the GLB and the 2D
fallback are committed.

### Adding a new scene (sky, forest, …)

`src/scenes/scene.ts` defines a `Scene` interface. The underwater scene is the
first implementation. A new theme is **one new file**: build your background +
ambient effects in `mount()`, and return motion parameters from `motionFor()`
(e.g. for "sky" make creatures drift upward and flap instead of swim). The core
engine never changes.

## Roadmap

- [ ] More scenes: sky, forest, night sky
- [ ] Mesh-based body deformation for richer swimming
- [ ] Tap a creature to make it dart away
- [ ] Optional realtime backend (WebSocket) for a shared big-screen / kiosk mode
- [ ] Unit tests for the cutout flood-fill

## Tech

Vite · TypeScript · PixiJS 8 (WebGL) with a Three.js 3D reef layer authored in
Blender, gracefully falling back to an illustrated 2D cavern. Static output,
hostable anywhere.

## License

MIT — see [LICENSE](LICENSE).
