/**
 * Repeatable browser check for Draw Alive.
 *
 * Runs against a Vite dev server spawned on 127.0.0.1 and drives Playwright's
 * bundled Chromium headless (never the system browser) with
 * `--use-mock-keychain --password-store=basic`. Playwright is intentionally
 * NOT a package.json dependency: install it ad hoc before running:
 *
 *   npm install --no-save playwright@1.63.0
 *   node scripts/check.mjs [--case desktop-3d|desktop-2d|mobile-3d|mobile-2d]
 *                          [--out <dir>] [--port <port>]
 *
 * Output defaults to the git-ignored scripts/out/ directory; the test
 * drawing fixture lives in scripts/fixtures/test-drawing.png.
 *
 * It covers:
 *  - 1440x900 and 390x844 (touch) in WebGL/3D and --disable-webgl 2D fallback
 *  - creatures keep their colors under the CanvasRenderer fallback
 *  - tapping a creature startles it away, then normal cruising resumes
 *  - blank-water taps leave every creature alone
 *  - 10 rapid taps and edge taps stay bounded, on-screen, and recover
 *  - uploading test-drawing.png (with AI style off), clear, add, sound buttons
 *  - no new console errors, no /api requests, no horizontal overflow
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT = path.join(ROOT, "scripts", "out");
const TEST_DRAWING = path.join(ROOT, "scripts", "fixtures", "test-drawing.png");

const CASES = {
  "desktop-3d": {
    name: "desktop-3d",
    viewport: { width: 1440, height: 900 },
    touch: false,
    disableWebgl: false,
    screenshot: "desktop-1440x900-3d.png",
    fixedTapIndex: 0,
    clickShots: "desktop-1440x900-3d",
  },
  "desktop-2d": {
    name: "desktop-2d",
    viewport: { width: 1440, height: 900 },
    touch: false,
    disableWebgl: true,
    screenshot: "desktop-1440x900-no-webgl.png",
  },
  "mobile-3d": {
    name: "mobile-3d",
    viewport: { width: 390, height: 844 },
    touch: true,
    disableWebgl: false,
    screenshot: "mobile-390x844-3d.png",
  },
  "mobile-2d": {
    name: "mobile-2d",
    viewport: { width: 390, height: 844 },
    touch: true,
    disableWebgl: true,
    screenshot: "mobile-390x844-no-webgl.png",
  },
};

const args = process.argv.slice(2);
let outDir = process.env.CHECK_OUT || DEFAULT_OUT;
let port = Number(process.env.CHECK_PORT || 5188);
const selected = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") outDir = args[++i];
  else if (args[i] === "--port") port = Number(args[++i]);
  else if (args[i] === "--case") selected.push(args[++i]);
  else if (CASES[args[i]]) selected.push(args[i]);
}
const caseNames = selected.length ? selected : Object.keys(CASES);
for (const name of caseNames) {
  if (!CASES[name]) {
    console.error(`Unknown case: ${name}`);
    process.exit(2);
  }
}

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.error("Playwright is not installed. Run: npm install --no-save playwright@1.63.0");
  process.exit(2);
}
if (!existsSync(TEST_DRAWING)) {
  console.error(`Missing test drawing: ${TEST_DRAWING}`);
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
  return !!condition;
}

function startServer() {
  const bin = path.join(ROOT, "node_modules", ".bin", "vite");
  const child = spawn(bin, ["--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d.toString()));
  child.stderr.on("data", (d) => (log += d.toString()));
  return { child, getLog: () => log };
}

async function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  throw new Error("Vite dev server did not start in time");
}

async function killServer(server) {
  if (!server?.child || server.child.exitCode !== null) return;
  const pid = server.child.pid;
  try {
    if (process.platform !== "win32") process.kill(-pid, "SIGTERM");
    else server.child.kill("SIGTERM");
  } catch {
    /* already gone */
  }
  const start = Date.now();
  while (server.child.exitCode === null && Date.now() - start < 3000) await sleep(100);
  if (server.child.exitCode === null) {
    try {
      if (process.platform !== "win32") process.kill(-pid, "SIGKILL");
      else server.child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }
}

