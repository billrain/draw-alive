"""Draw Alive -- procedural low-poly coral reef, authored with Blender.

Run headless with Blender 4.5 LTS from the repo root:

    blender --background --factory-startup --python tools/blender/build_reef.py

The script recreates the scene deterministically and writes:

    tools/blender/coral-reef.blend   (editable source scene)
    public/scenes/coral-reef.glb     (what Three.js loads at runtime)

Design notes
------------
The 3D layer sits UNDER the transparent PixiJS stage.  The camera looks down
the +Y axis in Blender (which becomes -Z in glTF/Three.js), so "y" below means
distance into the reef, not screen height.  Large rocks form a cave-mouth frame
left/right/top while the centre stays an open, bright clearing for the 2D
drawings.  Everything is made of cheap primitives with flat shading and no
textures; animation (kelp sway, caustics, drifting camera, god rays) happens in
`src/scenes/terrain3d.ts`.

Object names are part of the runtime contract:
  Seabed      vertex-coloured dune field; receives the scrolling caustics map.
  Kelp_*      separate objects with their origin at the root, swayed in JS.
  Fan_*       separate objects with their origin at the root, swayed in JS.
"""

from __future__ import annotations

import math
import os
import random
from typing import Sequence

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector


ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
GLB_OUT = os.path.join(ROOT, "public", "scenes", "coral-reef.glb")
BLEND_OUT = os.path.join(ROOT, "tools", "blender", "coral-reef.blend")


# ---------------------------------------------------------------------------
# Colour + material helpers
# ---------------------------------------------------------------------------

def _srgb_channel(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_linear(value: str) -> tuple[float, float, float]:
    value = value.lstrip("#")
    return tuple(_srgb_channel(int(value[i : i + 2], 16) / 255.0) for i in (0, 2, 4))


def mix(a: Sequence[float], b: Sequence[float], t: float) -> tuple[float, float, float]:
    t = max(0.0, min(1.0, t))
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, v))


def smoothstep(a: float, b: float, x: float) -> float:
    if a == b:
        return 0.0 if x < a else 1.0
    t = clamp((x - a) / (b - a))
    return t * t * (3.0 - 2.0 * t)


MATERIALS: dict[str, bpy.types.Material] = {}


def make_material(name: str, color: str, *, roughness: float = 0.82,
                  double_sided: bool = False) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    linear = hex_linear(color)
    bsdf.inputs["Base Color"].default_value = (*linear, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0.0
    mat.use_backface_culling = not double_sided
    mat.diffuse_color = (*linear, 1.0)
    MATERIALS[name] = mat
    return mat


def setup_materials() -> None:
    make_material("M_Seabed", "#ffffff", roughness=0.95)
    make_material("M_RockDeep", "#2e5b74")
    make_material("M_RockIndigo", "#574788")
    make_material("M_RockMauve", "#8a5b84")
    make_material("M_BrainPink", "#e85f8d")
    make_material("M_BrainOrange", "#f19547")
    make_material("M_BrainPurple", "#7b60c8")
    make_material("M_BrainTeal", "#25a999")
    make_material("M_BrainYellow", "#edc353")
    make_material("M_BranchPink", "#f36f98")
    make_material("M_BranchOrange", "#ff9a46")
    make_material("M_BranchYellow", "#ffcb57")
    make_material("M_BranchTeal", "#2ab6a2")
    make_material("M_BranchPurple", "#8261d2")
    make_material("M_BranchRed", "#e75f5d")
    make_material("M_TubeYellow", "#ffc04f")
    make_material("M_TubeOrange", "#f5883c")
    make_material("M_TubeRed", "#dd5667")
    make_material("M_FanPurple", "#a05bd1", double_sided=True)
    make_material("M_FanPink", "#e45b9a", double_sided=True)
    make_material("M_FanOrange", "#f29a4d", double_sided=True)
    make_material("M_FanTeal", "#2ebca8", double_sided=True)
    make_material("M_KelpGreen", "#2b9a75", double_sided=True)
    make_material("M_KelpLime", "#70c267", double_sided=True)
    make_material("M_KelpTeal", "#1d8c8e", double_sided=True)
    make_material("M_Starfish", "#f2954f")
    make_material("M_StarfishPink", "#e46c9c")


# ---------------------------------------------------------------------------
# Terrain / layout
# ---------------------------------------------------------------------------

X_MIN, X_MAX = -36.0, 36.0
Y_MIN, Y_MAX = -18.0, 42.0
TERRAIN_NX, TERRAIN_NY = 48, 48


def terrain_h(x: float, y: float) -> float:
    """Height in Blender units; +y is deeper into the scene."""
    h = (
        0.52 * math.sin(0.115 * x + 1.15) * math.cos(0.095 * y - 0.35)
        + 0.27 * math.sin(0.28 * x - 0.55) * math.cos(0.22 * y + 0.8)
        + 0.09 * math.sin(0.57 * x + 2.1) * math.cos(0.44 * y + 0.2)
    )
    # Keep the swimming clearing lower and calmer than the reef rim.
    h -= 0.28 * math.exp(-((x / 8.5) ** 2) - ((y - 6.0) / 11.0) ** 2)
    # The near edge lifts to fill the bottom of the frame with sand.
    h += 0.46 * smoothstep(-3.0, -16.0, y)
    h += 0.6 * smoothstep(19.0, 38.0, y)
    return h


def seat(x: float, y: float, lift: float = 0.0) -> Vector:
    return Vector((x, y, terrain_h(x, y) + lift))


def apply_vertex_colors(mesh: bpy.types.Mesh, colors: Sequence[Sequence[float]]) -> None:
    layer = mesh.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="POINT")
    for i, rgb in enumerate(colors):
        layer.data[i].color = (rgb[0], rgb[1], rgb[2], 1.0)
    mesh.color_attributes.active_color_index = 0
    mesh.color_attributes.render_color_index = 0


