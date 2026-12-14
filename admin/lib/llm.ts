/**
 * LLM provider abstraction.
 *
 * Five implementations:
 *   - AnthropicProvider   — calls the Anthropic API (current default)
 *   - OllamaProvider      — calls a local Ollama instance via its OpenAI-compatible API
 *   - OpenAIProvider      — calls the OpenAI ChatGPT API
 *   - GeminiProvider      — calls the Google Gemini API via its OpenAI-compatible endpoint
 *   - OpenRouterProvider  — calls any model OpenRouter routes to ("vendor/model" ids)
 *
 * Use getFilterProvider() / getSummariseProvider() to get the right provider
 * based on the current settings (read from DB at call time, so changes apply immediately).
 */

import Anthropic from "@anthropic-ai/sdk";
import { getSettings, type LLMSettings } from "./settings";
import { withRetry } from "@/lib/retry";

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

export interface ClassifyResult {
  fits: boolean;
  reason: string;
  category?: string;   // rejection category slug, present only when fits === false
  score?: number;      // positivity score 1-10, present when the LLM returns one
  // English preview translation, present when buildFilterPrompt was called with
  // translateToEnglish=true (i.e. the source language is not en/nl/fr).
  preview_title_en?: string;
  preview_snippet_en?: string;
}

export interface LLMProvider {
  /** Which provider and model this instance calls — recorded in the decision log. */
  readonly name: "anthropic" | "ollama" | "openai" | "gemini" | "openrouter";
  readonly model: string;

  /** Binary classification — used for the positivity filter. */
  classify(prompt: string, systemPrompt?: string): Promise<ClassifyResult>;

  /**
   * Free-form generation — used for summarisation. Returns raw text.
   * `temperature` is applied only where the model accepts it; omit it to keep
   * each provider's default.
   */
  generate(prompt: string, systemPrompt?: string, maxTokens?: number, temperature?: number, options?: GenerateOptions): Promise<string>;
}

export interface GenerateOptions {
  /**
   * Thinking depth / token spend, for Claude models that support it. Ignored
   * elsewhere. Cheap, high-volume tasks (story matching) run at "low".
   */
  effort?: "low" | "medium" | "high";
}

// ---------------------------------------------------------------------------
// Anthropic implementation
// ---------------------------------------------------------------------------

const anthropic = new Anthropic();

/**
 * Claude models from the 4.6 generation onward reject `temperature` (and the
 * other sampling parameters) with a 400. Older ones still accept it, and the
 * filter relies on temperature 0 for stable verdicts, so it is sent only where
 * it is valid rather than dropped everywhere.
 */
function acceptsSampling(model: string): boolean {
  return !/^claude-(fable-5|mythos-5|opus-(5|4-[678])|sonnet-(5|4-6)|haiku-5)/.test(model);
}

/**
 * `output_config.effort` is accepted from Opus 4.5 / Sonnet 4.6 onward, and on
 * Haiku 5.5; Haiku 4.5 rejects it.
 */
function acceptsEffort(model: string): boolean {
  return /^claude-(fable-5|mythos-5|opus-(5|4-[5678])|sonnet-(5|4-6)|haiku-5)/.test(model);
}

/**
 * Pull the answer text out of a response.
 *
 * Thinking-enabled models put a `thinking` block first, so `content[0]` is not
 * reliably the answer — on Claude Opus 5, where thinking is on by default,
 * reading `content[0].text` yields undefined.
 */
function textOf(message: { content: Array<{ type: string; text?: string }> }): string {
  return message.content
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("")
    .trim();
}

const ANTHROPIC_MODELS: Record<string, string> = {
  "claude-haiku-4-5-20251001": "claude-haiku-4-5-20251001",
  "claude-haiku-5-5": "claude-haiku-5-5",
  "claude-sonnet-5": "claude-sonnet-5",
  "claude-sonnet-5-5": "claude-sonnet-5-5",
  "claude-opus-5": "claude-opus-5",
  "claude-opus-5-5": "claude-opus-5-5",
  "claude-fable-5-2": "claude-fable-5-2",
};

class AnthropicProvider implements LLMProvider {
  readonly name = "anthropic" as const;

  constructor(readonly model: string) {}

