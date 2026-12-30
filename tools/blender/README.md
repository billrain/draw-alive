# Coral reef (Blender source)

`build_reef.py` deterministically builds the low-poly reef behind Draw Alive.
It creates the editable scene `coral-reef.blend` and exports the asset Three.js
loads at runtime, `public/scenes/coral-reef.glb`.

Run from the repository root with **Blender 4.5 LTS**:

```bash
blender --background --factory-startup --python tools/blender/build_reef.py
```

The script uses only Blender's bundled Python and its glTF exporter; no add-on
is required. `coral-reef.blend` also contains a preview camera and sun for
looking around in the Blender UI, but neither is exported into the GLB.

## Runtime contract (keep these names when editing)

| Object | Used by `src/scenes/terrain3d.ts` for |
|--------|-----------------------------------------|
| `Seabed` (material `M_Seabed`) | scrolling caustics via `emissiveMap`; UVs cover the whole plane |
| `Kelp_*` (group nodes) | gentle sway around their root; origin is at the plant base |
| `Fan_*` (mesh nodes) | gentle sway around their root; origin is at the plant base |

Everything else is static scenery. Keep the centre corridor empty: the 2D
drawings swim there and must remain easy to see.

The GLB is plain geometry/material data (no textures or animations) and is
committed. The app never needs Blender to run or build. Blender notes:

- Blender is Z-up with +Y going deeper into the reef; the glTF exporter converts
  to Three.js Y-up, so Blender `y` becomes Three.js `-z`.
- Vertex colours on `Seabed` are exported as `COLOR_0` and multiply the
  material's base colour; Blender `M_Seabed` uses a Color Attribute node.
- Flat-shaded rock/coral faces are intentional; the sea fans and kelp use
  double-sided materials.
- Triangle count is printed by the script (~23k at the time of writing). The
  layer renders at `min(devicePixelRatio, 1.5) × 0.78` resolution and has no
  shadows/post-processing.
