import { fileToImageData } from "./ingest/ingest";
import { removeBackground } from "./cutout/cutout";
import { beautify } from "./ai/beautify";
import { UnderwaterScene } from "./scenes/underwater";
import { World } from "./stage/world";
import { imageDataToStorageDataURL, imageDataToTexture } from "./stage/texture";

const canvas = document.getElementById("stage") as HTMLCanvasElement;
const addBtn = document.getElementById("add-btn") as HTMLButtonElement;
const clearBtn = document.getElementById("clear-btn") as HTMLButtonElement;
const fileInput = document.getElementById("file-input") as HTMLInputElement;
const aiToggle = document.getElementById("ai-toggle") as HTMLInputElement;
const threshold = document.getElementById("threshold") as HTMLInputElement;
const countEl = document.getElementById("count") as HTMLSpanElement;
const hint = document.getElementById("hint") as HTMLDivElement;

const ADD_LABEL = "＋ 添加我的画";

/** Briefly flash a message in the top hint banner. */
function flashHint(text: string): void {
  hint.textContent = text;
  hint.classList.remove("hidden");
  window.clearTimeout((flashHint as { t?: number }).t);
  (flashHint as { t?: number }).t = window.setTimeout(() => {
    if (Number(countEl.textContent?.replace(/\D/g, "")) > 0) hint.classList.add("hidden");
  }, 3200);
}

/** Below this surviving fraction we assume the cutout ate the whole drawing. */
const MIN_COVERAGE = 0.02;

const world = new World(new UnderwaterScene());
world.onCountChange = (n) => {
  countEl.textContent = `${n} 只生物`;
  hint.classList.toggle("hidden", n > 0);
};

await world.init(canvas);

addBtn.addEventListener("click", () => fileInput.click());
clearBtn.addEventListener("click", () => world.clear());

fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  fileInput.value = ""; // allow re-picking the same file
  if (!file) return;

  addBtn.disabled = true;
  try {
    const source = await fileToImageData(file);

    // Optional AI beautify: turn the rough drawing into a polished creature
    // that fits the scene. Falls back to the original on any problem so a
    // drawing is never lost (and so contributors without a key still work).
    let working = source;
    if (aiToggle.checked) {
      addBtn.textContent = "✨ 美化中…";
      try {
        const beautified = await beautify(source, world.aiPrompt);
        if (beautified) {
          working = beautified;
        } else {
          // 503: no API key configured. Disable AI and tell the user once.
          aiToggle.checked = false;
          aiToggle.disabled = true;
          flashHint("未配置 AI 密钥，已用普通抠图（见 README 配置 DASHSCOPE_API_KEY）");
        }
      } catch (err) {
        console.error("beautify failed, using original drawing", err);
        flashHint("AI 美化失败，已用原图 🐟");
      }
    }

    addBtn.textContent = "处理中…";
    const cut = removeBackground(working, Number(threshold.value));

    // If the cutout removed (almost) everything, keep the working image so
    // the child's drawing never vanishes.
    const image = cut.coverage < MIN_COVERAGE ? working : cut.image;

    const texture = imageDataToTexture(image);
    const dataUrl = imageDataToStorageDataURL(image); // compact copy for persistence
    const motion = world.motionFor();
    world.add({ texture, dataUrl, ...motion });
  } catch (err) {
    console.error("failed to add drawing", err);
    alert("这张图没能加进来，换一张试试？");
  } finally {
    addBtn.disabled = false;
    addBtn.textContent = ADD_LABEL;
  }
});
