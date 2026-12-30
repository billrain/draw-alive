import { fileToImageData } from "./ingest/ingest";
import { removeBackground } from "./cutout/cutout";
import { beautify } from "./ai/beautify";
import { detectFaceSign } from "./ai/facing";
import type { BeautifyStyle } from "./ai/styles";
import { Ambience } from "./audio/ambience";
import { UnderwaterScene } from "./scenes/underwater";
import { World } from "./stage/world";
import { imageDataToStorageDataURL, imageDataToTexture } from "./stage/texture";

// Startup lives inside an async function (not a top-level await): the
// production build splits Pixi's renderer into chunks that import back from
// this entry. A top-level await would deadlock that circular chunk graph.
async function boot(): Promise<void> {
  const canvas = document.getElementById("stage") as HTMLCanvasElement;
  const addBtn = document.getElementById("add-btn") as HTMLButtonElement;
  const clearBtn = document.getElementById("clear-btn") as HTMLButtonElement;
  const fileInput = document.getElementById("file-input") as HTMLInputElement;
  const aiStyle = document.getElementById("ai-style") as HTMLSelectElement;
  const threshold = document.getElementById("threshold") as HTMLInputElement;
  const thresholdRow = document.getElementById("threshold-row") as HTMLLabelElement;
  const countEl = document.getElementById("count") as HTMLSpanElement;
  const hint = document.getElementById("hint") as HTMLDivElement;

  const ADD_LABEL = "＋ 添加我的画";

  /** The instruction hint stays until the first USER drawing arrives —
   *  the resident starter creatures don't count. */
  let hasUserDrawings = false;

  /** Briefly flash a message in the top hint banner. */
  function flashHint(text: string): void {
    hint.textContent = text;
    hint.classList.remove("hidden");
    window.clearTimeout((flashHint as { t?: number }).t);
    (flashHint as { t?: number }).t = window.setTimeout(() => {
      if (hasUserDrawings) hint.classList.add("hidden");
    }, 3200);
  }

  /** Below this surviving fraction we assume the cutout ate the whole drawing. */
  const MIN_COVERAGE = 0.02;

  const world = new World(new UnderwaterScene());
  world.onCountChange = (total, userDrawn) => {
    hasUserDrawings = userDrawn > 0;
    countEl.textContent = `${total} 只生物`;
    hint.classList.toggle("hidden", hasUserDrawings);
  };

  await world.init(canvas);

  // Tap/click a creature to startle it away. The HUD sits above the canvas
  // in its own stacking layer, so its buttons never reach this listener.
  canvas.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const size = world.size;
    world.tapAt(
      ((event.clientX - rect.left) / rect.width) * size.width,
      ((event.clientY - rect.top) / rect.height) * size.height,
    );
  });

  // Dev-only handle so the browser check script can inspect live creatures.
  if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) {
    (window as unknown as { __drawAlive?: { world: World } }).__drawAlive = { world };
  }

  addBtn.addEventListener("click", () => fileInput.click());
  clearBtn.addEventListener("click", () => world.clear());

  // The cutout-tolerance slider only matters when the photo is cut out
  // directly; with AI beautify the model returns a clean white background.
  const syncThresholdVisibility = () => {
    thresholdRow.classList.toggle("hidden", aiStyle.value !== "off");
  };
  aiStyle.addEventListener("change", syncThresholdVisibility);
  syncThresholdVisibility();

  const soundBtn = document.getElementById("sound-btn") as HTMLButtonElement;
  const ambience = new Ambience();
  soundBtn.addEventListener("click", async () => {
    // Toggling inside the click handler satisfies the browser's
    // user-gesture requirement for starting audio.
    if (ambience.enabled) {
      ambience.disable();
      soundBtn.textContent = "🔇";
    } else {
      await ambience.enable();
      soundBtn.textContent = "🔊";
    }
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = ""; // allow re-picking the same file
    if (!file) return;

    addBtn.disabled = true;
    try {
      const source = await fileToImageData(file);

      // Optional AI beautify in the user-picked style. Falls back to the
      // original on any problem so a drawing is never lost (and so
      // contributors without a key still work).
      let working = source;
      let faceSign: 1 | -1 | undefined;
      const style = aiStyle.value as BeautifyStyle | "off";
      if (style !== "off") {
        addBtn.textContent = "✨ 美化中…";
        // Detect orientation on the ORIGINAL drawing in parallel with beautify
        // (beautify preserves the pose), so the creature swims head-first.
        const facingPromise = detectFaceSign(source);
        try {
          const beautified = await beautify(source, world.promptFor(style));
          if (beautified) {
            working = beautified;
          } else {
            // 503: no API key configured. Disable AI and tell the user once.
            aiStyle.value = "off";
            aiStyle.disabled = true;
            syncThresholdVisibility(); // slider becomes relevant again
            flashHint("未配置 AI 密钥，已用普通抠图（见 README 配置 DASHSCOPE_API_KEY）");
          }
        } catch (err) {
          console.error("beautify failed, using original drawing", err);
          flashHint("AI 美化失败，已用原图 🐟");
        }
        faceSign = (await facingPromise) ?? undefined; // null/unknown → default
      }

      addBtn.textContent = "处理中…";
      const cut = removeBackground(working, Number(threshold.value));

      // If the cutout removed (almost) everything, keep the working image so
      // the child's drawing never vanishes.
      const image = cut.coverage < MIN_COVERAGE ? working : cut.image;

      const texture = imageDataToTexture(image);
      const dataUrl = imageDataToStorageDataURL(image); // compact copy for persistence
      const motion = world.motionFor();
      world.add({ texture, dataUrl, faceSign, ...motion });
      ambience.pop(); // a little "blub" as the creature enters (no-op if muted)
    } catch (err) {
      console.error("failed to add drawing", err);
      alert("这张图没能加进来，换一张试试？");
    } finally {
      addBtn.disabled = false;
      addBtn.textContent = ADD_LABEL;
    }
  });
}

void boot();