async function tapPoint(page, cfg, x, y) {
  if (cfg.touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function getEntries(page) {
  return page.evaluate(() => {
    const w = window.__drawAlive.world;
    return w.entries.map((e, i) => {
      const c = e.creature;
      const s = c.sprite;
      const b = s.getBounds();
      return {
        i,
        x: s.x,
        y: s.y,
        dir: c.dir,
        dartTime: c.dartTime,
        speed: c.cfg.speed,
        width: s.width,
        height: s.height,
        bbox: { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY },
      };
    });
  });
}

async function getEntry(page, index) {
  return page.evaluate((index) => {
    const w = window.__drawAlive.world;
    const c = w.entries[index]?.creature;
    if (!c) return null;
    const s = c.sprite;
    const b = s.getBounds();
    return {
      i: index,
      x: s.x,
      y: s.y,
      dir: c.dir,
      dartTime: c.dartTime,
      speed: c.cfg.speed,
      width: s.width,
      height: s.height,
      bbox: { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY },
      screenWidth: w.app.screen.width,
      screenHeight: w.app.screen.height,
    };
  }, index);
}

async function startSampler(page, index) {
  await page.evaluate((index) => {
    const w = window.__drawAlive.world;
    const rec = { frames: [], stop: false };
    window.__sampler = rec;
    const loop = () => {
      if (rec.stop) return;
      const c = w.entries[index]?.creature;
      if (c) {
        const s = c.sprite;
        const b = s.getBounds();
        rec.frames.push({
          t: performance.now(),
          x: s.x,
          y: s.y,
          dir: c.dir,
          dart: c.dartTime,
          minX: b.minX,
          maxX: b.maxX,
          minY: b.minY,
          maxY: b.maxY,
          screenW: w.app.screen.width,
          screenH: w.app.screen.height,
        });
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }, index);
}

async function stopSampler(page) {
  return page.evaluate(() => {
    window.__sampler.stop = true;
    return window.__sampler.frames;
  });
}

async function armClickTimestamp(page) {
  await page.evaluate(() => {
    window.__clickTs = 0;
    document
      .getElementById("stage")
      .addEventListener(
        "pointerdown",
        () => {
          window.__clickTs = performance.now();
        },
        { once: true, capture: true },
      );
  });
}

/** Maximum average horizontal speed over sliding >=100ms windows (robust to
 *  rAF/ticker timestamp alignment, unlike single-frame instantaneous speed). */
function maxWindowSpeed(frames, windowMs = 100) {
  let best = 0;
  for (let i = 0; i < frames.length; i++) {
    let j = i + 1;
    while (j < frames.length && frames[j].t - frames[i].t < windowMs) j++;
    if (j >= frames.length) break;
    const dt = (frames[j].t - frames[i].t) / 1000;
    const sp = Math.abs(frames[j].x - frames[i].x) / dt;
    if (sp > best) best = sp;
  }
  return best;
}

function analyzeTapFrames(frames, clickTs, baseSpeed) {
  const before = frames.filter((f) => f.t < clickTs - 5);
  const after = frames.filter((f) => f.t > clickTs + 5);
  if (before.length < 2) throw new Error("not enough baseline frames");
  if (after.length < 2) throw new Error("not enough post-click frames");
  const baseEnd = before[before.length - 1];
  const baseStart = before.find((f) => f.t >= baseEnd.t - 450) ?? before[0];
  const baseDt = (baseEnd.t - baseStart.t) / 1000;
  const baselineSpeed = baseDt > 0.05 ? Math.abs(baseEnd.x - baseStart.x) / baseDt : 0;

  const first = after[0];
  const dartFrames = after.filter((f) => f.t <= clickTs + 550);
  const dA = dartFrames[0] ?? first;
  const dB = dartFrames[dartFrames.length - 1] ?? first;
  const dDt = (dB.t - dA.t) / 1000;
  const dartDx = dB.x - dA.x;
  const dartAvgSpeed = dDt > 0 ? dartDx / dDt : 0;
  const dartRatio = baselineSpeed > 0 ? dartAvgSpeed / baselineSpeed : Infinity;

  const zeroIdx = frames.findIndex((f) => f.t > clickTs && f.dart <= 0);
  let recovered = null;
  if (zeroIdx >= 0) {
    const zeroT = frames[zeroIdx].t;
    const recFrames = frames.filter((f) => f.t >= zeroT + 80);
    if (recFrames.length >= 2) {
      const rA = recFrames[0];
      const endIdx = recFrames.findIndex((f) => f.t >= rA.t + 400);
      const rEnd = endIdx >= 0 ? recFrames[endIdx] : recFrames[recFrames.length - 1];
      const rDt = (rEnd.t - rA.t) / 1000;
      const rSpeed = rDt > 0.05 ? Math.abs(rEnd.x - rA.x) / rDt : 0;
      recovered = {
        speed: rSpeed,
        ratio: baselineSpeed > 0 ? rSpeed / baselineSpeed : Infinity,
        dartMax: Math.max(...recFrames.map((f) => f.dart)),
        frames: recFrames.length,
      };
    }
  }

  // Per-frame speed/bounds cap check.
  const maxAllowed = baseSpeed * (1 + 3.4) * 1.2 + 10;
  let maxFrameSpeed = 0;
  let outOfBounds = 0;
  let maxDart = 0;
  let nonFinite = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (![f.x, f.y, f.dart].every(Number.isFinite)) nonFinite++;
    maxDart = Math.max(maxDart, f.dart);
    if (f.minX < -0.6 || f.maxX > f.screenW + 0.6 || f.minY < -0.6 || f.maxY > f.screenH + 0.6) {
      outOfBounds++;
    }
    if (i > 0) {
      const dt = (f.t - frames[i - 1].t) / 1000;
      if (dt > 0.004) {
        const sp = Math.abs(f.x - frames[i - 1].x) / dt;
        if (sp > maxFrameSpeed) maxFrameSpeed = sp;
      }
    }
  }

  return {
    baselineSpeed: Math.round(baselineSpeed),
    dartDx: Math.round(dartDx),
    dartAvgSpeed: Math.round(dartAvgSpeed),
    dartRatio: Number(dartRatio.toFixed(2)),
    firstDirAfterClick: first.dir,
    recovered,
    maxFrameSpeed: Math.round(maxFrameSpeed),
    maxWindowSpeed: Math.round(maxWindowSpeed(frames)),
    maxAllowedSpeed: Math.round(maxAllowed),
    maxDart: Number(maxDart.toFixed(3)),
    outOfBounds,
    nonFinite,
    frames: frames.length,
  };
}

async function pickCreatureWithRightRoom(page, fixedIndex) {
  const predicate = (fixedIndex) => {
    const w = window.__drawAlive.world;
    const W = w.app.screen.width;
    const ok = (e) => {
      if (!e) return false;
      const c = e.creature;
      const s = c.sprite;
      if (c.dartTime > 0) return false;
      const margin = Math.min((s.width || 40) * 0.5 + 12, W * 0.5);
      const room = c.cfg.speed * 2.1 + 30;
      return s.x > margin + 45 && s.x < W - margin - room;
    };
    if (fixedIndex >= 0) return ok(w.entries[fixedIndex]);
    return w.entries.some(ok);
  };
  await page.waitForFunction(predicate, fixedIndex >= 0 ? fixedIndex : -1, { timeout: 25000 });
  return page.evaluate((fixedIndex) => {
    const w = window.__drawAlive.world;
    const W = w.app.screen.width;
    const ok = (e) => {
      if (!e) return false;
      const c = e.creature;
      const s = c.sprite;
      const margin = Math.min((s.width || 40) * 0.5 + 12, W * 0.5);
      const room = c.cfg.speed * 2.1 + 30;
      return s.x > margin + 45 && s.x < W - margin - room;
    };
    if (fixedIndex >= 0) return ok(w.entries[fixedIndex]) ? fixedIndex : -1;
    let best = -1;
    let bestX = Infinity;
    w.entries.forEach((e, i) => {
      if (ok(e) && e.creature.sprite.x < bestX) {
        bestX = e.creature.sprite.x;
        best = i;
      }
    });
    return best;
  }, fixedIndex >= 0 ? fixedIndex : -1);
}

async function tapMotionTest(page, cfg, caseCfg, label) {
  const fixed = caseCfg.fixedTapIndex ?? -1;
  const idx = await pickCreatureWithRightRoom(page, fixed);
  if (idx < 0) throw new Error("no creature with room found");
  await startSampler(page, idx);
  await sleep(450);
  if (caseCfg.clickShots) {
    await page.screenshot({ path: path.join(outDir, `${caseCfg.clickShots}-click-before.png`) });
  }
  const info = await getEntry(page, idx);
  await armClickTimestamp(page);
  // Click the left part of the fish; it should dart to the right.
  await tapPoint(page, cfg, info.x - info.width * 0.28, info.y);
  if (caseCfg.clickShots) {
    await sleep(380);
    await page.screenshot({ path: path.join(outDir, `${caseCfg.clickShots}-click-0.4s.png`) });
  } else {
    await sleep(250);
  }
  const clickTs = await page.evaluate(() => window.__clickTs);
  await page.waitForFunction(
    (i) => {
      const c = window.__drawAlive.world.entries[i]?.creature;
      return !!c && c.dartTime <= 0;
    },
    idx,
    { timeout: 8000 },
  );
  await sleep(caseCfg.clickShots ? 550 : 450);
  if (caseCfg.clickShots) {
    await page.screenshot({ path: path.join(outDir, `${caseCfg.clickShots}-click-recovered.png`) });
  }
  const frames = await stopSampler(page);
  const stats = analyzeTapFrames(frames, clickTs, info.speed);

  check(stats.firstDirAfterClick === 1, `${label}: fish should dart right after left-side tap, got dir=${stats.firstDirAfterClick}`);
  check(stats.dartDx > 8, `${label}: expected clear rightward dart displacement, got ${stats.dartDx}px`);
  check(stats.dartRatio > 1.4, `${label}: expected speed boost >1.4x baseline, got ${stats.dartRatio}x`);
  check(!!stats.recovered, `${label}: dart never ended / no recovery frames`);
  if (stats.recovered) {
    check(stats.recovered.dartMax <= 0.001, `${label}: dart still active during recovery (${stats.recovered.dartMax})`);
    check(
      stats.recovered.ratio > 0.5 && stats.recovered.ratio < 1.6,
      `${label}: speed should return near baseline, got ${stats.recovered.ratio}x`,
    );
  }
  check(stats.outOfBounds === 0, `${label}: creature left the viewport ${stats.outOfBounds} times`);
  check(stats.nonFinite === 0, `${label}: non-finite creature state`);
  check(
    stats.maxWindowSpeed <= stats.maxAllowedSpeed,
    `${label}: speed exceeded cap (${stats.maxWindowSpeed} > ${stats.maxAllowedSpeed})`,
  );
  return stats;
}

async function blankTapTest(page, cfg, label) {
  await page.evaluate(() => {
    window.__beforeBlank = window.__drawAlive.world.entries.map((e) => {
      const c = e.creature;
      return { dir: c.dir, dart: c.dartTime };
    });
  });
  const blank = await page.evaluate(() => {
    const w = window.__drawAlive.world;
    const boxes = w.entries.map((e) => e.creature.sprite.getBounds());
    const W = w.app.screen.width;
    const H = w.app.screen.height;
    for (let gy = 0.1; gy <= 0.75; gy += 0.05) {
      for (let gx = 0.08; gx <= 0.92; gx += 0.04) {
        const x = gx * W;
        const y = gy * H;
        if (y > H - 150) continue;
        const far = boxes.every(
          (b) => x < b.minX - 70 || x > b.maxX + 70 || y < b.minY - 70 || y > b.maxY + 70,
        );
        if (far) return { x, y };
      }
    }
    return null;
  });
  if (!blank) return { skipped: true };
  await page.evaluate(() => {
    window.__tapLog = [];
  });
  await tapPoint(page, cfg, blank.x, blank.y);
  await sleep(180);
  const res = await page.evaluate(() => {
    const w = window.__drawAlive.world;
    const log = window.__tapLog;
    const now = w.entries.map((e) => ({ dir: e.creature.dir, dart: e.creature.dartTime }));
    return { lastHit: log.length ? log[log.length - 1].hit : null, before: window.__beforeBlank, now };
  });
  check(res.lastHit === false, `${label}: blank-water tap registered as a hit`);
  check(
    res.now.every((c) => c.dart <= 0.001),
    `${label}: a creature started darting after blank-water tap`,
  );
  const dirChanged = res.now.filter((c, i) => res.before[i] && c.dir !== res.before[i].dir).length;
  // Normal wall bounces can flip direction; only a sudden dart would be a concern.
  check(dirChanged <= 1, `${label}: blank tap changed ${dirChanged} creature directions at once`);
  return { blank: { x: Math.round(blank.x), y: Math.round(blank.y) }, hit: res.lastHit };
}

async function repeatTapTest(page, cfg, label) {
  const idx = await pickCreatureWithRightRoom(page, -1);
  const info = await getEntry(page, idx);
  await startSampler(page, idx);
  await page.evaluate(() => {
    window.__tapLog = [];
  });
  let taps = 0;
  let attempts = 0;
  while (taps < 10 && attempts < 30) {
    attempts++;
    const cur = await getEntry(page, idx);
    // Tap near the body center; the deadzone keeps direction stable. Only
    // count taps that land on the moving fish (a fast fish can slip past the
    // pointer between reading its position and dispatching the tap).
    const before = await page.evaluate(() => window.__tapLog.length);
    await tapPoint(page, cfg, cur.x, cur.y);
    await sleep(20);
    const hit = await page.evaluate(
      (before) => window.__tapLog.slice(before).some((t) => t.hit),
      before,
    );
    if (hit) taps++;
  }
  await sleep(250);
  await page.waitForFunction(
    (i) => {
      const c = window.__drawAlive.world.entries[i]?.creature;
      return !!c && c.dartTime <= 0;
    },
    idx,
    { timeout: 8000 },
  );
  await sleep(450);
  const frames = await stopSampler(page);
  const hits = await page.evaluate(() => window.__tapLog.filter((t) => t.hit).length);

  const baseSpeed = info.speed;
  const maxAllowed = baseSpeed * (1 + 3.4) * 1.2 + 10;
  let maxFrameSpeed = 0;
  let outOfBounds = 0;
  let maxDart = 0;
  let nonFinite = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (![f.x, f.y, f.dart].every(Number.isFinite)) nonFinite++;
    maxDart = Math.max(maxDart, f.dart);
    if (f.minX < -0.6 || f.maxX > f.screenW + 0.6 || f.minY < -0.6 || f.maxY > f.screenH + 0.6) {
      outOfBounds++;
    }
    if (i > 0) {
      const dt = (f.t - frames[i - 1].t) / 1000;
      if (dt > 0.004) {
        const sp = Math.abs(f.x - frames[i - 1].x) / dt;
        if (sp > maxFrameSpeed) maxFrameSpeed = sp;
      }
    }
  }
  // Movement after dart: creature must not be stuck.
  let lastDartIdx = -1;
  for (let i = frames.length - 1; i >= 0; i--) {
    if (frames[i].dart > 0) {
      lastDartIdx = i;
      break;
    }
  }
  const tailStartT = lastDartIdx >= 0 ? frames[lastDartIdx].t + 80 : frames[0].t;
  const tail = frames.filter((f) => f.t >= tailStartT);
  const tailDt = (tail[tail.length - 1].t - tail[0].t) / 1000;
  const tailDist = Math.hypot(tail[tail.length - 1].x - tail[0].x, tail[tail.length - 1].y - tail[0].y);
  const tailDartMax = Math.max(...tail.map((f) => f.dart));
  const maxWinSpeed = maxWindowSpeed(frames);

  check(hits >= 10, `${label}: expected 10 rapid taps on the fish, got ${hits} hits in ${attempts} attempts`);
  check(maxWinSpeed <= maxAllowed, `${label}: speed exceeded cap (${Math.round(maxWinSpeed)} > ${Math.round(maxAllowed)})`);
  check(outOfBounds === 0, `${label}: rapid taps pushed creature offscreen (${outOfBounds} frames)`);
  check(nonFinite === 0, `${label}: non-finite state under rapid taps`);
  check(maxDart <= 0.66, `${label}: dart timer exceeded bound (${maxDart})`);
  check(tailDartMax <= 0.001, `${label}: still darting after rapid taps stopped (${tailDartMax})`);
  check(tailDt > 0.1 && tailDist > 4, `${label}: creature appears stuck after rapid taps (moved ${tailDist.toFixed(1)}px)`);
  return {
    idx,
    hits,
    attempts,
    maxFrameSpeed: Math.round(maxFrameSpeed),
    maxWindowSpeed: Math.round(maxWinSpeed),
    maxAllowedSpeed: Math.round(maxAllowed),
    maxDart: Number(maxDart.toFixed(3)),
    outOfBounds,
    tailDist: Number(tailDist.toFixed(1)),
  };
}

async function edgeTapTest(page, cfg, label, side) {
  const idx = await pickCreatureWithRightRoom(page, -1);
  const info = await getEntry(page, idx);
  // Place the creature flush against the chosen edge, heading into it.
  await page.evaluate(
    ({ idx, side }) => {
      const w = window.__drawAlive.world;
      const c = w.entries[idx].creature;
      const s = c.sprite;
      const margin = Math.min((s.width || 40) * 0.5 + 12, w.app.screen.width * 0.5);
      s.x = side === "left" ? margin + 0.5 : w.app.screen.width - margin - 0.5;
      c.baseY = w.app.screen.height * 0.45;
      s.y = c.baseY;
      c.dir = side === "left" ? -1 : 1;
    },
    { idx, side },
  );
  await sleep(120);
  const placed = await getEntry(page, idx);
  await startSampler(page, idx);
  await armClickTimestamp(page);
  // Click the outer side: the away direction points INTO the edge.
  const clickX = side === "left" ? placed.x + placed.width * 0.28 : placed.x - placed.width * 0.28;
  await tapPoint(page, cfg, clickX, placed.y);
  await sleep(400);
  const clickTs = await page.evaluate(() => window.__clickTs);
  await page.waitForFunction(
    (i) => {
      const c = window.__drawAlive.world.entries[i]?.creature;
      return !!c && c.dartTime <= 0;
    },
    idx,
    { timeout: 8000 },
  );
  await sleep(400);
  const frames = await stopSampler(page);
  const after = frames.filter((f) => f.t > clickTs + 5);
  let outOfBounds = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const f of frames) {
    if (f.minX < -0.6 || f.maxX > f.screenW + 0.6 || f.minY < -0.6 || f.maxY > f.screenH + 0.6) {
      outOfBounds++;
    }
    minX = Math.min(minX, f.x);
    maxX = Math.max(maxX, f.x);
  }
  const inwardDx = after.length >= 2 ? after[after.length - 1].x - after[0].x : 0;
  let lastDartIdx = -1;
  for (let i = frames.length - 1; i >= 0; i--) {
    if (frames[i].dart > 0) {
      lastDartIdx = i;
      break;
    }
  }
  const tailStartT = lastDartIdx >= 0 ? frames[lastDartIdx].t + 80 : frames[0].t;
  const tail = frames.filter((f) => f.t >= tailStartT);
  const tailDt = (tail[tail.length - 1].t - tail[0].t) / 1000;
  const tailDist = Math.abs(tail[tail.length - 1].x - tail[0].x);
  check(outOfBounds === 0, `${label} edge(${side}): creature went offscreen (${outOfBounds} frames)`);
  check(
    side === "left" ? minX >= -0.01 : maxX <= info.screenWidth + 0.01,
    `${label} edge(${side}): creature crossed viewport edge`,
  );
  const expectInward = side === "left" ? 1 : -1;
  check(
    Math.sign(inwardDx) === expectInward,
    `${label} edge(${side}): expected inward motion ${expectInward}, got dx=${inwardDx.toFixed(1)}`,
  );
  check(tailDt > 0.1 && tailDist > 3, `${label} edge(${side}): creature stuck after edge tap`);
  return {
    side,
    outOfBounds,
    minX: Number(minX.toFixed(1)),
    maxX: Number(maxX.toFixed(1)),
    inwardDx: Number(inwardDx.toFixed(1)),
    tailDist: Number(tailDist.toFixed(1)),
  };
}

async function checkCreatureColors(page) {
  const boxes = await page.evaluate(() => {
    const w = window.__drawAlive.world;
    w.app.ticker.stop();
    w.app.render();
    return w.entries.map((e, i) => {
      const b = e.creature.sprite.getBounds();
      return { i, minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };
    });
  });
  const baseShot = await page.screenshot({ type: "png" });
  const shots = [];
  for (let i = 0; i < boxes.length; i++) {
    await page.evaluate((i) => {
      const w = window.__drawAlive.world;
      const s = w.entries[i].creature.sprite;
      s.visible = false;
      w.app.render();
    }, i);
    shots.push(await page.screenshot({ type: "png" }));
    await page.evaluate((i) => {
      const w = window.__drawAlive.world;
      const s = w.entries[i].creature.sprite;
      s.visible = true;
      w.app.render();
    }, i);
  }
  await page.evaluate(() => {
    const w = window.__drawAlive.world;
    w.app.ticker.start();
  });

  const stats = await page.evaluate(
    async ({ base, shots, boxes }) => {
      const load = (b64) =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = "data:image/png;base64," + b64;
        });
      const baseImg = await load(base);
      const W = baseImg.naturalWidth;
      const H = baseImg.naturalHeight;
      const cBase = document.createElement("canvas");
      cBase.width = W;
      cBase.height = H;
      const xBase = cBase.getContext("2d", { willReadFrequently: true });
      xBase.drawImage(baseImg, 0, 0);
      const dBase = xBase.getImageData(0, 0, W, H).data;
      const scaleX = W / window.innerWidth;
      const scaleY = H / window.innerHeight;
      const results = [];
      for (let k = 0; k < shots.length; k++) {
        const box = boxes[k];
        const img = await load(shots[k]);
        const c = document.createElement("canvas");
        c.width = W;
        c.height = H;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, W, H).data;
        const x0 = Math.max(0, Math.floor(box.minX * scaleX));
        const y0 = Math.max(0, Math.floor(box.minY * scaleY));
        const x1 = Math.min(W - 1, Math.ceil(box.maxX * scaleX));
        const y1 = Math.min(H - 1, Math.ceil(box.maxY * scaleY));
        let diffCount = 0;
        let colored = 0;
        let whiteish = 0;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const idx = (y * W + x) * 4;
            const dr = Math.abs(dBase[idx] - d[idx]);
            const dg = Math.abs(dBase[idx + 1] - d[idx + 1]);
            const db = Math.abs(dBase[idx + 2] - d[idx + 2]);
            if (Math.max(dr, dg, db) > 45) {
              diffCount++;
              const r = dBase[idx];
              const g = dBase[idx + 1];
              const b = dBase[idx + 2];
              const mx = Math.max(r, g, b);
              const mn = Math.min(r, g, b);
              const sat = mx > 0 ? (mx - mn) / mx : 0;
              sumR += r;
              sumG += g;
              sumB += b;
              if (sat > 0.2 && mx > 50) colored++;
              if (mn > 175 && mx - mn < 45) whiteish++;
            }
          }
        }
        results.push({
          i: box.i,
          diffCount,
          colorRatio: diffCount ? Number((colored / diffCount).toFixed(2)) : 0,
          whiteRatio: diffCount ? Number((whiteish / diffCount).toFixed(2)) : 0,
          meanRGB: diffCount
            ? [Math.round(sumR / diffCount), Math.round(sumG / diffCount), Math.round(sumB / diffCount)]
            : null,
        });
      }
      return results;
    },
    {
      base: baseShot.toString("base64"),
      shots: shots.map((s) => s.toString("base64")),
      boxes,
    },
  );
  return stats;
}