def link_object(mesh: bpy.types.Mesh, name: str, mats: Sequence[str]) -> bpy.types.Object:
    for mat_name in mats:
        mesh.materials.append(MATERIALS[mat_name])
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def build_seabed() -> bpy.types.Object:
    verts: list[tuple[float, float, float]] = []
    cols: list[tuple[float, float, float]] = []
    faces: list[tuple[int, int, int, int]] = []

    low = hex_linear("#1d526b")
    mid = hex_linear("#3d8387")
    high = hex_linear("#8cb09a")
    lit_sand = hex_linear("#b5c6a2")

    for iy in range(TERRAIN_NY + 1):
        y = Y_MIN + (Y_MAX - Y_MIN) * iy / TERRAIN_NY
        for ix in range(TERRAIN_NX + 1):
            x = X_MIN + (X_MAX - X_MIN) * ix / TERRAIN_NX
            z = terrain_h(x, y)
            verts.append((x, y, z))

            # Depth-based banding: hollows go blue-teal, crests go pale sand.
            t = clamp((z + 0.6) / 1.7)
            base = mix(low, mid, smoothstep(0.02, 0.55, t))
            base = mix(base, high, smoothstep(0.5, 0.95, t))
            clearing = math.exp(-((x / 9.0) ** 2) - ((y - 6.0) / 12.0) ** 2)
            base = mix(base, lit_sand, clearing * 0.52)
            # Fine mottling keeps the broad dunes from looking like plastic.
            mottle = 0.035 * math.sin(x * 1.37 + y * 0.93) + 0.025 * math.sin(x * 0.51 - y * 1.61)
            cols.append(tuple(clamp(c + mottle, 0.0, 1.0) for c in base))

    stride = TERRAIN_NX + 1
    for iy in range(TERRAIN_NY):
        for ix in range(TERRAIN_NX):
            a = iy * stride + ix
            b = a + 1
            c = b + stride
            d = a + stride
            faces.append((a, b, c, d))

    mesh = bpy.data.meshes.new("Seabed")
    mesh.from_pydata(verts, [], faces)
    mesh.update()

    uv = mesh.uv_layers.new(name="UVMap")
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            vi = mesh.loops[li].vertex_index
            vx, vy, _ = verts[vi]
            uv.data[li].uv = ((vx - X_MIN) / (X_MAX - X_MIN), (vy - Y_MIN) / (Y_MAX - Y_MIN))
            poly.use_smooth = True

    apply_vertex_colors(mesh, cols)

    seabed_mat = MATERIALS["M_Seabed"]
    nodes = seabed_mat.node_tree.nodes
    bsdf = nodes.get("Principled BSDF")
    vc = nodes.new("ShaderNodeVertexColor")
    vc.layer_name = "Col"
    vc.location = (-320, 120)
    seabed_mat.node_tree.links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])

    return link_object(mesh, "Seabed", ["M_Seabed"])


# ---------------------------------------------------------------------------
# Mesh builders
# ---------------------------------------------------------------------------

class Builder:
    """Accumulates closed low-poly islands into one mesh object."""

    def __init__(self, name: str, mat_names: Sequence[str]):
        self.name = name
        self.mat_names = list(mat_names)
        self.bm = bmesh.new()

    def finish(self, *, recalc: bool = True) -> bpy.types.Object:
        if recalc:
            bmesh.ops.recalc_face_normals(self.bm, faces=list(self.bm.faces))
        self.bm.normal_update()
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        return link_object(mesh, self.name, self.mat_names)


