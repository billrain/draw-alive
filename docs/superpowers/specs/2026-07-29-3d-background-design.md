# 3D 背景层设计(Terrain3D)

日期:2026-07-29
状态:已获用户批准

> 2026-12-23 实现更新:3D 海床最终改为 **Blender 建模 → GLB → Three.js** 加载
> (`tools/blender/build_reef.py`、`public/scenes/coral-reef.glb`),不再使用下方
> 描述的纯程序化地形。双 canvas 叠放、懒加载、2D 静默回退、焦散与缓慢相机漂移
> 等架构决策仍然适用;实现见 `src/scenes/terrain3d.ts` 与 README「The 3D reef
> background」。

## 目标

在现有 PixiJS 生物层**下方**垫一层 Three.js 渲染的真 3D 海底背景,让场景有真实纵深感。生物保持 2D sprite(纸面画质感是核心体验,不动)。

## 已确认的需求决策

| 问题 | 决策 |
|------|------|
| 3D 化范围 | 只 3D 化**地形 + 水体 + 光**;现有 2D 气泡/水草/浮游颗粒/水面波纹带/暗角保留 |
| 性能目标 | **移动设备也要流畅**:低多边形、简单 shader、降分辨率渲染 |
| 相机 | **缓慢自动漂移**(周期 30–60s 的小振幅摇摆),不做鼠标/触摸视差 |
| 合成架构 | **双 canvas 叠加**(方案 A):Three.js canvas 在下,Pixi canvas 透明背景在上,浏览器 compositor 免费合成 |

被否决的方案:共享 WebGL 上下文(状态互相污染,脆弱)、Three 离屏渲染后 Pixi 每帧 Texture.from(多一次 GPU 拷贝,纯亏)。

## 架构与集成

Canvas 叠放(从下到上):

```
#stage   (Pixi canvas, backgroundAlpha: 0)  ← 生物、气泡、水草、颗粒、前景水草、水面带、暗角
#stage3d (Three.js canvas)                  ← 3D 地形、水体雾、体积光、焦散
body 底色 #04243f                            ← 3D 加载完成前的兜底
```

文件改动:

| 文件 | 改动 |
|------|------|
| `src/scenes/terrain3d.ts` | 新增。自包含 Three.js 层:`init(canvas)` / `update(dt)` / `resize(w,h)` / `dispose()`。不 import 任何 Pixi 模块 |
| `src/scenes/underwater.ts` | 修改。`mount()` 尝试 Terrain3D;成功则跳过被取代的 2D 元素,失败走现有 2D 全量路径 |
| `src/stage/world.ts` | Pixi `Application.init` 的 `background: "#04243f"` 改为透明 |
| `index.html` | 新增 `<canvas id="stage3d">`(在 `#stage` 之前) |
| `src/ui/style.css` | 两 canvas 绝对定位全屏叠放;`#stage3d` 在下、`pointer-events: none`;初始 `opacity: 0`,3D 就绪后过渡到 1 |
| `package.json` | 新增依赖 `three` 与 `@types/three` |

关键决策:

1. **`Scene` 接口不变**。`mount` 保持同步签名;Three.js 用动态 `import("three")` 异步加载,Terrain3D 内部 fire-and-forget 初始化,就绪后淡入。首屏不被 three(~150KB gz)阻塞。
2. **2D 背景代码不删除,成为可切换的兜底路径**(符合项目优雅降级不变量)。
3. **保留的 2D 元素**:气泡、浮游颗粒、背景/前景水草、水面波纹带、暗角 —— 悬浮在水中或贴画面前缘,与 3D 地形不冲突。
4. **移除的 2D 元素**(被 3D 取代,避免出现"两个海底"):水体渐变、神光、焦散光斑、海床剪影、2D 珊瑚。

## 3D 场景内容

**地形**
- 64×64 分段平面网格(约 8k 三角形),2–3 个倍频正弦/伪噪声顶点位移成沙丘起伏;相机前缘抬升,让画面底部被沙地填满
- 顶点着色(高处沙色、低处暗蓝绿),无贴图;`MeshLambertMaterial` + 1 平行光 + 1 半球光,无阴影
- 散布十余块低多边形礁石(压扁的 icosahedron)+ 几株低模珊瑚,颜色呼应现有 2D 珊瑚(暗红/青绿/紫)

**水体**
- `FogExp2` 指数雾,深蓝绿色 —— "水感"的主要来源
- scene 背景色取现有 2D 渐变中段(`#1e86b8` 附近),与 Pixi 透明层色调连贯

**体积光(神光)**
- 不做 raymarching(移动端太贵)。5–6 片竖直 additive 渐变平面做光束,随时间缓慢摆动、呼吸明暗
- 光束做 cylindrical billboard(只绕 Y 轴朝向相机),相机漂移时不穿帮,且产生真实视差

**焦散**
- canvas 程序生成可平铺焦散纹理(重叠亮环/细胞纹),作地形 lightMap/emissive;每帧轻微 UV 平移 + 缩放脉动

**相机**
- `PerspectiveCamera`,FOV ≈ 55°,水下潜水员视角,略俯视海床
- 位置:x/z 两个不同频率正弦叠加缓慢摇摆(周期 30–60s),y 轻微浮沉;lookAt 目标同步缓慢游走。振幅小 —— "随水流轻晃",不是巡游

**动画驱动**
- `UnderwaterScene.update(dt)` 调用 `terrain3d.update(dt)`,与 2D 氛围共用同一 ticker 时钟;标签页隐藏时一起停

## 性能预算(中端手机 60fps)

| 手段 | 具体值 |
|------|--------|
| 降分辨率渲染 | 实际像素 = `min(devicePixelRatio, 1.5) × 0.7`,CSS 放大全屏(柔和海底放大不糊) |
| 低多边形 | 地形 ~8k 三角形,全场景 < 15k |
| 便宜材质 | Lambert + 2 光源,无阴影无后处理 |
| 光束/焦散 | 静态几何 + UV 动画,无逐帧重建 |
| 暂停 | 只在 `update(dt)` 被调用时 render,不自己起 requestAnimationFrame;页面隐藏时 Pixi ticker 停 → 3D 自然停 |

## 错误处理与降级链(每环独立静默降级)

1. `import("three")` 失败 → 现有 2D 背景全量路径
2. `WebGLRenderer` 构造抛错(无 WebGL)→ 同上
3. 初始化中途失败 → `dispose()` 已建资源,移除 `#stage3d`,走 2D 路径
4. 运行中 `webglcontextlost` → 移除 canvas,切 2D 路径
5. three 加载期间:body 底色兜底,Pixi 正常跑;3D 就绪后 300ms 淡入

## 验证

项目无测试框架,不新增。

- `npm run typecheck` 与 `npm run build` 必须通过
- webapp-testing 技能(Playwright)截图验证:3D 正常渲染;模拟 WebGL 禁用走 2D 降级;窗口 resize 两 canvas 同步
- 手动目检:漂移不晕;2D 水草根部与 3D 海床前缘衔接自然;375×667 视口流畅

## 明确不做(YAGNI)

真体积光 raymarching;3D 鱼;鼠标/触摸视差;多主题 3D 抽象(Terrain3D 直接服务水下场景,出现第二个 3D 主题时再抽象)。