  async classify(prompt: string): Promise<ClassifyResult> {
    const message = await anthropic.messages.create({
      model: this.model,
      // Thinking models spend part of the budget before writing any text, so a
      // 200-token cap would truncate the verdict away entirely.
      max_tokens: acceptsSampling(this.model) ? 600 : 2000,
      ...(acceptsSampling(this.model) ? { temperature: 0 } : {}),
      messages: [{ role: "user", content: prompt }],
    });
    return parseClassifyResponse(textOf(message));
  }

  async generate(prompt: string, systemPrompt?: string, maxTokens = 1200, temperature?: number, options?: GenerateOptions): Promise<string> {
    const message = await anthropic.messages.create({
      model: this.model,
      max_tokens: maxTokens,
      ...(temperature !== undefined && acceptsSampling(this.model) ? { temperature } : {}),
      ...(options?.effort && acceptsEffort(this.model) ? { output_config: { effort: options.effort } } : {}),
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: [{ role: "user", content: prompt }],
    });
    return textOf(message);
  }
}

// ---------------------------------------------------------------------------
// Ollama implementation (OpenAI-compatible /v1/chat/completions endpoint)
// ---------------------------------------------------------------------------

class OllamaProvider implements LLMProvider {
  readonly name = "ollama" as const;

  constructor(
    readonly model: string,
    private baseUrl: string,
  ) {}

  private get endpoint() {
    return `${this.baseUrl.replace(/\/$/, "")}/v1/chat/completions`;
  }

  async classify(prompt: string): Promise<ClassifyResult> {
    const raw = await this.callOllama(prompt, undefined, 120, 0);
    return parseClassifyResponse(raw);
  }

  async generate(prompt: string, systemPrompt?: string, maxTokens = 1200, temperature = 0.3): Promise<string> {
    return this.callOllama(prompt, systemPrompt, maxTokens, temperature);
  }

  private async callOllama(
    userPrompt: string,
    systemPrompt: string | undefined,
    maxTokens: number,
    temperature: number,
  ): Promise<string> {
    const messages: { role: string; content: string }[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: userPrompt });