def append_bmesh(dst: bmesh.types.BMesh, src: bmesh.types.BMesh,
                 matrix: Matrix, mat_idx: int, smooth: bool) -> None:
    vmap = {}
    for v in src.verts:
        vmap[v] = dst.verts.new(matrix @ v.co)
    for f in src.faces:
        nf = dst.faces.new([vmap[v] for v in f.verts])
        nf.material_index = mat_idx
        nf.smooth = smooth


def add_ico(bm: bmesh.types.BMesh, center: Sequence[float], radii: Sequence[float],
            *, seed: float, mat_idx: int = 0, subdiv: int = 2, rough: float = 0.14,
            rot: Sequence[float] = (0.0, 0.0, 0.0), smooth: bool = False) -> None:
    """Add a lumpy, flat-shaded icosphere island."""
    tmp = bmesh.new()
    bmesh.ops.create_icosphere(tmp, subdivisions=subdiv, radius=1.0)
    for v in tmp.verts:
        n = v.co.normalized()
        bump = 1.0 + rough * (
            0.55 * math.sin(n.x * 3.4 + seed)
            + 0.35 * math.sin(n.y * 4.6 + seed * 1.37)
            + 0.25 * math.cos(n.z * 5.2 - seed * 0.83)
        )
        v.co = Vector((n.x * radii[0] * bump, n.y * radii[1] * bump, n.z * radii[2] * bump))
    matrix = Matrix.Translation(Vector(center)) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    append_bmesh(bm, tmp, matrix, mat_idx, smooth)
    tmp.free()


def add_tube(bm: bmesh.types.BMesh, p0: Sequence[float], p1: Sequence[float],
             r0: float, r1: float, mat_idx: int, *, sides: int = 5,
             cap0: bool = False, cap1: bool = False, smooth: bool = False) -> None:
    """A tapered, open-ended tube between two world points."""
    a = Vector(p0)
    b = Vector(p1)
    delta = b - a
    length = delta.length
    if length < 1e-6:
        return
    d = delta / length
    ref = Vector((0.0, 0.0, 1.0)) if abs(d.z) < 0.9 else Vector((0.0, 1.0, 0.0))
    u = d.cross(ref).normalized()
    v = d.cross(u).normalized()
    ring0 = []
    ring1 = []
    for i in range(sides):
        angle = math.tau * i / sides
        direction = u * math.cos(angle) + v * math.sin(angle)
        ring0.append(bm.verts.new(a + direction * r0))
        ring1.append(bm.verts.new(b + direction * r1))
    for i in range(sides):
        j = (i + 1) % sides
        face = bm.faces.new((ring0[i], ring1[i], ring1[j], ring0[j]))
        face.material_index = mat_idx
        face.smooth = smooth
    if cap0:
        face = bm.faces.new(tuple(ring0))
        face.material_index = mat_idx
        face.smooth = smooth
    if cap1:
        face = bm.faces.new(tuple(reversed(ring1)))
        face.material_index = mat_idx
        face.smooth = smooth


def bend(direction: Vector, angle: float, azimuth: float) -> Vector:
    d = direction.normalized()
    ref = Vector((0.0, 0.0, 1.0)) if abs(d.z) < 0.9 else Vector((0.0, 1.0, 0.0))
    u = d.cross(ref).normalized()
    v = d.cross(u).normalized()
    perp = u * math.cos(azimuth) + v * math.sin(azimuth)
    return (d * math.cos(angle) + perp * math.sin(angle)).normalized()


# ---------------------------------------------------------------------------
# Reef composition
# ---------------------------------------------------------------------------

