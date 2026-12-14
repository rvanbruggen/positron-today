/**
 * Lists the models OpenRouter can route to, for the Settings dropdown — the
 * OpenRouter counterpart of /api/openai-models and /api/gemini-models.
 *
 * OpenRouter's model list is public, so the key is checked separately
 * (GET /api/v1/key) to make the "reachable" badge mean the key works, not just
 * that openrouter.ai is up.
 *
 * Unlike OpenAI and Gemini there is no shortlist: OpenRouter carries several
 * hundred models from dozens of vendors and changes weekly, so the list is
 * narrowed to what can answer a plain text chat completion and sent with
 * prices, and Settings offers it as a searchable field.
 */

import { openRouterBaseUrl } from "@/lib/llm";

/** Models OpenRouter serves inside Europe (in-region routing, Business plan and up). */
const EU_MODELS_ENDPOINT = "https://eu.openrouter.ai/api/v1/models";

interface OpenRouterModel {
  id: string;
  name?: string;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  pricing?: { prompt?: string; completion?: string };
  endpoints?: string[];
  is_open_weight?: boolean;
}

export interface OpenRouterModelOption {
  id: string;
  name: string;
  /** USD per 1M input tokens, or null when OpenRouter lists no price. */
  input: number | null;
  /** USD per 1M output tokens (thinking included), or null. */
  output: number | null;
  /** Weights are published (Qwen, Kimi, GLM, DeepSeek, Mistral, …). */
  open_weight: boolean;
  /** Served by OpenRouter's EU in-region routing (eu.openrouter.ai). */
  eu: boolean;
}

function perMillion(raw: string | undefined): number | null {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1000) / 1000 : null;
}

export async function GET() {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: "OPENROUTER_API_KEY is not set — add it to .env.local and restart the admin server." },
      { status: 400 }
    );
  }

  try {
    const base = openRouterBaseUrl();
    const [keyRes, modelsRes, euRes] = await Promise.all([
      fetch(`${base}/key`, {
        headers: { "Authorization": `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10_000),
      }),
      fetch(`${base}/models`, { signal: AbortSignal.timeout(10_000) }),
      // Best effort: without it the EU marker is simply not shown.
      fetch(EU_MODELS_ENDPOINT, { signal: AbortSignal.timeout(10_000) }).catch(() => null),
    ]);

    if (!keyRes.ok) {
      const text = await keyRes.text();
      return Response.json(
        { error: `OpenRouter rejected the key (${keyRes.status}): ${text.slice(0, 200)}` },
        { status: 502 }
      );
    }
    if (!modelsRes.ok) {
      const text = await modelsRes.text();
      return Response.json(
        { error: `OpenRouter responded with ${modelsRes.status}: ${text.slice(0, 200)}` },
        { status: 502 }
      );
    }

    const keyInfo = (await keyRes.json()).data ?? {};
    const data = await modelsRes.json();
    const euIds = new Set<string>();
    if (euRes?.ok) {
      try {
        for (const m of ((await euRes.json()).data ?? []) as OpenRouterModel[]) euIds.add(m.id);
      } catch { /* leave the EU markers off */ }
    }

    const models: OpenRouterModelOption[] = ((data.data ?? []) as OpenRouterModel[])
      // ":batch" variants are asynchronous and never answer a live request.
      .filter((m) => m.id && !m.id.endsWith(":batch"))
      // Text out only: image, audio and video generators cannot return a verdict.
      .filter((m) => {
        const out = m.architecture?.output_modalities;
        return !out || (out.length === 1 && out[0] === "text");
      })
      .filter((m) => !m.endpoints || m.endpoints.includes("/api/v1/chat/completions"))
      .map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        input: perMillion(m.pricing?.prompt),
        output: perMillion(m.pricing?.completion),
        open_weight: m.is_open_weight === true,
        eu: euIds.has(m.id),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

    return Response.json({
      ok: true,
      models,
      base_url: base,
      usage: typeof keyInfo.usage === "number" ? keyInfo.usage : null,
      limit_remaining: typeof keyInfo.limit_remaining === "number" ? keyInfo.limit_remaining : null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json(
      { error: `Cannot reach the OpenRouter API: ${message}` },
      { status: 503 }
    );
  }
}