async function uploadDrawing(page) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator("#add-btn").click()]);
  await chooser.setFiles(TEST_DRAWING);
  await page.waitForFunction(() => window.__drawAlive.world.entries.length === 4, null, { timeout: 15000 });
  await sleep(500);
}

async function runCase(browser, cfg, url) {
  const context = await browser.newContext({
    viewport: cfg.viewport,
    deviceScaleFactor: 1,
    hasTouch: cfg.touch,
    isMobile: cfg.touch,
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const apiRequests = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await context.route("**/api/**", (route) => {
    apiRequests.push(route.request().url());
    route.abort();
  });

  const result = { name: cfg.name, viewport: cfg.viewport, webgl: !cfg.disableWebgl, touch: cfg.touch };
  try {
    await page.goto(url, { waitUntil: "load" });
    await page.waitForFunction(
      () => window.__drawAlive && window.__drawAlive.world.entries.length >= 3,
      null,
      { timeout: 20000 },
    );

    if (cfg.disableWebgl) {
      await page.waitForFunction(() => !document.getElementById("stage3d"), null, { timeout: 20000 });
      await sleep(350);
    } else {
      await page.waitForFunction(
        () => window.__drawAlive.world.scene.terrain3d !== null,
        null,
        { timeout: 25000 },
      );
      await page.waitForFunction(
        () => {
          const c = document.getElementById("stage3d");
          return !!c && parseFloat(getComputedStyle(c).opacity) > 0.9;
        },
        null,
        { timeout: 8000 },
      );
      await sleep(500);
    }

    const env = await page.evaluate(() => {
      const w = window.__drawAlive.world;
      const stage = document.getElementById("stage");
      let canvas2d = false;
      try {
        canvas2d = !!stage.getContext("2d");
      } catch {
        canvas2d = false;
      }
      return {
        rendererType: w.app.renderer.type,
        canvas2d,
        stage3dPresent: !!document.getElementById("stage3d"),
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        countText: document.getElementById("count").textContent,
        entries: w.entries.length,
        terrain3d: !!w.scene.terrain3d,
        glowBlendMode: w.scene.glows?.[0]?.blendMode ?? null,
      };
    });
    result.env = env;
    if (cfg.disableWebgl) {
      check(env.rendererType === 4, `${cfg.name}: expected Pixi CanvasRenderer (4), got ${env.rendererType}`);
      check(env.canvas2d === true, `${cfg.name}: expected 2D canvas context in no-WebGL fallback`);
      check(env.stage3dPresent === false, `${cfg.name}: #stage3d should be removed without WebGL`);
      check(env.glowBlendMode !== "add", `${cfg.name}: additive glow blend must be disabled under CanvasRenderer`);
    } else {
      check(env.rendererType === 1, `${cfg.name}: expected Pixi WebGL renderer (1), got ${env.rendererType}`);
      check(env.stage3dPresent === true, `${cfg.name}: #stage3d missing in WebGL mode`);
      check(env.terrain3d === true, `${cfg.name}: 3D terrain did not become ready`);
      check(env.glowBlendMode === "add", `${cfg.name}: WebGL glow blend mode should stay additive, got ${env.glowBlendMode}`);
    }
    check(env.overflowX === false, `${cfg.name}: horizontal overflow detected`);
    check(env.entries === 3, `${cfg.name}: expected 3 resident creatures, got ${env.entries}`);

    // Instrument tapAt so tests can confirm hits/misses without changing behavior.
    await page.evaluate(() => {
      const w = window.__drawAlive.world;
      if (!w.__origTapAt) {
        w.__origTapAt = w.tapAt.bind(w);
        window.__tapLog = [];
        w.tapAt = (x, y) => {
          const hit = w.__origTapAt(x, y);
          window.__tapLog.push({ x, y, hit });
          return hit;
        };
      }
    });

    // Upload test drawing with AI off (no /api calls allowed).
    await page.selectOption("#ai-style", "off");
    await uploadDrawing(page);
    result.afterUploadCount = await page.locator("#count").textContent();

    // All four creatures must be colored (the no-WebGL regression).
    const colors = await checkCreatureColors(page);
    result.colors = colors;
    for (const c of colors) {
      check(c.diffCount > 60, `${cfg.name}: creature ${c.i} not visible in color check (${c.diffCount}px)`);
      check(
        c.colorRatio >= 0.15,
        `${cfg.name}: creature ${c.i} looks washed out/white (colorRatio=${c.colorRatio}, whiteRatio=${c.whiteRatio}, mean=${c.meanRGB})`,
      );
    }

    // Main screenshot for this situation (all four creatures including test drawing).
    await page.screenshot({ path: path.join(outDir, cfg.screenshot) });

    // Tap-to-dart with recovery (+ before/0.4s/recovered shots for desktop 3D).
    result.tap = await tapMotionTest(page, cfg, cfg, cfg.name);

    // Blank water tap does nothing.
    result.blank = await blankTapTest(page, cfg, cfg.name);

    // Rapid repeated taps + edge taps.
    result.repeat = await repeatTapTest(page, cfg, cfg.name);
    result.edgeLeft = await edgeTapTest(page, cfg, cfg.name, "left");
    result.edgeRight = await edgeTapTest(page, cfg, cfg.name, "right");

    // Clear button: back to the resident trio.
    if (cfg.touch) await page.locator("#clear-btn").tap();
    else await page.locator("#clear-btn").click();
    await page.waitForFunction(
      () => window.__drawAlive.world.entries.length === 3,
      null,
      { timeout: 15000 },
    );
    const afterClear = await page.locator("#count").textContent();
    result.afterClear = afterClear;
    check(afterClear.includes("3"), `${cfg.name}: clear should reset to 3 creatures, count="${afterClear}"`);

    // Add button: upload again through the file chooser.
    await page.selectOption("#ai-style", "off");
    await uploadDrawing(page);
    result.afterReAdd = await page.locator("#count").textContent();

    // Sound button toggles without error.
    if (cfg.touch) await page.locator("#sound-btn").tap();
    else await page.locator("#sound-btn").click();
    await page.waitForFunction(
      () => document.getElementById("sound-btn").textContent === "🔊",
      null,
      { timeout: 5000 },
    );
    if (cfg.touch) await page.locator("#sound-btn").tap();
    else await page.locator("#sound-btn").click();
    await page.waitForFunction(
      () => document.getElementById("sound-btn").textContent === "🔇",
      null,
      { timeout: 5000 },
    );
    result.soundToggled = true;
  } catch (err) {
    result.error = String(err?.stack || err);
    failures.push(`${cfg.name}: ${String(err?.message || err)}`);
    await page.screenshot({ path: path.join(outDir, `${cfg.name}-failure.png`) }).catch(() => {});
  }

  // Console error filtering: no-WebGL path logs expected THREE WebGL context errors.
  const expectedNoWebgl = [
    /THREE\.WebGLRenderer: A WebGL context could not be created/,
    /THREE\.WebGLRenderer: THREE\.WebGLRenderer: Error creating WebGL context/,
    /Error creating WebGL context/,
  ];
  const unexpectedConsole = consoleErrors.filter((text) =>
    cfg.disableWebgl ? !expectedNoWebgl.some((re) => re.test(text)) : true,
  );
  result.consoleErrors = consoleErrors;
  result.unexpectedConsoleErrors = unexpectedConsole;
  result.pageErrors = pageErrors;
  result.apiRequests = apiRequests;
  check(pageErrors.length === 0, `${cfg.name}: page errors: ${pageErrors.join(" | ")}`);
  check(
    unexpectedConsole.length === 0,
    `${cfg.name}: unexpected console errors: ${unexpectedConsole.join(" | ")}`,
  );
  check(apiRequests.length === 0, `${cfg.name}: unexpected /api requests: ${apiRequests.join(" | ")}`);

  await context.close();
  return result;
}

await mkdir(outDir, { recursive: true });
const baseUrl = `http://127.0.0.1:${port}/`;
const server = startServer();
const results = [];
let exitCode = 0;
try {
  await waitForServer(baseUrl);
  for (const name of caseNames) {
    const cfg = CASES[name];
    // --disable-webgl is a browser launch flag, so each case gets its own
    // Playwright-bundled Chromium with the required keychain flags.
    const args = ["--use-mock-keychain", "--password-store=basic"];
    if (cfg.disableWebgl) args.push("--disable-webgl");
    const browser = await chromium.launch({ headless: true, args });
    try {
      const res = await runCase(browser, cfg, baseUrl);
      results.push(res);
      const status = res.error ? "ERROR" : failures.some((f) => f.startsWith(`${name}:`)) ? "FAIL" : "OK";
      console.log(`[${status}] ${name}`);
    } finally {
      await browser.close();
    }
  }
} catch (err) {
  failures.push(`harness: ${String(err?.stack || err)}`);
  console.error("Harness failed:", err);
} finally {
  await killServer(server);
}

const report = { timestamp: new Date().toISOString(), cases: results, failures };
await writeFile(path.join(outDir, "check-results.json"), JSON.stringify(report, null, 2));
if (failures.length) {
  exitCode = 1;
  console.error("\nFAILURES:");
  for (const f of failures) console.error(" - " + f);
} else {
  console.log(`\nAll ${caseNames.length} case(s) passed. Screenshots + check-results.json in ${outDir}`);
}
process.exit(exitCode);