# (x, y, centre z, radius x, radius y, radius z, seed, material index)
ROCKS = [
    # left wall
    (-14.3, 8.6, 4.5, 4.4, 3.9, 4.7, 1.0, 1),
    (-10.2, 4.8, 2.6, 3.4, 3.0, 3.2, 2.0, 0),
    (-8.2, 1.6, 1.4, 2.4, 2.1, 2.3, 3.0, 2),
    (-6.6, 3.5, 1.5, 1.7, 1.5, 1.8, 4.0, 1),
    (-7.2, 8.2, 2.9, 2.6, 2.2, 2.8, 5.0, 2),
    (-7.4, -3.6, 1.2, 2.4, 2.0, 2.4, 7.0, 1),
    (-10.4, -2.0, 1.3, 2.7, 2.4, 2.5, 8.0, 0),
    # left half of the cave arch
    (-16.0, 12.5, 5.0, 4.1, 3.5, 4.7, 9.0, 1),
    (-11.6, 13.0, 7.2, 3.4, 3.0, 3.5, 10.0, 0),
    (-7.2, 12.3, 8.7, 2.9, 2.6, 2.8, 11.0, 2),
    (-4.2, 12.2, 9.6, 2.1, 2.0, 1.9, 12.0, 1),
    # right wall
    (14.1, 8.0, 4.4, 4.5, 3.8, 4.6, 13.0, 1),
    (9.9, 4.1, 2.3, 3.2, 2.7, 2.9, 14.0, 2),
    (8.5, 0.7, 1.3, 2.3, 2.0, 2.3, 15.0, 0),
    (6.8, 3.4, 1.5, 1.7, 1.5, 1.9, 16.0, 1),
    (7.0, 7.6, 2.8, 2.5, 2.1, 2.7, 17.0, 2),
    (7.4, -3.6, 1.2, 2.4, 2.0, 2.5, 19.0, 1),
    (10.4, -2.6, 1.3, 2.7, 2.4, 2.4, 20.0, 0),
    # right half of the cave arch
    (15.8, 12.0, 5.0, 4.2, 3.5, 4.9, 21.0, 0),
    (11.0, 13.2, 7.2, 3.3, 3.0, 3.6, 22.0, 2),
    (6.8, 12.0, 8.7, 2.7, 2.4, 2.6, 23.0, 0),
    (4.0, 12.5, 9.7, 2.0, 1.9, 1.8, 24.0, 1),
    # fogged silhouettes in the back
    (-19.0, 21.0, 5.6, 6.5, 5.2, 6.2, 25.0, 0),
    (18.0, 22.0, 5.2, 6.0, 5.0, 5.8, 26.0, 1),
    (-3.5, 27.0, 5.0, 5.5, 4.6, 4.9, 27.0, 0),
    (5.5, 28.0, 4.8, 4.7, 4.1, 4.5, 28.0, 1),
]


def build_rocks() -> bpy.types.Object:
    builder = Builder("Rocks", ["M_RockDeep", "M_RockIndigo", "M_RockMauve"])
    for i, (x, y, z, rx, ry, rz, seed, mat_idx) in enumerate(ROCKS):
        add_ico(
            builder.bm,
            (x, y, z),
            (rx, ry, rz),
            seed=seed,
            mat_idx=mat_idx,
            subdiv=3 if rx > 3.6 else 2,
            rough=0.17,
            rot=(0.0, 0.0, seed * 0.77),
        )
    return builder.finish()


def build_coral_patches() -> bpy.types.Object:
    """Bright encrusting coral mounds scattered over the rock faces."""
    mats = ["M_BrainPink", "M_BrainOrange", "M_BrainPurple", "M_BrainTeal",
            "M_BrainYellow", "M_BranchTeal", "M_BranchPink"]
    builder = Builder("CoralPatches", mats)
    for i, (x, y, z, rx, ry, rz, seed, _mat_idx) in enumerate(ROCKS):
        rng = random.Random(700 + i)
        patch_count = 2 if rx > 2.5 else 1
        for k in range(patch_count):
            azimuth = rng.uniform(0.0, math.tau)
            nz = rng.uniform(0.48, 0.93)
            horizontal = math.sqrt(max(0.0, 1.0 - nz * nz))
            # Bias toward the camera-facing (-Y) half of each rock.
            ny = -abs(math.sin(azimuth)) * horizontal
            nx = math.cos(azimuth) * horizontal
            n = Vector((nx, ny, nz)).normalized()
            pos = Vector((x + n.x * rx * 0.95, y + n.y * ry * 0.95, z + n.z * rz * 0.95))
            blob = clamp(min(rx, rz) * rng.uniform(0.20, 0.34), 0.30, 0.82)
            add_ico(
                builder.bm,
                pos,
                (blob * 1.3, blob * 1.15, blob * 0.5),
                seed=seed + k * 3.1,
                mat_idx=rng.randrange(len(mats)),
                subdiv=1,
                rough=0.16,
                rot=(0.0, 0.0, rng.uniform(0.0, math.tau)),
            )
    return builder.finish()


