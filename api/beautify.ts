/**
 * Serverless proxy for Qwen-Image-Edit (Alibaba DashScope / Model Studio).
 *
 * Holds the DASHSCOPE_API_KEY server-side so it never reaches the browser.
 * Takes a child's drawing, asks Qwen to beautify it while preserving the
 * original shapes, and returns the result as a base64 data URL (we fetch
 * the temporary OSS link here so the client dodges CORS and 24h expiry).
 *
 * Runs two ways from one file:
 *   - Production: dropped in `api/` → auto-detected as a Vercel Node function.
 *   - Local dev:  mounted at /api/beautify by the Vite middleware (see
 *     vite.config.ts), so `npm run dev` works with DASHSCOPE_API_KEY in .env.
 *
 * If no key is configured it returns 503 so the frontend can gracefully fall
 * back to plain (non-AI) cutout — the app still works for contributors
 * without a key.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

const BASE_URL = process.env.DASHSCOPE_BASE_URL || "https://dashscope-intl.aliyuncs.com";
const MODEL = process.env.QWEN_IMAGE_MODEL || "qwen-image-edit";
const ENDPOINT = `${BASE_URL}/api/v1/services/aigc/multimodal-generation/generation`;

// Refinement-only wording: asking the model to "transform into a creature"
// invites it to redraw a different animal. The child must still recognize
// their own drawing, so we ask for cleanup, not reinterpretation.
const DEFAULT_PROMPT =
  "Clean up and refine this child's drawing while preserving it exactly. " +
  "Keep the original outline, shapes, proportions, pose, colors and composition " +
  "unchanged — every element stays in the same position. Only smooth the existing " +
  "lines, make the coloring more even, and add very soft shading. Keep the " +
  "hand-drawn children's picture-book charm. Plain solid white background. " +
  "Do not redraw or reinterpret the subject, and do not add or remove any body " +
  "parts, objects, characters, or text.";

const NEGATIVE_PROMPT =
  "different animal, different creature, redesigned character, changed pose, " +
  "extra limbs, extra objects, new elements, photo, realistic, 3d render, " +
  "complex background, scenery, drop shadow, text, watermark, signature, " +
  "extra creatures, blurry, low quality";

interface BeautifyBody {
  image?: string; // data URL (data:image/...;base64,...)
  prompt?: string;
}

async function readJsonBody(req: IncomingMessage & { body?: unknown }): Promise<BeautifyBody> {
  if (req.body) {
    return typeof req.body === "string" ? JSON.parse(req.body) : (req.body as BeautifyBody);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as BeautifyBody) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

/** Call Qwen-Image-Edit and return the beautified image as a data URL. */
export async function runBeautify(
  apiKey: string,
  imageDataUrl: string,
  prompt: string,
): Promise<string> {
  const requestBody = {
    model: MODEL,
    input: {
      messages: [
        {
          role: "user",
          content: [{ image: imageDataUrl }, { text: prompt }],
        },
      ],
    },
    // prompt_extend lets DashScope rewrite/expand the prompt, which adds
    // creative drift — exactly what we don't want. Keep our wording verbatim.
    parameters: { negative_prompt: NEGATIVE_PROMPT, watermark: false, prompt_extend: false },
  };

  const resp = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(120_000),
  });

  if (!resp.ok) {
    throw new Error(`DashScope ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  }

  const json = (await resp.json()) as {
    output?: { choices?: Array<{ message?: { content?: Array<{ image?: string }> } }> };
  };
  const url = json.output?.choices?.[0]?.message?.content?.find((c) => c.image)?.image;
  if (!url) {
    throw new Error(`no image in response: ${JSON.stringify(json).slice(0, 300)}`);
  }

  // Pull the temporary OSS image down and inline it as base64.
  const imgResp = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!imgResp.ok) throw new Error(`fetch result image ${imgResp.status}`);
  const buf = Buffer.from(await imgResp.arrayBuffer());
  const contentType = imgResp.headers.get("content-type") || "image/png";
  return `data:${contentType};base64,${buf.toString("base64")}`;
}

export default async function handler(
  req: IncomingMessage & { method?: string; body?: unknown },
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method_not_allowed" });
    return;
  }

  const apiKey = process.env.DASHSCOPE_API_KEY;
  if (!apiKey) {
    // No key configured → tell the client to fall back to plain cutout.
    sendJson(res, 503, { error: "ai_unavailable" });
    return;
  }

  let body: BeautifyBody;
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { error: "invalid_json" });
    return;
  }

  if (!body.image) {
    sendJson(res, 400, { error: "missing_image" });
    return;
  }

  try {
    const image = await runBeautify(apiKey, body.image, body.prompt || DEFAULT_PROMPT);
    sendJson(res, 200, { image });
  } catch (err) {
    sendJson(res, 502, { error: "beautify_failed", message: String(err) });
  }
}