    return withRetry(async () => {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          messages,
          max_tokens: maxTokens,
          stream: false,
          options: { temperature },
        }),
        signal: AbortSignal.timeout(120_000),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Ollama error ${res.status}: ${text.slice(0, 200)}`);
      }

      const data = await res.json();
      return (data.choices?.[0]?.message?.content ?? "").trim();
    }, { label: `Ollama ${this.model}`, baseDelayMs: 1000 });
  }
}

// ---------------------------------------------------------------------------
// OpenAI implementation
// ---------------------------------------------------------------------------

class OpenAIProvider implements LLMProvider {
  readonly name = "openai" as const;
  private readonly endpoint = "https://api.openai.com/v1/chat/completions";

  constructor(readonly model: string) {}

  async classify(prompt: string): Promise<ClassifyResult> {
    const raw = await this.call(prompt, undefined, 200, 0);
    return parseClassifyResponse(raw);
  }

  async generate(prompt: string, systemPrompt?: string, maxTokens = 1200, temperature = 0.3): Promise<string> {
    return this.call(prompt, systemPrompt, maxTokens, temperature);
  }

  private async call(
    userPrompt: string,
    systemPrompt: string | undefined,
    maxTokens: number,
    temperature: number,
  ): Promise<string> {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY is not set in .env.local");

    const messages: { role: string; content: string }[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: userPrompt });

    // OpenAI reasoning models reject `max_tokens` (they need
    // `max_completion_tokens`) and any `temperature` other than the default.
    // That is the o-series and, since GPT-5, every gpt-<5 or later> model —
    // confirmed against gpt-6-luna on 1 October 2026. Detect by prefix so
    // future releases work too.
    const gptMajor = /^gpt-(\d+)/i.exec(this.model);
    const isReasoningModel =
      /^o[1-9]/i.test(this.model) || (gptMajor !== null && Number(gptMajor[1]) >= 5);
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
    };
    if (isReasoningModel) {
      body.max_completion_tokens = maxTokens;
    } else {
      body.max_tokens = maxTokens;
      body.temperature = temperature;
    }

    return withRetry(async () => {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`OpenAI error ${res.status}: ${text.slice(0, 200)}`);
      }

      const data = await res.json();
      return (data.choices?.[0]?.message?.content ?? "").trim();
    }, { label: `OpenAI ${this.model}`, baseDelayMs: 1000 });
  }
}

// ---------------------------------------------------------------------------
// Gemini implementation (OpenAI-compatible /v1beta/openai endpoint)
// ---------------------------------------------------------------------------

/**
 * Gemini models always think: Google documents that reasoning cannot be turned
 * off for 2.5 Pro or for any Gemini 3 model, and the thinking tokens come out
 * of the same output budget as the answer — the same trap the Anthropic
 * provider hits on thinking models (see acceptsSampling above).
 *
 * So every call asks for the lowest reasoning effort and adds this headroom on
 * top of the budget the caller asked for. Callers keep expressing the length of
 * the *answer* they want, exactly as they do for the other providers.
 *
 * Measured against the live API, the risk is real but model-dependent: a
 * one-article classify on gemini-3.5-flash-lite finished inside a bare
 * 200-token cap, while gemini-pro-latest on a ranking prompt hit
 * finish_reason "length" after 7 output tokens without the headroom and
 * completed in 134 with it.
 */
const GEMINI_THINKING_HEADROOM = 2048;

class GeminiProvider implements LLMProvider {
  private readonly endpoint =
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
  readonly name = "gemini" as const;

  constructor(readonly model: string) {}

  async classify(prompt: string): Promise<ClassifyResult> {
    const { text, finish } = await this.call(prompt, undefined, 200, 0);
    // A verdict cut off mid-JSON is worse than no verdict: parseClassifyResponse
    // would find no object, fall back to scanning for "YES", and file the
    // article as a rejection. Measured on gemini-pro-latest without headroom, a
    // truncated reply came back as 13 characters of an opening fence — enough
    // to parse as NO. Fail instead, so withRetry retries and the pipeline's
    // attempts counter can hold the article for a later run.
    if (finish === "length") {
      throw new Error(
        `Gemini ${this.model} truncated the verdict (finish_reason: length) — raise the token budget.`,
      );
    }
    return parseClassifyResponse(text);
  }

  async generate(prompt: string, systemPrompt?: string, maxTokens = 1200, temperature = 0.3, options?: GenerateOptions): Promise<string> {
    // Deliberately tolerant of finish_reason "length" here, unlike classify:
    // the batch classifier parses per verdict, so a truncated reply still
    // yields every complete answer before the cut (see classify-batch.ts).
    // `effort` maps onto Gemini's own reasoning_effort, which takes the same
    // three names, so a caller asking Claude to think harder asks Gemini too.
    const { text } = await this.call(prompt, systemPrompt, maxTokens, temperature, options?.effort);
    return text;
  }

  private async call(
    userPrompt: string,
    systemPrompt: string | undefined,
    maxTokens: number,
    temperature: number,
    effort: GenerateOptions["effort"] = "low",
  ): Promise<{ text: string; finish: string }> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set in .env.local");

    const messages: { role: string; content: string }[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: userPrompt });

    return withRetry(async () => {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          max_tokens: maxTokens + GEMINI_THINKING_HEADROOM,
          temperature,
          reasoning_effort: effort,
        }),
        signal: AbortSignal.timeout(120_000),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Gemini error ${res.status}: ${text.slice(0, 200)}`);
      }

      const data = await res.json();
      const content = (data.choices?.[0]?.message?.content ?? "").trim();
      const finish = data.choices?.[0]?.finish_reason ?? "unknown";

      // An empty answer means the model spent the entire budget on thinking.
      // Failing loudly beats returning "" — the classify parser would read that
      // as a rejection, and summarisation would store an empty summary.
      if (!content) {
        throw new Error(
          `Gemini ${this.model} returned no text (finish_reason: ${finish}) — ` +
          `the answer was likely crowded out by thinking tokens.`,
        );
      }
      return { text: content, finish };
    }, { label: `Gemini ${this.model}`, baseDelayMs: 1000 });
  }
}

// ---------------------------------------------------------------------------
// OpenRouter implementation (OpenAI-compatible /api/v1/chat/completions)
// ---------------------------------------------------------------------------