def build_brain_corals() -> bpy.types.Object:
    mats = ["M_BrainPink", "M_BrainOrange", "M_BrainPurple", "M_BrainTeal", "M_BrainYellow"]
    builder = Builder("BrainCorals", mats)
    # (x, y, rx, ry, rz, material index, seed, lift, base z override or None)
    specs = [
        # the open left / right corridors
        (-4.30, 0.55, 1.00, 0.95, 0.78, 4, 0.10, 0.32, None),
        (-4.60, 1.85, 0.82, 0.78, 0.63, 1, 0.36, 0.28, None),
        (-4.70, -1.90, 0.92, 0.88, 0.72, 2, 0.62, 0.30, None),
        (-4.15, 5.85, 0.70, 0.66, 0.55, 0, 0.88, 0.20, None),
        (-4.15, 7.90, 0.70, 0.65, 0.55, 4, 1.14, 0.20, None),
        (4.35, 0.65, 1.00, 0.95, 0.78, 0, 1.40, 0.32, None),
        (4.55, 1.95, 0.83, 0.78, 0.63, 1, 1.66, 0.28, None),
        (4.70, -1.90, 0.94, 0.90, 0.72, 3, 1.92, 0.30, None),
        (4.20, 5.75, 0.72, 0.66, 0.55, 2, 2.18, 0.20, None),
        (4.15, 7.90, 0.68, 0.64, 0.54, 4, 2.44, 0.20, None),
        (-2.90, 8.90, 0.75, 0.70, 0.56, 3, 2.70, 0.22, None),
        (2.90, 9.00, 0.72, 0.68, 0.55, 1, 2.96, 0.22, None),
        # round coral heads seated on the rock tops
        (-8.40, 2.00, 1.20, 1.10, 0.86, 4, 3.22, 0.0, 2.95),
        (-10.30, 5.50, 1.15, 1.05, 0.82, 0, 3.48, 0.0, 4.95),
        (8.40, 1.50, 1.15, 1.07, 0.82, 3, 3.74, 0.0, 3.0),
        (10.20, 5.20, 1.05, 1.00, 0.80, 1, 4.00, 0.0, 4.15),
        (7.40, 8.40, 0.95, 0.90, 0.72, 2, 4.26, 0.0, 4.80),
        (-7.40, 12.20, 1.00, 0.95, 0.68, 4, 4.52, 0.0, 10.1),
        (7.25, 11.90, 0.98, 0.93, 0.68, 0, 4.78, 0.0, 9.7),
    ]
    for (x, y, rx, ry, rz, mat_idx, seed, lift, z_override) in specs:
        p = seat(x, y, lift) if z_override is None else Vector((x, y, z_override))
        add_ico(
            builder.bm,
            p,
            (rx, ry, rz),
            seed=seed,
            mat_idx=mat_idx,
            subdiv=2,
            rough=0.09,
        )
    return builder.finish()


def build_branch_corals() -> bpy.types.Object:
    mats = ["M_BranchPink", "M_BranchOrange", "M_BranchYellow", "M_BranchTeal",
            "M_BranchPurple", "M_BranchRed"]
    builder = Builder("BranchCorals", mats)

    # (x, y, base z override or None, height, mat index, seed)
    specs = [
        (-4.25, 2.50, None, 3.2, 0, 11),
        (-4.80, 4.95, None, 3.0, 1, 12),
        (-4.30, 6.85, None, 2.8, 2, 13),
        (-4.05, 8.75, None, 2.4, 4, 14),
        (-8.10, -0.85, None, 3.0, 3, 15),
        (-10.80, 1.05, None, 3.2, 1, 16),
        (-11.20, 5.60, 4.70, 2.8, 0, 17),
        (-8.20, 5.70, 4.00, 2.6, 2, 18),
        (-12.00, 9.40, 5.40, 3.0, 1, 19),
        (-5.60, 11.50, 9.80, 2.4, 1, 20),
        (5.80, 11.80, 9.90, 2.3, 0, 21),
        (-10.80, 13.00, 9.40, 2.4, 0, 23),
        (10.40, 12.80, 9.40, 2.4, 1, 24),
        (-2.80, 12.50, 10.20, 1.9, 3, 25),
        (2.20, 12.60, 10.20, 1.9, 2, 26),
        (4.25, 2.75, None, 3.3, 2, 27),
        (4.75, 4.95, None, 3.1, 0, 28),
        (4.25, 6.75, None, 2.8, 1, 29),
        (4.05, 8.75, None, 2.4, 3, 30),
        (9.50, 2.00, 3.10, 2.8, 4, 31),
        (11.00, 2.80, 4.00, 2.7, 3, 32),
        (12.40, 8.20, 7.60, 2.8, 2, 33),
    ]

    for (x, y, z_override, height, mat_idx, seed) in specs:
        rng = random.Random(seed)
        base = Vector((x, y, z_override if z_override is not None else terrain_h(x, y)))

        def branch(p: Vector, direction: Vector, length: float, radius: float, depth: int) -> None:
            end = p + direction * length
            add_tube(
                builder.bm, p, end, radius, radius * 0.68, mat_idx,
                sides=4, cap0=(depth == 0), cap1=(depth == 3),
            )
            if depth >= 3:
                return
            n_children = 2 if depth > 0 else 3
            phase = rng.random() * math.tau
            for k in range(n_children):
                azimuth = phase + math.tau * k / n_children + rng.uniform(-0.38, 0.38)
                angle = rng.uniform(0.32, 0.62) if depth > 0 else rng.uniform(0.2, 0.36)
                branch(
                    end,
                    bend(direction, angle, azimuth),
                    length * rng.uniform(0.6, 0.76),
                    max(0.022, radius * 0.66),
                    depth + 1,
                )

        branch(base, Vector((rng.uniform(-0.08, 0.08), rng.uniform(-0.05, 0.05), 1.0)).normalized(),
               height * 0.42, height * 0.07, 0)

    return builder.finish()


