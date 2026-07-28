# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Draw Alive — children's drawings are photographed and brought to life as swimming creatures on a shared underwater canvas (teamLab *Sketch Aquarium*-inspired). Zero-backend static web app: Vite + TypeScript + PixiJS 8 (WebGL). UI strings are Chinese-first.

## Commands

- `npm run dev` — Vite dev server; also mounts `api/*.ts` as local endpoints via the middleware in `vite.config.ts`
- `npm run build` — `tsc && vite build` → `dist/` (static output, `base: "./"` so it works on subpath hosts like GitHub Pages)
- `npm run typecheck` — `tsc --noEmit`; covers `src/` only (`api/` is excluded from tsconfig)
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
- `src/creatures/creature.ts` — self-contained procedural motion driven by a `MotionConfig` (cruise + wall bounce, drift + bob, skew wiggle, breathing scale). `faceSign` (+1/−1) records which way the artwork naturally faces so the sprite flips to always swim head-first.
- `src/cutout/cutout.ts` — pure, DOM-free functions over `ImageData`: sample the 1px border ring's **median** color as the true paper color, flood-fill background inward from the edges (so white *inside* the drawing — a belly, an eye — survives), crop to the content bbox. Never test against an absolute white constant: phone photos of paper land around luminance 200–230, often cream or shaded.
- `api/` — Vercel-style Node serverless functions (`beautify` → Qwen-Image-Edit, `detect-facing` → Qwen-VL, both Alibaba DashScope). The **same files** are mounted by the Vite dev middleware, so they must stay plain `(req, res)` Node handlers with no platform-specific imports. Returning 503 when `DASHSCOPE_API_KEY` is unset is a feature: it's the signal for the frontend to disable AI and fall back to plain cutout.
- `src/ai/styles.ts` — the three `BeautifyStyle`s (`refine` / `storybook` / `photo`) with generic prompts; scenes override them via `Scene.aiPrompts`. The prompts are deliberately worded "preserve the drawing exactly, do not reinterpret" — loosening that wording makes the model redraw a different creature, and the child no longer recognizes their own drawing.

## Invariants to preserve

- **Graceful degradation everywhere**: no API key → plain cutout; beautify throws → original image; unreadable stored record → skip it; missing bundled asset → skip it; localStorage quota exceeded → drop the oldest half and retry once. Never introduce a hard failure on these paths.
- `DASHSCOPE_API_KEY` is read **only** in `api/*.ts` server-side. Never import it in `src/` or expose it via `VITE_`-prefixed env vars.
- Keep asset URLs relative (`base: "./"` in vite config, `creatures/clownfish.png` in `defaults.ts`) so the built site works on subpath deploys.
- Audio (`src/audio/ambience.ts`) is fully synthesized WebAudio with zero assets; `enable()` must be called from inside a user-gesture handler or browsers block it.

## Environment

Copy `.env.example` → `.env` for AI features. `DASHSCOPE_BASE_URL` must match the region of the console that issued the key (Singapore `-intl` vs Beijing) — a mismatched pair fails auth. With no key, everything except AI beautify/facing works.
