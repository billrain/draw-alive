# 素材来源与许可

本文件记录仓库内随应用发布的图片与 3D 素材的来源。未确认的信息一律标为“未知”，不做推测。

## `public/scenes/underwater-cavern-v2.webp`

- **来源：** 由项目所有者用 AI 生成。
- **确认：** 所有者于 2026-12-30 确认。
- **生成工具：** 未知。
- **许可 / 授权条款：** 未知。

## `public/scenes/coral-reef.glb`

- **来源：** 由 `tools/blender/build_reef.py` 生成，可用 Blender 4.5 LTS 无界面模式复现：

  ```bash
  blender --background --factory-startup --python tools/blender/build_reef.py
  ```

- **说明：** 脚本只使用 Blender 自带 Python 与 glTF 导出器，不引用任何外部模型或贴图；导出内容为几何体与材质数据（无贴图、无动画）。运行时的对象命名约定见 `tools/blender/README.md`。
- **同源文件：** `tools/blender/coral-reef.blend` 由同一脚本生成。
- **许可 / 授权条款：** 随本仓库按根目录 `LICENSE`（MIT，Copyright 2026 draw-alive contributors）发布；无单独的作者或许可声明。

## 其他随仓库发布的素材

### `public/creatures/*.png`（`clownfish.png`、`turtle.png`、`lobster.png`）

- **来源：** 据 `src/creatures/defaults.ts` 注释，由项目自己的“sketch → Qwen photo-style → cutout”流程生成。
- **原始草图作者 / 来源：** 未知。
- **许可 / 授权条款：** 未知。

### `docs/screenshots/*.webp`（`reef-3d-desktop.webp`、`reef-3d-mobile.webp`）

- **来源：** 未知。
- **许可 / 授权条款：** 未知。