def add_sponge_cluster(builder: Builder, x: float, y: float, base_z: float | None,
                       scale: float, mat_idx: int, seed: int) -> None:
    rng = random.Random(seed)
    base = seat(x, y) if base_z is None else Vector((x, y, base_z))
    count = rng.randint(3, 5)
    sides = 8
    for k in range(count):
        angle = math.tau * k / count + rng.uniform(-0.3, 0.3)
        offset = Vector((math.cos(angle), math.sin(angle), 0.0)) * rng.uniform(0.15, 0.55) * scale
        center = base + offset
        height = rng.uniform(1.25, 2.65) * scale
        outer = rng.uniform(0.36, 0.52) * scale
        inner = outer * 0.62
        lean = Vector((rng.uniform(-0.26, 0.26), rng.uniform(-0.22, 0.22), 0.0)) * scale
        profiles = [
            (outer * 0.72, 0.0),
            (outer * 0.96, height * 0.58),
            (outer * 1.08, height),
            (inner * 1.08, height * 0.97),
            (inner * 0.9, height * 0.55),
            (inner * 0.5, height * 0.22),
        ]
        rings: list[list[bmesh.types.BMVert]] = []
        for r, z in profiles:
            ring = []
            c = center + lean * (z / height)
            for i in range(sides):
                ang = math.tau * i / sides
                ring.append(builder.bm.verts.new(c + Vector((math.cos(ang) * r, math.sin(ang) * r, z))))
            rings.append(ring)
        for ri in range(len(rings) - 1):
            ring_a, ring_b = rings[ri], rings[ri + 1]
            for i in range(sides):
                j = (i + 1) % sides
                face = builder.bm.faces.new((ring_a[i], ring_a[j], ring_b[j], ring_b[i]))
                face.material_index = mat_idx
                face.smooth = False
        # Close the dark throat so the cup reads as solid.
        throat = builder.bm.verts.new(center + lean * 0.2 + Vector((0.0, 0.0, height * 0.18)))
        last = rings[-1]
        for i in range(sides):
            j = (i + 1) % sides
            face = builder.bm.faces.new((last[i], last[j], throat))
            face.material_index = mat_idx
            face.smooth = False


def build_tube_sponges() -> bpy.types.Object:
    mats = ["M_TubeYellow", "M_TubeOrange", "M_TubeRed"]
    builder = Builder("TubeSponges", mats)
    specs = [
        (-4.45, -0.70, None, 1.00, 0, 31),
        (-4.70, 7.95, None, 0.85, 1, 32),
        (4.70, 3.05, None, 1.05, 1, 33),
        (4.65, 7.05, None, 0.95, 2, 34),
        (-8.90, 5.55, 4.95, 1.15, 1, 35),
        (9.00, 6.80, 4.85, 1.05, 0, 36),
        (-10.60, 3.60, 4.90, 1.05, 2, 37),
        (8.70, 0.15, 2.85, 1.00, 0, 38),
        (-3.55, 8.55, None, 0.8, 2, 39),
        (3.55, 8.35, None, 0.85, 1, 40),
    ]
    for x, y, base_z, scale, mat_idx, seed in specs:
        add_sponge_cluster(builder, x, y, base_z, scale, mat_idx, seed)
    return builder.finish(recalc=False)


def add_sea_fan(name: str, mat_name: str, x: float, y: float, height: float,
                seed: int, *, z_override: float | None = None) -> bpy.types.Object:
    rng = random.Random(seed)
    mat_idx = 0
    bm = bmesh.new()

    def fan_branch(px: float, pz: float, angle: float, length: float,
                   radius: float, depth: int) -> None:
        nx = px + math.sin(angle) * length
        nz = pz + math.cos(angle) * length
        add_tube(bm, (px, 0.0, pz), (nx, 0.0, nz), radius, radius * 0.62, mat_idx,
                 sides=3, cap0=(depth == 0), cap1=(depth == 4))
        if depth >= 4:
            return
        spread = rng.uniform(0.24, 0.42)
        fan_branch(nx, nz, angle - spread, length * rng.uniform(0.68, 0.8),
                   radius * 0.7, depth + 1)
        fan_branch(nx, nz, angle + spread, length * rng.uniform(0.68, 0.8),
                   radius * 0.7, depth + 1)
        if depth < 2:
            fan_branch(nx, nz, angle + rng.uniform(-0.1, 0.1),
                       length * 0.6, radius * 0.62, depth + 2)

    fan_branch(0.0, 0.0, 0.0, height * 0.28, height * 0.044, 0)
    obj = link_object(
        bpy.data.meshes.new(name),
        name,
        [mat_name],
    )
    bm.normal_update()
    bm.to_mesh(obj.data)
    bm.free()
    z = terrain_h(x, y) if z_override is None else z_override
    obj.location = (x, y, z - 0.05)
    obj.rotation_euler = (0.0, rng.uniform(-0.2, 0.2), rng.uniform(-0.25, 0.25))
    return obj