/**
 * OpenRouter fronts every vendor behind one OpenAI-compatible endpoint, with
 * model ids of the form "vendor/model" (anthropic/claude-sonnet-5,
 * qwen/qwen4-35b-a3b, moonshotai/kimi-k3.1-pro, …).
 *
 * The vendor quirks the native providers handle do not go away by routing:
 *
 *   - Claude 4.6+ and OpenAI GPT-5+/o-series reject a non-default
 *     temperature, so it is sent only to models known to accept it.
 *   - Open-weight models publish their own recommended sampling settings
 *     (Qwen and GLM: temperature 1 for their thinking models). Where a model
 *     publishes a default temperature, ours is left out so the host applies
 *     the recommended one; forcing 0 on those models risks repetition loops.
 *   - Almost every open-weight model reasons by default, and several default
 *     to their deepest level (Kimi K3/K3.1 and GLM: "max"). Every non-Claude
 *     call therefore sends a reasoning effort: the caller's, else the task's
 *     default (see OPENROUTER_TASK_EFFORT), mapped onto the levels the model
 *     actually supports. Claude only gets one when the caller asks, because
 *     OpenRouter turns it into extended thinking, which would otherwise be
 *     off (and billed).
 *   - Reasoning tokens count against max_tokens, so every call adds headroom,
 *     and an empty reply or a classify verdict cut off at "length" fails
 *     loudly instead of being read as a rejection.
 *   - Some hosts return the reasoning inline as <think>…</think> in the
 *     answer. It is stripped before parsing: the batch classifier reads every
 *     {…} in the reply as a verdict, so braces inside reasoning would become
 *     false verdicts.
 *
 * Which host serves an open-weight model matters as much as the model: the
 * same weights run anywhere from 4-bit to bf16. Host preferences (Settings →
 * OpenRouter host settings, default in lib/settings.ts) are sent with every
 * call as `provider`.
 */
const OPENROUTER_THINKING_HEADROOM = 4096;

/** Base URL, e.g. https://eu.openrouter.ai/api/v1 for in-region (EU) routing. */
export function openRouterBaseUrl(): string {
  return (process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "");
}

/**
 * Default reasoning effort per task for non-Claude models. Filter and folding
 * are short, high-volume judgements; summaries are writing, not reasoning;
 * Necessary Negativity is the one open judgement call.
 */
const OPENROUTER_TASK_EFFORT: Record<LLMTask, ReasoningEffort> = {
  filter: "low",
  fold: "low",
  summarise: "low",
  neverskip: "high",
};

type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
const EFFORT_ORDER: ReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

interface OpenRouterModelMeta {
  supportedEfforts?: ReasoningEffort[];
  defaultTemperature?: number;
  /**
   * Request parameters at least one host accepts. With require_parameters on,
   * sending one no host supports filters out every host (404), so reasoning
   * and temperature are only sent where listed.
   */
  params?: Set<string>;
}

let modelMetaCache: { at: number; byId: Map<string, OpenRouterModelMeta> } | null = null;
let modelMetaPending: Promise<Map<string, OpenRouterModelMeta>> | null = null;
const MODEL_META_TTL_MS = 60 * 60_000;

/**
 * What each model publishes about its reasoning levels and recommended
 * sampling, from OpenRouter's public model list. Cached for an hour; if the
 * list cannot be fetched the provider carries on without it (sending the
 * requested effort as-is and the caller's temperature).
 */
