# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Draw Alive — children's drawings are photographed and brought to life as swimming creatures on a shared underwater canvas (teamLab *Sketch Aquarium*-inspired). Zero-backend static web app: Vite + TypeScript + PixiJS 8 + a Three.js reef layer authored in Blender. UI strings are Chinese-first.

## Commands

- `npm run dev` — Vite dev server; also mounts `api/*.ts` as local endpoints via the middleware in `vite.config.ts`
- `npm run build` — `tsc && vite build` → `dist/` (static output, `base: "./"` so it works on subpath hosts like GitHub Pages)
- `npm run typecheck` — `tsc --noEmit`; covers `src/` only (`api/` is excluded from tsconfig)
- Blender is **not** needed for normal dev/build. To regenerate the 3D reef (Blender 4.5 LTS): `blender --background --factory-startup --python tools/blender/build_reef.py` → rewrites `public/scenes/coral-reef.glb` and `tools/blender/coral-reef.blend`.
- No test suite or linter is configured

## The drawing pipeline

One path, orchestrated in `src/main.ts`:
photo File → `ingest` (downscale to 720px max edge) → optional AI beautify (`/api/beautify`) → `cutout` (background removal) → Pixi texture + compact PNG dataURL → `world.add(...)` → creature swims and persists to localStorage.

Non-obvious behaviors in that path:

- AI beautify and facing-detection (`/api/detect-facing`) run **in parallel on the original image** (beautify preserves pose); either one failing falls back silently.
- If the cutout's surviving coverage is below `MIN_COVERAGE` (0.02), it ate the whole drawing — use the **uncut** image instead. A child's drawing must never vanish.

## Architecture

- `src/stage/world.ts` (`World`) — owns the Pixi Application and one ticker; a background container (scene-owned) plus a creature layer. Caps live creatures at `MAX_LIVE` (80), recycling the oldest. Mirrors user drawings to localStorage, restores them on load, and spawns the bundled resident creatures (`public/creatures/`) on every load and after every clear. A `generation` counter cancels in-flight async spawn/restore when `clear()` happens mid-flight — keep this pattern when adding async spawn paths.
- `src/scenes/scene.ts` (`Scene`) — the pluggable theme interface: `mount` / `update` / `resize` / `motionFor`, plus optional per-style `aiPrompts`. `UnderwaterScene` is the only implementation. A new theme (sky, forest, …) is one new file implementing `Scene`; the engine never changes.
- `src/scenes/terrain3d.ts` (`Terrain3D`) — self-contained Three.js layer rendered on `#stage3d` **under** the transparent Pixi stage (`backgroundAlpha: 0` in `World`). Lazily imports `three` + `GLTFLoader`, loads `scenes/coral-reef.glb`, hooks a scrolling caustics `emissiveMap` into the seabed material, billboards god rays and sways objects named `Kelp_*`/`Fan_*`. Driven only by the scene's `update(dt)`/`resize(w,h)` (no rAF of its own); `create()` returns null on any failure and `dispose()` releases GPU resources. In portrait it opens the lens/pulls back so the reef frame survives the crop.
- `tools/blender/build_reef.py` — deterministic Blender 4.5 headless reef generator (seabed, rock cave-mouth frame, coral, sponges, sea fans, kelp, starfish) → `tools/blender/coral-reef.blend` + `public/scenes/coral-reef.glb` (~23k triangles, 1.3 MB). **Object names are a runtime contract**: `Seabed` gets the caustics material, `Kelp_*` (exported as groups) and `Fan_*` sway in `terrain3d.ts`. Do not regenerate with a different Blender major without checking the GLB still loads.
- `UnderwaterScene` starts on its illustrated 2D cavern (`public/scenes/underwater-cavern-v2.webp`) and cross-fades to the 3D reef once `Terrain3D.create()` resolves. On GLB/import failure it removes `#stage3d`; on `webglcontextlost` it disposes, removes the canvas, bumps its generation and falls back to the same 2D art. The 2D foreground vines fade out while 3D is active.
- `src/creatures/creature.ts` — self-contained procedural motion driven by a `MotionConfig` (cruise + wall bounce, drift + bob, skew wiggle, breathing scale). `faceSign` (+1/−1) records which way the artwork naturally faces so the sprite flips to always swim head-first.
- `src/cutout/cutout.ts` — pure, DOM-free functions over `ImageData`: sample the 1px border ring's **median** color as the true paper color, flood-fill background inward from the edges (so white *inside* the drawing — a belly, an eye — survives), crop to the content bbox. Never test against an absolute white constant: phone photos of paper land around luminance 200–230, often cream or shaded.
- `api/` — Vercel-style Node serverless functions (`beautify` → Qwen-Image-Edit, `detect-facing` → Qwen-VL, both Alibaba DashScope). The **same files** are mounted by the Vite dev middleware, so they must stay plain `(req, res)` Node handlers with no platform-specific imports. Returning 503 when `DASHSCOPE_API_KEY` is unset is a feature: it's the signal for the frontend to disable AI and fall back to plain cutout.
- `src/ai/styles.ts` — the three `BeautifyStyle`s (`refine` / `storybook` / `photo`) with generic prompts; scenes override them via `Scene.aiPrompts`. The prompts are deliberately worded "preserve the drawing exactly, do not reinterpret" — loosening that wording makes the model redraw a different creature, and the child no longer recognizes their own drawing.

## Invariants to preserve

- **Graceful degradation everywhere**: no API key → plain cutout; beautify throws → original image; unreadable stored record → skip it; missing bundled asset → skip it; localStorage quota exceeded → drop the oldest half and retry once. Never introduce a hard failure on these paths.
- **Dual-canvas fallback**: the Three.js reef is decoration, not a dependency. `#stage3d` is pointer-events:none and sits below `#stage`; if `three`, the GLB, WebGL or the context fails, the existing 2D cavern must remain/reappear with no blank tank. Call `terrain.resize` alongside the scene resize.
- **No top-level await in `src/main.ts`**: the production build's Pixi renderer chunks import back from the entry; a top-level await deadlocks that cycle in the built site (dev hides it). Keep startup in `boot()` and verify the production build, including a nested/subpath static serve.
- `DASHSCOPE_API_KEY` is read **only** in `api/*.ts` server-side. Never import it in `src/` or expose it via `VITE_`-prefixed env vars.
- Keep asset URLs relative (`base: "./"` in vite config, `creatures/clownfish.png` in `defaults.ts`) so the built site works on subpath deploys.
- Audio (`src/audio/ambience.ts`) is fully synthesized WebAudio with zero assets; `enable()` must be called from inside a user-gesture handler or browsers block it.

## Environment

Copy `.env.example` → `.env` for AI features. `DASHSCOPE_BASE_URL` must match the region of the console that issued the key (Singapore `-intl` vs Beijing) — a mismatched pair fails auth. With no key, everything except AI beautify/facing works.