def build_sea_fans() -> list[bpy.types.Object]:
    specs = [
        ("Fan_0", "M_FanPurple", -4.55, 3.95, 4.8, 41, None),
        ("Fan_1", "M_FanOrange", -5.00, -2.70, 4.4, 42, None),
        ("Fan_2", "M_FanPink", 4.55, 3.55, 4.7, 43, None),
        ("Fan_3", "M_FanTeal", 5.10, -2.60, 4.4, 44, None),
        ("Fan_4", "M_FanPurple", -9.70, 4.60, 4.5, 45, 5.0),
        ("Fan_5", "M_FanPink", 9.30, 4.60, 4.5, 46, 4.2),
        ("Fan_6", "M_FanOrange", -3.50, 6.30, 3.9, 47, None),
        ("Fan_7", "M_FanTeal", 3.50, 6.10, 3.8, 48, None),
        ("Fan_8", "M_FanPink", -7.10, 12.10, 4.0, 49, 10.4),
        ("Fan_9", "M_FanTeal", 6.80, 12.05, 4.0, 50, 9.9),
    ]
    return [add_sea_fan(name, mat, x, y, h, seed, z_override=z) for name, mat, x, y, h, seed, z in specs]


def add_kelp(name: str, mats: Sequence[str], x: float, y: float, height: float,
             seed: int) -> bpy.types.Object:
    rng = random.Random(seed)
    bm = bmesh.new()
    for ribbon in range(rng.randint(2, 3)):
        phase = rng.uniform(0.0, math.tau)
        drift = rng.uniform(-0.16, 0.16)
        width0 = rng.uniform(0.30, 0.44) * (height / 5.5) ** 0.55
        amplitude = rng.uniform(0.45, 0.85) * (height / 6.0)
        y0 = rng.uniform(-0.15, 0.15)
        segments = 11
        left: list[bmesh.types.BMVert] = []
        right: list[bmesh.types.BMVert] = []
        for i in range(segments + 1):
            t = i / segments
            z = t * height
            cx = (
                drift
                + math.sin(z * 1.1 + phase) * amplitude * (t ** 1.35)
                + math.sin(z * 2.4 + phase * 0.7) * amplitude * 0.2 * t
            )
            taper = (1.0 - 0.78 * t ** 1.5) * (0.72 + 0.28 * math.sin(t * math.pi))
            half = width0 * taper
            left.append(bm.verts.new((cx - half, y0, z)))
            right.append(bm.verts.new((cx + half, y0, z)))
        for i in range(segments):
            face = bm.faces.new((left[i], right[i], right[i + 1], left[i + 1]))
            face.material_index = ribbon % len(mats)
    bm.normal_update()
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for mat_name in mats:
        mesh.materials.append(MATERIALS[mat_name])

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = (x, y, terrain_h(x, y) - 0.1)
    obj.rotation_euler = (0.0, 0.0, rng.uniform(-0.3, 0.3))
    return obj


def build_kelp() -> list[bpy.types.Object]:
    specs = [
        ("Kelp_0", -9.2, 5.1, 8.2, 51),
        ("Kelp_1", -10.4, 2.5, 6.9, 52),
        ("Kelp_2", 9.6, 3.8, 7.8, 53),
        ("Kelp_3", 8.9, 6.5, 6.9, 54),
        ("Kelp_4", -7.6, 7.0, 6.1, 55),
        ("Kelp_5", 6.9, 7.8, 6.3, 56),
        ("Kelp_6", -12.2, 10.0, 8.6, 57),
        ("Kelp_7", 12.4, 10.1, 8.8, 58),
        ("Kelp_8", -4.90, 6.40, 5.0, 59),
        ("Kelp_9", 4.90, 6.55, 4.8, 60),
        ("Kelp_10", -5.00, 1.30, 4.4, 61),
        ("Kelp_11", 5.00, 1.25, 4.2, 62),
    ]
    mats = ["M_KelpGreen", "M_KelpLime", "M_KelpTeal"]
    return [add_kelp(name, mats, x, y, h, seed) for name, x, y, h, seed in specs]