async function getModelMeta(id: string): Promise<OpenRouterModelMeta | undefined> {
  const bare = id.replace(/:.*$/, "");
  if (modelMetaCache && Date.now() - modelMetaCache.at < MODEL_META_TTL_MS) {
    return modelMetaCache.byId.get(bare);
  }
  modelMetaPending ??= (async () => {
    try {
      const res = await fetch(`${openRouterBaseUrl()}/models`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const data = await res.json();
      const byId = new Map<string, OpenRouterModelMeta>();
      for (const m of data.data ?? []) {
        const efforts = m.reasoning?.supported_efforts;
        const temp = m.default_parameters?.temperature;
        const params = m.supported_parameters;
        byId.set(m.id, {
          supportedEfforts: Array.isArray(efforts) ? efforts : undefined,
          defaultTemperature: typeof temp === "number" ? temp : undefined,
          params: Array.isArray(params) ? new Set<string>(params) : undefined,
        });
      }
      modelMetaCache = { at: Date.now(), byId };
      return byId;
    } catch (err) {
      console.warn(`[openrouter] model list unavailable, using request defaults: ${err instanceof Error ? err.message : err}`);
      // Do not retry on every call while OpenRouter's list is down.
      modelMetaCache = { at: Date.now() - MODEL_META_TTL_MS + 5 * 60_000, byId: modelMetaCache?.byId ?? new Map() };
      return modelMetaCache.byId;
    } finally {
      modelMetaPending = null;
    }
  })();
  return (await modelMetaPending).get(bare);
}

/**
 * Map a requested effort onto the levels a model supports — e.g. "medium" on
 * Kimi (max/high/low/none) or "low" on Mistral Large (high/none). Picks the
 * nearest level; a tie goes to the cheaper one.
 */
function resolveEffort(requested: ReasoningEffort, supported?: ReasoningEffort[]): ReasoningEffort {
  if (!supported || supported.length === 0 || supported.includes(requested)) return requested;
  const want = EFFORT_ORDER.indexOf(requested);
  let best = supported[0];
  let bestDist = Infinity;
  for (const s of supported) {
    const i = EFFORT_ORDER.indexOf(s);
    if (i < 0) continue;
    const dist = Math.abs(i - want);
    if (dist < bestDist || (dist === bestDist && i < EFFORT_ORDER.indexOf(best))) {
      best = s;
      bestDist = dist;
    }
  }
  return best;
}

/** Remove inline reasoning some hosts put in the answer text. */
export function stripReasoning(text: string): string {
  let out = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  // A host that strips the opening tag leaves "reasoning…</think>answer".
  const close = out.toLowerCase().lastIndexOf("</think>");
  if (close >= 0) out = out.slice(close + "</think>".length);
  // An unclosed <think> means the answer never started.
  const open = out.toLowerCase().indexOf("<think>");
  if (open >= 0) out = out.slice(0, open);
  return out.trim();
}

/** Whether a "vendor/model" id accepts a non-default temperature. */
function openRouterAcceptsTemperature(model: string): boolean {
  const [vendor, rest = ""] = model.split("/", 2);
  const bare = rest.replace(/:.*$/, "");
  if (vendor === "anthropic") {
    // OpenRouter writes versions with dots (claude-opus-4.7); the Anthropic
    // check expects the API's dashes (claude-opus-4-7).
    return acceptsSampling(bare.replace(/\./g, "-"));
  }
  if (vendor === "openai") {
    const gptMajor = /^gpt-(\d+)/i.exec(bare);
    return !(/^o[1-9]/i.test(bare) || (gptMajor !== null && Number(gptMajor[1]) >= 5));
  }
  return true;
}

/** Parse the stored host preferences; invalid JSON is ignored with a warning. */
function parseProviderPrefs(raw: string): Record<string, unknown> | undefined {
  if (!raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length > 0) {
      return parsed;
    }
  } catch {
    console.warn("[openrouter] host settings are not valid JSON — ignored");
  }
  return undefined;
}

class OpenRouterProvider implements LLMProvider {
  readonly name = "openrouter" as const;

  constructor(
    readonly model: string,
    private readonly taskEffort: ReasoningEffort,
    private readonly providerPrefs?: Record<string, unknown>,
  ) {}

  async classify(prompt: string): Promise<ClassifyResult> {
    const { text, finish } = await this.call(prompt, undefined, 600, 0);
    // Same reasoning as GeminiProvider.classify: a truncated verdict would be
    // parsed as a rejection, so fail and let withRetry / the attempts counter
    // try again later.
    if (finish === "length") {
      throw new Error(
        `OpenRouter ${this.model} truncated the verdict (finish_reason: length) — raise the token budget.`,
      );
    }
    return parseClassifyResponse(text);
  }

  async generate(prompt: string, systemPrompt?: string, maxTokens = 1200, temperature = 0.3, options?: GenerateOptions): Promise<string> {
    // Tolerant of "length", like GeminiProvider.generate: the batch
    // classifier still uses every verdict completed before the cut.
    const { text } = await this.call(prompt, systemPrompt, maxTokens, temperature, options?.effort);
    return text;
  }

  private async call(
    userPrompt: string,
    systemPrompt: string | undefined,
    maxTokens: number,
    temperature: number,
    effort?: GenerateOptions["effort"],
  ): Promise<{ text: string; finish: string }> {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set in .env.local");

    const messages: { role: string; content: string }[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: userPrompt });

