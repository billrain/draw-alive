/**
 * Serverless proxy for orientation detection via Qwen-VL (Alibaba
 * DashScope, OpenAI-compatible mode). Given a drawing, it asks the vision
 * model which way the creature's head/front points so the tank can flip
 * the sprite to swim head-first instead of backwards.
 *
 * Shares DASHSCOPE_API_KEY with the beautify proxy; returns 503 when no key
 * is set so the client falls back to the default facing. Runs as a Vercel
 * Node function in prod and via the Vite dev middleware locally.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

const BASE_URL = process.env.DASHSCOPE_BASE_URL || "https://dashscope-intl.aliyuncs.com";
const MODEL = process.env.QWEN_VL_MODEL || "qwen-vl-max";
const ENDPOINT = `${BASE_URL}/compatible-mode/v1/chat/completions`;

const QUESTION =
  "This image shows a single creature or character (an animal, fish, bird, " +
  "person, or vehicle) on a plain background. Which way does its head or " +
  "front point? Reply with ONLY one word: 'left', 'right', or 'unknown' " +
  "(use unknown if it faces the viewer or you cannot tell).";

type Facing = "left" | "right" | "unknown";

interface Body {
  image?: string;
}

async function readJsonBody(req: IncomingMessage & { body?: unknown }): Promise<Body> {
  if (req.body) return typeof req.body === "string" ? JSON.parse(req.body) : (req.body as Body);
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as Body) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

function parseFacing(text: string): Facing {
  const t = text.toLowerCase();
  const hasLeft = /\bleft\b/.test(t);
  const hasRight = /\bright\b/.test(t);
  if (hasLeft && !hasRight) return "left";
  if (hasRight && !hasLeft) return "right";
  return "unknown";
}

export async function detectFacing(apiKey: string, imageDataUrl: string): Promise<Facing> {
  const resp = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: imageDataUrl } },
            { type: "text", text: QUESTION },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!resp.ok) {
    throw new Error(`DashScope ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  }

  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return parseFacing(json.choices?.[0]?.message?.content ?? "");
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
    sendJson(res, 503, { error: "ai_unavailable" });
    return;
  }

  let body: Body;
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
    const facing = await detectFacing(apiKey, body.image);
    sendJson(res, 200, { facing });
  } catch (err) {
    sendJson(res, 502, { error: "detect_failed", message: String(err) });
  }
}