def add_starfish(name: str, mat_name: str, x: float, y: float, size: float,
                 rotation: float, seed: int) -> bpy.types.Object:
    rng = random.Random(seed)
    bm = bmesh.new()
    segments = 5
    top_center = bm.verts.new((0.0, 0.0, 0.2))
    bottom_center = bm.verts.new((0.0, 0.0, 0.0))
    top_ring: list[bmesh.types.BMVert] = []
    bottom_ring: list[bmesh.types.BMVert] = []
    for i in range(segments * 2):
        a = rotation + math.tau * i / (segments * 2)
        r = size * (1.0 if i % 2 == 0 else 0.43)
        jitter = 1.0 + rng.uniform(-0.07, 0.07) if i % 2 == 0 else 1.0
        px, py = math.cos(a) * r * jitter, math.sin(a) * r * jitter
        top_ring.append(bm.verts.new((px, py, 0.13 + 0.03 * (i % 2 == 0))))
        bottom_ring.append(bm.verts.new((px, py, 0.0)))
    for i in range(segments * 2):
        j = (i + 1) % (segments * 2)
        face_top = bm.faces.new((top_center, top_ring[i], top_ring[j]))
        face_top.material_index = 0
        face_side = bm.faces.new((top_ring[i], bottom_ring[i], bottom_ring[j], top_ring[j]))
        face_side.material_index = 0
        face_bottom = bm.faces.new((bottom_center, bottom_ring[j], bottom_ring[i]))
        face_bottom.material_index = 0
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.normal_update()
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = link_object(mesh, name, [mat_name])
    obj.location = seat(x, y, 0.04)
    return obj


def build_starfish() -> list[bpy.types.Object]:
    specs = [
        ("Starfish_0", "M_Starfish", 1.3, -1.8, 0.56, 0.36, 61),
        ("Starfish_1", "M_StarfishPink", -2.5, 1.4, 0.44, 1.1, 62),
        ("Starfish_2", "M_Starfish", 2.9, 5.1, 0.38, 2.3, 63),
    ]
    return [add_starfish(*s) for s in specs]


def add_preview_camera() -> None:
    cam_data = bpy.data.cameras.new("PreviewCamera")
    cam_data.lens = 24
    cam = bpy.data.objects.new("PreviewCamera", cam_data)
    bpy.context.collection.objects.link(cam)
    cam.location = (0.0, -14.0, 4.5)
    target = Vector((0.0, 4.0, 3.0))
    direction = target - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    cam_data.lens_unit = "FOV"
    cam_data.angle = math.radians(50.0)
    bpy.context.scene.camera = cam

    sun_data = bpy.data.lights.new("PreviewSun", type="SUN")
    sun_data.energy = 3.0
    sun = bpy.data.objects.new("PreviewSun", sun_data)
    bpy.context.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(35), 0.0, math.radians(-25))


def count_triangles() -> int:
    total = 0
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            total += sum(len(poly.vertices) - 2 for poly in obj.data.polygons)
    return total


def main() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    setup_materials()

    build_seabed()
    build_rocks()
    build_coral_patches()
    build_brain_corals()
    build_branch_corals()
    build_tube_sponges()
    build_sea_fans()
    build_kelp()
    build_starfish()
    add_preview_camera()

    # Friendly to someone opening the .blend in Blender's UI.
    scene = bpy.context.scene
    scene["asset"] = "coral-reef"
    scene["generator"] = "tools/blender/build_reef.py"

    bpy.context.scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.render.resolution_x = 1440
    scene.render.resolution_y = 900
    bpy.context.view_layer.update()

    os.makedirs(os.path.dirname(GLB_OUT), exist_ok=True)
    os.makedirs(os.path.dirname(BLEND_OUT), exist_ok=True)
    # Re-running the generator should overwrite, not leave coral-reef.blend1.
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_OUT)
    bpy.ops.export_scene.gltf(
        filepath=GLB_OUT,
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_vertex_color="ACTIVE",
        export_animations=False,
        export_cameras=False,
        export_lights=False,
        export_extras=False,
        use_selection=False,
    )
    print(f"[build_reef] wrote {GLB_OUT} ({os.path.getsize(GLB_OUT)} bytes)")
    print(f"[build_reef] wrote {BLEND_OUT}")
    print(f"[build_reef] triangles: {count_triangles()}")
    print(f"[build_reef] objects: {len([o for o in bpy.data.objects if o.type == 'MESH'])}")


if __name__ == "__main__":
    main()