    const isClaude = this.model.startsWith("anthropic/");
    const meta = isClaude ? undefined : await getModelMeta(this.model);

    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      max_tokens: maxTokens + OPENROUTER_THINKING_HEADROOM,
    };
    // Models that publish a recommended temperature get it from the host.
    const supports = (param: string) => !meta?.params || meta.params.has(param);
    if (openRouterAcceptsTemperature(this.model) && meta?.defaultTemperature === undefined && supports("temperature")) {
      body.temperature = temperature;
    }
    const requested: ReasoningEffort | undefined = isClaude ? effort : (effort ?? this.taskEffort);
    if (requested && supports("reasoning")) {
      body.reasoning = { effort: resolveEffort(requested, meta?.supportedEfforts), exclude: true };
    }
    if (this.providerPrefs) body.provider = this.providerPrefs;

    return withRetry(async () => {
      const res = await fetch(`${openRouterBaseUrl()}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
          // Optional attribution: shows the calls as Positron Today in the
          // OpenRouter dashboard instead of an anonymous key.
          "HTTP-Referer": "https://positron.today",
          "X-Title": "Positron Today",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });

      if (!res.ok) {
        const text = await res.text();
        // 404 here usually means the host settings filtered out every host
        // that serves this model (e.g. it is only offered at 4-bit).
        const hint = res.status === 404 && this.providerPrefs
          ? " — no host matches the OpenRouter host settings in Settings"
          : "";
        throw new Error(`OpenRouter error ${res.status}: ${text.slice(0, 200)}${hint}`);
      }

      const data = await res.json();
      // OpenRouter can answer 200 with an error object when the upstream
      // provider fails mid-request.
      if (data.error) {
        throw new Error(`OpenRouter ${this.model} upstream error: ${JSON.stringify(data.error).slice(0, 200)}`);
      }
      const content = stripReasoning(data.choices?.[0]?.message?.content ?? "");
      const finish = data.choices?.[0]?.finish_reason ?? "unknown";
      if (!content) {
        throw new Error(
          `OpenRouter ${this.model} returned no text (finish_reason: ${finish}${data.provider ? `, host: ${data.provider}` : ""}) — ` +
          `the answer was likely crowded out by reasoning tokens.`,
        );
      }
      return { text: content, finish };
    }, { label: `OpenRouter ${this.model}`, baseDelayMs: 1000 });
  }
}

// ---------------------------------------------------------------------------
// Shared response parser
// ---------------------------------------------------------------------------

function parseClassifyResponse(raw: string): ClassifyResult {
  // Strip markdown code fences if the model wrapped the JSON
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  const jsonStr = jsonMatch ? jsonMatch[0] : cleaned;
  try {
    return normaliseClassifyObject(JSON.parse(jsonStr));
  } catch {
    const fits = raw.toUpperCase().includes('"YES"') || raw.toUpperCase().startsWith("YES");
    return { fits, reason: fits ? "" : "does not fit positive news criteria", category: fits ? undefined : "other-negative" };
  }
}

/**
 * Turn one parsed verdict object into a ClassifyResult. Shared by the
 * single-article parser above and the batch classifier (classify-batch.ts),
 * so both paths read the model's JSON identically.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normaliseClassifyObject(parsed: any): ClassifyResult {
  const rawReason = parsed.reason;
  const reason = typeof rawReason === "string" && rawReason.trim()
    ? rawReason.trim()
    : typeof rawReason === "object" && rawReason !== null
      ? Object.values(rawReason).join("; ")   // flatten {"Health Scare": "desc"} → "desc"
      : (parsed.verdict === "NO" ? "does not fit positive news criteria" : "");
  const rawScore = Number(parsed.score);
  const score = rawScore >= 1 && rawScore <= 10 ? rawScore : undefined;
  const preview_title_en = typeof parsed.preview_title_en === "string" && parsed.preview_title_en.trim()
    ? parsed.preview_title_en.trim()
    : undefined;
  const preview_snippet_en = typeof parsed.preview_snippet_en === "string" && parsed.preview_snippet_en.trim()
    ? parsed.preview_snippet_en.trim()
    : undefined;
  return {
    fits: parsed.verdict === "YES",
    reason,
    category: parsed.verdict === "NO" ? (parsed.category ?? "other-negative") : undefined,
    score,
    preview_title_en,
    preview_snippet_en,
  };
}

// ---------------------------------------------------------------------------
// Factory functions — read settings from DB each call
// ---------------------------------------------------------------------------

export async function getFilterProvider(): Promise<LLMProvider> {
  const settings = await getSettings();
  return buildProvider(settings, "filter");
}

export async function getSummariseProvider(): Promise<LLMProvider> {
  const settings = await getSettings();
  return buildProvider(settings, "summarise");
}

/** Provider for the weekly Necessary Negativity ranking + rendering. */
export async function getNeverSkipProvider(): Promise<LLMProvider> {
  const settings = await getSettings();
  return buildProvider(settings, "neverskip");
}

/** Provider for story folding (matching new articles to existing stories). */
export async function getFoldProvider(): Promise<LLMProvider> {
  const settings = await getSettings();
  return buildProvider(settings, "fold");
}

type LLMTask = "filter" | "summarise" | "neverskip" | "fold";

const OLLAMA_DEFAULT_MODELS: Record<LLMTask, string> = {
  filter: "llama3.2:3b",
  summarise: "gemma3:27b",
  neverskip: "gemma3:27b",
  fold: "gemma3:27b",
};

const OPENAI_DEFAULT_MODELS: Record<LLMTask, string> = {
  filter: "gpt-4.1-mini",
  summarise: "gpt-4.1",
  neverskip: "gpt-4.1",
  fold: "gpt-4.1",
};

const ANTHROPIC_DEFAULT_MODELS: Record<LLMTask, string> = {
  filter: "claude-haiku-4-5-20251001",
  summarise: "claude-sonnet-5",
  neverskip: "claude-opus-5",
  fold: "claude-sonnet-5",
};

/**
 * Fallbacks only — the Settings UI fills its Gemini dropdown from the live
 * model list for the configured key.
 *
 * Pinned ids, not floating aliases, so that a filter tuned and evaluated
 * against one model is not silently moved to another. The exception is
 * neverskip: its pro-class judgement call has no pinned stable option (2.5 Pro
 * is already refused for accounts new to the API, and every 3.x Pro id is a
 * preview), so it takes the alias and follows Google's current Pro.
 *
 * Note that an id appearing in the account's model list is not proof it can be
 * called: retired models are still listed, and return 404 on use.
 *
 * The numbering does not track price or recency the way it looks: the 3.5 line
 * is legacy, and gemini-3.5-flash costs twice gemini-3.8-flash ($1.50/$9.00 per
 * 1M tokens against $0.75/$3.75). The high-volume slots therefore take
 * gemini-3.1-flash-lite, the cheapest text model on the list at $0.25/$1.50.
 * Output pricing includes thinking tokens, which is why calls ask for the
 * lowest reasoning effort.
 */
const GEMINI_DEFAULT_MODELS: Record<LLMTask, string> = {
  filter: "gemini-3.1-flash-lite",
  summarise: "gemini-3.8-flash",
  neverskip: "gemini-pro-latest",
  fold: "gemini-3.1-flash-lite",
};

/**
 * Fallbacks only — the Settings UI fills its OpenRouter dropdown from the live
 * model list. These mirror the Anthropic defaults, so a slot switched to
 * OpenRouter keeps the models the filter and folding were evaluated against.
 */
const OPENROUTER_DEFAULT_MODELS: Record<LLMTask, string> = {
  filter: "anthropic/claude-haiku-4.5",
  summarise: "anthropic/claude-sonnet-5",
  neverskip: "anthropic/claude-opus-5",
  fold: "anthropic/claude-sonnet-5",
};

/** OpenRouter ids always carry a vendor prefix: "anthropic/claude-sonnet-5". */
function isOpenRouterModelName(model: string): boolean {
  return model.includes("/");
}

/**
 * An OpenRouter id for one of the big cloud vendors. Ollama ids can contain a
 * slash too (hf.co/…, user/model), so the Ollama guard only rejects these.
 */
function isCloudOpenRouterModelName(model: string): boolean {
  return /^(anthropic|openai|google|x-ai|mistralai|deepseek)\//.test(model);
}

function isAnthropicModelName(model: string): boolean {
  return model.startsWith("claude-");
}

function isOpenAIModelName(model: string): boolean {
  return model.startsWith("gpt-") || /^o[1-9]/i.test(model);
}

function isGeminiModelName(model: string): boolean {
  return model.startsWith("gemini-");
}

function buildProvider(settings: LLMSettings, task: LLMTask): LLMProvider {
  const provider =
    task === "filter"    ? settings.filter_provider :
    task === "neverskip" ? settings.neverskip_provider :
    task === "fold"      ? settings.fold_provider :
                           settings.summarise_provider;
  const rawModel =
    task === "filter"    ? settings.filter_model :
    task === "neverskip" ? settings.neverskip_model :
    task === "fold"      ? settings.fold_model :
                           settings.summarise_model;

  if (provider === "openrouter") {
    // A bare id ("claude-sonnet-5", "gpt-6-luna") belongs to a native provider.
    const model = !rawModel || !isOpenRouterModelName(rawModel)
      ? OPENROUTER_DEFAULT_MODELS[task]
      : rawModel;
    return new OpenRouterProvider(
      model,
      OPENROUTER_TASK_EFFORT[task],
      parseProviderPrefs(settings.openrouter_provider_prefs),
    );
  }

  if (provider === "openai") {
    const model =
      !rawModel || isAnthropicModelName(rawModel) || isGeminiModelName(rawModel) || isOpenRouterModelName(rawModel)
        ? OPENAI_DEFAULT_MODELS[task]
        : rawModel;
    return new OpenAIProvider(model);
  }

  if (provider === "gemini") {
    const model =
      !rawModel || isAnthropicModelName(rawModel) || isOpenAIModelName(rawModel) || isOpenRouterModelName(rawModel)
        ? GEMINI_DEFAULT_MODELS[task]
        : rawModel;
    return new GeminiProvider(model);
  }

  if (provider === "ollama") {
    // Guard 1: empty model stored → use sensible Ollama default
    // Guard 2: cloud model name stored while provider is Ollama (mismatched settings)
    //          → swap to Ollama default instead of sending "claude-*", "gpt-*"
    //            or "gemini-*" to Ollama
    const model =
      !rawModel || isAnthropicModelName(rawModel) || isOpenAIModelName(rawModel) || isGeminiModelName(rawModel) || isCloudOpenRouterModelName(rawModel)
        ? OLLAMA_DEFAULT_MODELS[task]
        : rawModel;
    return new OllamaProvider(model, settings.ollama_base_url || "http://localhost:11434");
  }

  // Default: anthropic. A model name belonging to another cloud provider means
  // the stored pair is mismatched, so fall back rather than post "gemini-*" or
  // "gpt-*" to the Anthropic API; any other value is passed through, which
  // keeps Claude model ids that predate ANTHROPIC_MODELS working.
  const model =
    !rawModel || isOpenAIModelName(rawModel) || isGeminiModelName(rawModel) || isOpenRouterModelName(rawModel)
      ? ANTHROPIC_DEFAULT_MODELS[task]
      : rawModel;
  return new AnthropicProvider(ANTHROPIC_MODELS[model] ?? model);
}

// ---------------------------------------------------------------------------
// Exported constants for the settings UI
// ---------------------------------------------------------------------------

export const ANTHROPIC_MODEL_OPTIONS = [
  { value: "claude-haiku-5-5",          label: "Claude Haiku 5.5 (fast, cheapest)" },
  { value: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5 (fast, cheap)" },
  { value: "claude-sonnet-5-5",         label: "Claude Sonnet 5.5 (balanced)" },
  { value: "claude-sonnet-5",           label: "Claude Sonnet 5 (balanced)" },
  { value: "claude-opus-5-5",           label: "Claude Opus 5.5 (best quality)" },
  { value: "claude-opus-5",             label: "Claude Opus 5 (best quality)" },
  { value: "claude-fable-5-2",          label: "Claude Fable 5.2 (most capable)" },
];

export const OPENAI_MODEL_OPTIONS = [
  { value: "gpt-6-luna",    label: "GPT-6 Luna (fast, cheapest)" },
  { value: "gpt-6.1-terra", label: "GPT-6.1 Terra (mid-range)" },
  { value: "gpt-6.2-sol",   label: "GPT-6.2 Sol (balanced)" },
  { value: "gpt-6.3-astra", label: "GPT-6.3 Astra (flagship)" },
];
