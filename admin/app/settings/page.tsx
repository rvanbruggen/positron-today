"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { DEFAULT_FILTER_INSTRUCTIONS, DEFAULT_SUMMARISE_STYLE } from "@/lib/prompts";

type Provider = "anthropic" | "ollama" | "openai" | "gemini" | "openrouter";

/** One entry of /api/openrouter-models; prices are USD per 1M tokens. */
type OpenRouterModelOption = { id: string; name: string; input: number | null; output: number | null };
type PositronitronMode = "off" | "fetch" | "summarise" | "full";
const POSITRONITRON_MODES: PositronitronMode[] = ["off", "fetch", "summarise", "full"];

const MODE_META: Record<PositronitronMode, { label: string; tagline: string; description: string }> = {
  off: {
    label: "Off",
    tagline: "Manual mode",
    description: "Nothing is automated. Fetch, summarise and publish all happen from the admin UI only.",
  },
  fetch: {
    label: "Fetch only",
    tagline: "Auto-fetch + positivity filter",
    description: "Scheduled job pulls RSS feeds and scores articles. You review and summarise them yourself from the Preview page.",
  },
  summarise: {
    label: "Fetch + summarise",
    tagline: "Auto-fetch + summarise as drafts",
    description: "Scheduled job fetches, scores, and summarises the top articles. They appear on the Scheduled page as drafts — you schedule them for publishing yourself.",
  },
  full: {
    label: "Full automation",
    tagline: "End-to-end autonomous",
    description: "Scheduled job fetches, summarises, schedules and auto-publishes the top articles, with social posts.",
  },
};

interface LLMSettings {
  filter_provider: Provider;
  filter_model: string;
  summarise_provider: Provider;
  summarise_model: string;
  ollama_base_url: string;
  filter_prompt_override: string;
  summarise_style_override: string;
  positronitron_mode: PositronitronMode;
  positronitron_count: string;
  positronitron_run_times: string;
  digest_run_times: string;
  neverskip_provider: Provider;
  neverskip_model: string;
  neverskip_run_time: string;
  neverskip_count: string;
  fold_enabled: string;
  fold_provider: Provider;
  fold_model: string;
  fold_window_days: string;
  editorial_audio_enabled: string;
}

const ANTHROPIC_MODELS = [
  // Prices per 1M tokens (input/output), Anthropic list prices, 13 December 2026.
  { value: "claude-haiku-5-5",          label: "Claude Haiku 5.5 — fast & cheapest ($0.10/$0.50)" },
  { value: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5 — fast & cheap ($1/$5)" },
  { value: "claude-sonnet-5-5",         label: "Claude Sonnet 5.5 — balanced ($2/$10)" },
  { value: "claude-sonnet-5",           label: "Claude Sonnet 5 — balanced ($2/$10)" },
  { value: "claude-opus-5-5",           label: "Claude Opus 5.5 — best quality ($4/$20)" },
  { value: "claude-opus-5",             label: "Claude Opus 5 — best quality ($5/$25)" },
  { value: "claude-fable-5-2",          label: "Claude Fable 5.2 — most capable ($8/$40)" },
];

/**
 * Fallback for a slot switched to OpenAI before the live model list has
 * loaded. /api/openai-models fills the dropdown with what the key can reach.
 */
const OPENAI_FALLBACK_MODEL = "gpt-6-luna";

const PLATFORM_META: Record<string, { label: string; emoji: string; color: string }> = {
  bluesky:   { label: "Bluesky",   emoji: "🦋", color: "bg-sky-100 text-sky-700" },
  x:         { label: "X",         emoji: "✖",  color: "bg-gray-100 text-gray-700" },
  threads:   { label: "Threads",   emoji: "🧵", color: "bg-gray-100 text-gray-800" },
  facebook:  { label: "Facebook",  emoji: "👤", color: "bg-blue-100 text-blue-700" },
  instagram: { label: "Instagram", emoji: "📸", color: "bg-pink-100 text-pink-700" },
  tiktok:    { label: "TikTok",    emoji: "🎵", color: "bg-gray-100 text-gray-800" },
  youtube:   { label: "YouTube",   emoji: "▶️", color: "bg-red-100 text-red-700" },
  linkedin:  { label: "LinkedIn",  emoji: "💼", color: "bg-blue-100 text-blue-800" },
};

const PROVIDER_LABELS: Record<Provider, string> = {
  anthropic: "Anthropic (cloud)",
  openai:    "OpenAI ChatGPT (cloud)",
  gemini:    "Google Gemini (cloud)",
  openrouter: "OpenRouter (cloud, any vendor)",
  ollama:    "Ollama (local)",
};

/**
 * Fallback for a slot switched to OpenRouter before the live model list has
 * loaded — the same model as the Anthropic filter default, routed.
 */
const OPENROUTER_FALLBACK_MODEL = "anthropic/claude-haiku-4.5";

function formatPrice(m: OpenRouterModelOption | undefined): string {
  if (!m || m.input === null || m.output === null) return "";
  if (m.input === 0 && m.output === 0) return "free";
  return `$${m.input}/$${m.output} per 1M tokens`;
}

/**
 * Fallback for a slot switched to Gemini before the live model list has
 * loaded. /api/gemini-models fills the dropdown with what the key can reach.
 */
const GEMINI_FALLBACK_MODEL = "gemini-3.1-flash-lite";

function Badge({ ok }: { ok: boolean | null }) {
  if (ok === null) return <span className="text-xs text-amber-400">checking…</span>;
  return ok
    ? <span className="text-xs text-green-600 font-medium">● reachable</span>
    : <span className="text-xs text-red-500 font-medium">● unreachable</span>;
}

export default function SettingsPage() {
  const router = useRouter();
  const [settings, setSettings]         = useState<LLMSettings | null>(null);
  const [loadError, setLoadError]       = useState<string | null>(null);
  const [saving, setSaving]             = useState(false);
  const [saveMsg, setSaveMsg]           = useState<string | null>(null);
  const [ollamaOk, setOllamaOk]         = useState<boolean | null>(null);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [ollamaError, setOllamaError]   = useState<string | null>(null);
  const [checking, setChecking]         = useState(false);
  const [geminiModels, setGeminiModels] = useState<string[]>([]);
  const [geminiOk, setGeminiOk]         = useState<boolean | null>(null);
  const [geminiError, setGeminiError]   = useState<string | null>(null);
  const [checkingGemini, setCheckingGemini] = useState(false);
  const [openaiModels, setOpenaiModels] = useState<string[]>([]);
  const [openaiOk, setOpenaiOk]         = useState<boolean | null>(null);
  const [openaiError, setOpenaiError]   = useState<string | null>(null);
  const [checkingOpenai, setCheckingOpenai] = useState(false);
  const [openrouterModels, setOpenrouterModels] = useState<OpenRouterModelOption[]>([]);
  const [openrouterOk, setOpenrouterOk]         = useState<boolean | null>(null);
  const [openrouterError, setOpenrouterError]   = useState<string | null>(null);
  const [openrouterUsage, setOpenrouterUsage]   = useState<{ usage: number | null; limit_remaining: number | null } | null>(null);
  const [checkingOpenrouter, setCheckingOpenrouter] = useState(false);

  // Social accounts state
  type SocialAccount = { id: string; platform: string; username: string; profile_photo_url: string | null; status: string };
  const [socialAccounts,  setSocialAccounts]  = useState<SocialAccount[]>([]);
  const [enabledIds,      setEnabledIds]      = useState<Set<string>>(new Set());
  const [socialLoading,   setSocialLoading]   = useState(true);
  const [socialSaving,    setSocialSaving]    = useState(false);
  const [socialSaveMsg,   setSocialSaveMsg]   = useState<string | null>(null);

  // Backup / restore state
  const [backingUp,    setBackingUp]    = useState(false);
  const [restoring,    setRestoring]    = useState(false);
  const [restoreMsg,   setRestoreMsg]   = useState<string | null>(null);
  const [restoreOk,    setRestoreOk]    = useState<boolean | null>(null);
  const restoreInput                    = useRef<HTMLInputElement>(null);

  // Positronitron run state
  const [ptronRunning,  setPtronRunning]  = useState(false);
  const [ptronResult,   setPtronResult]   = useState<string | null>(null);
  const [runTimes,      setRunTimes]      = useState<string[]>(["08:00", "15:00"]);

  // Substack state
  const [substackOk,      setSubstackOk]      = useState<boolean | null>(null);
  const [substackError,   setSubstackError]   = useState<string | null>(null);
  const [substackChecking, setSubstackChecking] = useState(false);
  const [substackPending, setSubstackPending] = useState<number | null>(null);
  const [substackLastFailure, setSubstackLastFailure] = useState<{ at: string; articleId: number; title: string; error: string } | null>(null);

  // Digest state
  const [digestTimes,      setDigestTimes]      = useState<string[]>([]);
  const [digestRunning,    setDigestRunning]    = useState(false);
  const [digestResult,     setDigestResult]     = useState<string | null>(null);
  const [digestPending,    setDigestPending]    = useState<number | null>(null);

  // Necessary Negativity state
  const [nsRunning, setNsRunning] = useState(false);
  const [nsResult,  setNsResult]  = useState<string | null>(null);
  const [nsStatus,  setNsStatus]  = useState<{ week: string; published: boolean | null } | null>(null);

  // Source confidence weights state
  const [weightsInfo,       setWeightsInfo]       = useState<{ computed_at: string; global_confidence: number; source_count: number } | null>(null);
  const [weightsComputing,  setWeightsComputing]  = useState(false);
  const [weightsMsg,        setWeightsMsg]        = useState<string | null>(null);

  // Auth state
  const [loggingOut,   setLoggingOut]   = useState(false);

  useEffect(() => {
    // Necessary Negativity: has last week already been published?
    fetch("/api/never-skip")
      .then(r => r.json())
      .then(d => setNsStatus({ week: d.last_completed_week?.week ?? "?", published: d.already_generated ?? null }))
      .catch(console.error);

    // Load social accounts and enabled IDs in parallel
    Promise.all([
      fetch("/api/social-accounts").then(r => r.json()),
      fetch("/api/social-accounts/enabled").then(r => r.json()),
    ]).then(([accountsData, enabledData]) => {
      setSocialAccounts(accountsData.accounts ?? []);
      setEnabledIds(new Set(enabledData.enabled ?? []));
    }).catch(console.error).finally(() => setSocialLoading(false));

    // Load pending digest count
    fetch("/api/post-social-digest")
      .then(r => r.json())
      .then(data => setDigestPending(data.pending ?? null))
      .catch(() => {});

    // Load source confidence weight status
    fetch("/api/source-confidence")
      .then(r => r.json())
      .then(data => {
        if (data.computed) setWeightsInfo({ computed_at: data.computed_at, global_confidence: data.global_confidence, source_count: data.source_count });
      })
      .catch(() => {});

    // Check Substack connectivity
    fetch("/api/substack-status")
      .then(r => r.json())
      .then(data => {
        setSubstackOk(data.ok ?? false);
        setSubstackError(data.error ?? null);
        setSubstackPending(typeof data.pending === "number" ? data.pending : null);
        setSubstackLastFailure(data.lastFailure ?? null);
      })
      .catch(() => {
        setSubstackOk(false);
        setSubstackError("Failed to reach status endpoint");
      });
  }, []);

  useEffect(() => {
    fetch("/api/llm-settings")
      .then(async r => {
        const text = await r.text();
        if (!text) throw new Error("Empty response from settings API — try restarting the admin server.");
        return JSON.parse(text);
      })
      .then(data => {
        if (data.error) throw new Error(data.error);
        // Auto-correct mismatched provider/model pairs
        const isClaudeModel  = (m: string) => m?.startsWith("claude-");
        const isOpenAIModel  = (m: string) => m?.startsWith("gpt-") || /^o[1-9]/i.test(m ?? "");
        const isGeminiModel  = (m: string) => m?.startsWith("gemini-");
        if (data.filter_provider === "ollama" && (isClaudeModel(data.filter_model) || isOpenAIModel(data.filter_model) || isGeminiModel(data.filter_model))) {
          data.filter_model = "";
        }
        if (data.summarise_provider === "ollama" && (isClaudeModel(data.summarise_model) || isOpenAIModel(data.summarise_model) || isGeminiModel(data.summarise_model))) {
          data.summarise_model = "";
        }
        const isOpenRouterModel = (m: string) => !!m?.includes("/");
        for (const slot of ["filter", "summarise", "neverskip", "fold"] as const) {
          if (data[`${slot}_provider`] === "openrouter" && !isOpenRouterModel(data[`${slot}_model`])) {
            data[`${slot}_model`] = OPENROUTER_FALLBACK_MODEL;
          }
        }
        if (data.filter_provider === "openai" && (isClaudeModel(data.filter_model) || isGeminiModel(data.filter_model) || isOpenRouterModel(data.filter_model))) {
          data.filter_model = OPENAI_FALLBACK_MODEL;
        }
        if (data.summarise_provider === "openai" && (isClaudeModel(data.summarise_model) || isGeminiModel(data.summarise_model) || isOpenRouterModel(data.summarise_model))) {
          data.summarise_model = "gpt-6.1-sol";
        }
        if (data.filter_provider === "gemini" && !isGeminiModel(data.filter_model)) {
          data.filter_model = GEMINI_FALLBACK_MODEL;
        }
        if (data.summarise_provider === "gemini" && !isGeminiModel(data.summarise_model)) {
          data.summarise_model = "gemini-3.8-flash";
        }
        // Ensure new fields have defaults if not yet in DB
        if (data.filter_prompt_override   == null) data.filter_prompt_override   = "";
        if (data.summarise_style_override == null) data.summarise_style_override = "";
        if (!data.positronitron_mode || !POSITRONITRON_MODES.includes(data.positronitron_mode)) data.positronitron_mode = "off";
        if (!data.positronitron_count)     data.positronitron_count     = "3";
        if (!data.positronitron_run_times) data.positronitron_run_times = '["08:00","15:00"]';
        if (!data.digest_run_times) data.digest_run_times = '[]';
        if (!data.neverskip_provider) data.neverskip_provider = "anthropic";
        if (!data.neverskip_model)    data.neverskip_model    = "claude-opus-5";
        if (data.neverskip_run_time == null) data.neverskip_run_time = "";
        if (!data.neverskip_count)    data.neverskip_count    = "5";
        if (!data.fold_enabled)       data.fold_enabled       = "true";
        if (!data.fold_provider)      data.fold_provider      = "anthropic";
        if (!data.fold_model)         data.fold_model         = "claude-sonnet-5";
        if (!data.fold_window_days)   data.fold_window_days   = "5";
        try { setRunTimes(JSON.parse(data.positronitron_run_times)); } catch {}
        try { setDigestTimes(JSON.parse(data.digest_run_times)); } catch {}
        setSettings(data);
      })
      .catch(err => setLoadError(err.message));
  }, []);

  const checkOllama = useCallback(async (baseUrl?: string) => {
    setChecking(true);
    setOllamaOk(null);
    setOllamaError(null);
    setOllamaModels([]);
    if (baseUrl && settings) {
      await fetch("/api/llm-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ollama_base_url: baseUrl }),
      });
    }
    const res = await fetch("/api/ollama-models");
    const data = await res.json();
    setChecking(false);
    if (res.ok) {
      setOllamaOk(true);
      setOllamaModels(data.models ?? []);
    } else {
      setOllamaOk(false);
      setOllamaError(data.error ?? "Unknown error");
    }
  }, [settings]);

  const checkGemini = useCallback(async () => {
    setCheckingGemini(true);
    setGeminiOk(null);
    setGeminiError(null);
    const res = await fetch("/api/gemini-models");
    const data = await res.json();
    setCheckingGemini(false);
    if (res.ok) {
      setGeminiOk(true);
      setGeminiModels(data.models ?? []);
    } else {
      setGeminiOk(false);
      setGeminiError(data.error ?? "Unknown error");
    }
  }, []);

  // Load the Gemini model list once on mount so the dropdowns are populated
  // without the user having to press anything. Without a key this just leaves
  // the badge unreachable, which is the honest state.
  useEffect(() => { checkGemini(); }, [checkGemini]);

  const checkOpenai = useCallback(async () => {
    setCheckingOpenai(true);
    setOpenaiOk(null);
    setOpenaiError(null);
    const res = await fetch("/api/openai-models");
    const data = await res.json();
    setCheckingOpenai(false);
    if (res.ok) {
      setOpenaiOk(true);
      setOpenaiModels(data.models ?? []);
    } else {
      setOpenaiOk(false);
      setOpenaiError(data.error ?? "Unknown error");
    }
  }, []);

  // Same for OpenAI: load the live list on mount.
  useEffect(() => { checkOpenai(); }, [checkOpenai]);

  const checkOpenrouter = useCallback(async () => {
    setCheckingOpenrouter(true);
    setOpenrouterOk(null);
    setOpenrouterError(null);
    const res = await fetch("/api/openrouter-models");
    const data = await res.json();
    setCheckingOpenrouter(false);
    if (res.ok) {
      setOpenrouterOk(true);
      setOpenrouterModels(data.models ?? []);
      setOpenrouterUsage({ usage: data.usage ?? null, limit_remaining: data.limit_remaining ?? null });
    } else {
      setOpenrouterOk(false);
      setOpenrouterError(data.error ?? "Unknown error");
    }
  }, []);

  // And OpenRouter.
  useEffect(() => { checkOpenrouter(); }, [checkOpenrouter]);

  function toggleSocialAccount(id: string) {
    setEnabledIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  async function saveSocialAccounts() {
    setSocialSaving(true);
    setSocialSaveMsg(null);
    try {
      const res = await fetch("/api/social-accounts/enabled", {
        method:  "PUT",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ enabled: [...enabledIds] }),
      });
      if (res.ok) {
        setSocialSaveMsg("Saved.");
        setTimeout(() => setSocialSaveMsg(null), 3000);
      } else {
        setSocialSaveMsg("Save failed.");
      }
    } finally {
      setSocialSaving(false);
    }
  }

  async function downloadBackup() {
    setBackingUp(true);
    try {
      const res = await fetch("/api/backup");
      if (!res.ok) throw new Error(`Backup failed: ${res.status}`);
      const blob = await res.blob();
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement("a");
      a.href     = url;
      const date = new Date().toISOString().slice(0, 10);
      a.download = `positron-backup-${date}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Backup failed");
    } finally {
      setBackingUp(false);
    }
  }

  async function restoreBackup(file: File) {
    if (!confirm(`⚠ This will REPLACE all current data with the contents of "${file.name}". Continue?`)) return;
    setRestoring(true);
    setRestoreMsg(null);
    setRestoreOk(null);
    try {
      const text   = await file.text();
      const backup = JSON.parse(text);
      const res    = await fetch("/api/restore", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify(backup),
      });
      const data = await res.json();
      if (res.ok) {
        const s = data.stats as Record<string, number>;
        setRestoreOk(true);
        setRestoreMsg(
          `Restored successfully from ${data.restored_from?.slice(0, 10) ?? "backup"}: ` +
          Object.entries(s).map(([k, v]) => `${v} ${k}`).join(", ") + "."
        );
      } else {
        setRestoreOk(false);
        setRestoreMsg(data.error ?? "Restore failed.");
      }
    } catch (err) {
      setRestoreOk(false);
      setRestoreMsg(err instanceof Error ? err.message : "Restore failed.");
    } finally {
      setRestoring(false);
      if (restoreInput.current) restoreInput.current.value = "";
    }
  }

  async function logout() {
    setLoggingOut(true);
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  }

  async function save() {
    if (!settings) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      // Sync run times into settings before saving. Sort chronologically
      // before persisting — "HH:MM" zero-padded strings sort lexicographically
      // the same as by time, so a plain .sort() does the right thing. The
      // spread avoids mutating React state in place; setRunTimes then keeps
      // the UI in sync with what was saved, so the list visibly re-orders on
      // save (matches what the user will see on next page load anyway).
      const sortedRunTimes = [...runTimes].sort();
      setRunTimes(sortedRunTimes);
      const sortedDigestTimes = [...digestTimes].sort();
      setDigestTimes(sortedDigestTimes);
      const toSave = {
        ...settings,
        positronitron_run_times: JSON.stringify(sortedRunTimes),
        digest_run_times: JSON.stringify(sortedDigestTimes),
      };
      const res = await fetch("/api/llm-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toSave),
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      setSaving(false);
      if (res.ok) {
        setSettings(data);
        setSaveMsg("Settings saved.");
        // Regenerate launchd schedule from saved run times
        try { await fetch("/api/positronitron-schedule", { method: "POST" }); } catch {}
        // Refresh layout so the ⚡ AUTO banner updates immediately
        router.refresh();
        setTimeout(() => setSaveMsg(null), 3000);
      } else {
        setSaveMsg(`Error: ${data.error ?? res.statusText ?? "Unknown error"}`);
      }
    } catch (err) {
      setSaving(false);
      setSaveMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function patch(key: keyof LLMSettings, value: string) {
    setSettings(prev => prev ? { ...prev, [key]: value } : prev);
  }

  if (loadError) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-5 max-w-xl">
        <p className="font-semibold text-red-700 mb-1">Could not load settings</p>
        <p className="text-sm text-red-600 mb-3">{loadError}</p>
        <p className="text-xs text-red-500">
          Restart the admin dev server (<code className="font-mono bg-red-100 px-1 rounded">npm run dev</code>) so the
          database migration that creates the <code className="font-mono bg-red-100 px-1 rounded">settings</code> table runs,
          then reload this page.
        </p>
      </div>
    );
  }

  if (!settings) {
    return <p className="text-amber-600 text-sm">Loading settings…</p>;
  }

  const filterHasOverride = settings.filter_prompt_override !== "";
  const summariseHasOverride = settings.summarise_style_override !== "";

  // What the filter instructions textarea shows
  const filterInstructionsPreview = filterHasOverride
    ? settings.filter_prompt_override
    : DEFAULT_FILTER_INSTRUCTIONS;

  // What the summarise style textarea shows
  const summariseStylePreview = summariseHasOverride
    ? settings.summarise_style_override
    : DEFAULT_SUMMARISE_STYLE;

  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-bold text-amber-900 mb-1">LLM Settings</h1>
      <p className="text-amber-700 text-sm mb-8">
        Choose which AI provider and model to use for each task. Changes take effect immediately — no restart needed.
      </p>

      {/* ── Positivity filter ── */}
      <Section title="Positivity filter" subtitle="Runs on every fetched article headline. High volume — a fast/cheap model is ideal.">
        <ProviderRow
          provider={settings.filter_provider}
          model={settings.filter_model}
          ollamaModels={ollamaModels}
          geminiModels={geminiModels}
          openaiModels={openaiModels}
          openrouterModels={openrouterModels}
          onProviderChange={v => patch("filter_provider", v)}
          onModelChange={v => patch("filter_model", v)}
        />

        {/* Filter instructions */}
        <div className="mt-5 pt-4 border-t border-yellow-100">
          <div className="flex items-center justify-between mb-1">
            <label className="block text-xs font-medium text-amber-700">
              Filter instructions
              {filterHasOverride ? " — custom" : " — default"}
            </label>
            {filterHasOverride && (
              <span className="text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded font-medium">
                customised
              </span>
            )}
          </div>
          <textarea
            rows={10}
            readOnly={!filterHasOverride}
            value={filterInstructionsPreview}
            onChange={e => patch("filter_prompt_override", e.target.value)}
            className={`w-full border rounded-lg px-3 py-2 text-xs font-mono leading-relaxed focus:outline-none resize-y transition-colors ${
              filterHasOverride
                ? "border-orange-300 bg-white focus:border-orange-400"
                : "border-yellow-200 bg-amber-50 text-amber-700 cursor-default"
            }`}
          />
          <div className="flex gap-2 mt-2">
            {!filterHasOverride ? (
              <button
                onClick={() => patch("filter_prompt_override", DEFAULT_FILTER_INSTRUCTIONS)}
                className="text-xs bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-3 py-1.5 rounded-lg transition-colors"
              >
                Customise instructions
              </button>
            ) : (
              <button
                onClick={() => patch("filter_prompt_override", "")}
                className="text-xs bg-orange-100 hover:bg-orange-200 text-orange-800 font-medium px-3 py-1.5 rounded-lg transition-colors"
              >
                Reset to default
              </button>
            )}
          </div>
          <div className="flex items-center gap-4 mt-4 pt-3 border-t border-yellow-100">
            <button onClick={save} disabled={saving} className="bg-amber-900 hover:bg-amber-800 text-yellow-300 font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50">
              {saving ? "Saving…" : "Save"}
            </button>
            {saveMsg && <p className="text-sm text-amber-600">{saveMsg}</p>}
          </div>
        </div>
      </Section>

      {/* ── Summarisation ── */}
      <Section title="Summarisation & translation" subtitle="Runs once per article you manually review. Lower volume — quality matters more than speed.">
        <ProviderRow
          provider={settings.summarise_provider}
          model={settings.summarise_model}
          ollamaModels={ollamaModels}
          geminiModels={geminiModels}
          openaiModels={openaiModels}
          openrouterModels={openrouterModels}
          onProviderChange={v => patch("summarise_provider", v)}
          onModelChange={v => patch("summarise_model", v)}
        />

        {/* Summarise style textarea */}
        <div className="mt-5 pt-4 border-t border-yellow-100">
          <label className="block text-xs font-medium text-amber-700 mb-1">
            Voice &amp; style
            {summariseHasOverride
              ? " — custom (editing enabled)"
              : " — default (read-only)"}
          </label>
          <textarea
            rows={10}
            readOnly={!summariseHasOverride}
            value={summariseStylePreview}
            onChange={e => patch("summarise_style_override", e.target.value)}
            className={`w-full border rounded-lg px-3 py-2 text-xs font-mono leading-relaxed focus:outline-none resize-y transition-colors ${
              summariseHasOverride
                ? "border-orange-300 bg-white focus:border-orange-400"
                : "border-yellow-200 bg-amber-50 text-amber-700 cursor-default"
            }`}
          />
          <div className="flex gap-2 mt-2">
            {!summariseHasOverride ? (
              <button
                onClick={() => patch("summarise_style_override", DEFAULT_SUMMARISE_STYLE)}
                className="text-xs bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-3 py-1.5 rounded-lg transition-colors"
              >
                ✎ Customise style
              </button>
            ) : (
              <button
                onClick={() => patch("summarise_style_override", "")}
                className="text-xs bg-orange-100 hover:bg-orange-200 text-orange-800 font-medium px-3 py-1.5 rounded-lg transition-colors"
              >
                ↩ Reset to default
              </button>
            )}
          </div>
          <div className="flex items-center gap-4 mt-4 pt-3 border-t border-yellow-100">
            <button onClick={save} disabled={saving} className="bg-amber-900 hover:bg-amber-800 text-yellow-300 font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50">
              {saving ? "Saving…" : "Save"}
            </button>
            {saveMsg && <p className="text-sm text-amber-600">{saveMsg}</p>}
          </div>
        </div>
      </Section>

      {/* ── Gemini connection ── */}
      <Section title="Gemini connection" subtitle="Only needed if you are using Google Gemini for any task above.">
        <div className="flex gap-3 items-center mb-3 flex-wrap">
          <p className="text-sm text-amber-700 flex-1 min-w-[220px]">
            Key read from <code className="font-mono text-xs bg-amber-50 border border-yellow-200 px-1 rounded">GEMINI_API_KEY</code>.
            Changing it needs an admin server restart.
          </p>
          <button
            onClick={() => checkGemini()}
            disabled={checkingGemini}
            className="text-sm bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {checkingGemini ? "Checking…" : "Test connection"}
          </button>
          <Badge ok={geminiOk} />
        </div>
        {geminiError && (
          <p className="text-xs text-red-500 mb-2">{geminiError}</p>
        )}
        {geminiModels.length > 0 && (
          <div className="bg-amber-50 border border-yellow-200 rounded-lg p-3">
            <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide mb-2">
              Offered models ({geminiModels.length})
            </p>
            <div className="flex flex-wrap gap-2 mb-3">
              {geminiModels.map(m => (
                <span key={m} className="text-xs font-mono bg-white border border-yellow-200 text-amber-800 px-2 py-0.5 rounded">
                  {m}
                </span>
              ))}
            </div>
            <p className="text-xs text-amber-600">
              A shortlist, not everything Google offers — the rest are previews, legacy
              models, or a worse deal than one of these. Cheapest first:
              <span className="font-mono"> 3.1-flash-lite</span> for filtering and folding,
              <span className="font-mono"> 3.8-flash</span> for summarisation,
              <span className="font-mono"> pro-latest</span> for Necessary Negativity.
              Also offered where the key lists them: <span className="font-mono">3.7-flash</span> and
              the Gemini 4 line (<span className="font-mono">4-hydrogen</span>, <span className="font-mono">4-neon</span>,
              <span className="font-mono"> 4-argon</span>, <span className="font-mono">4-carbon</span>).
              Widen the list in <span className="font-mono">app/api/gemini-models/route.ts</span>.
            </p>
          </div>
        )}
      </Section>

      {/* ── OpenAI connection ── */}
      <Section title="OpenAI connection" subtitle="Only needed if you are using OpenAI for any task above.">
        <div className="flex gap-3 items-center mb-3 flex-wrap">
          <p className="text-sm text-amber-700 flex-1 min-w-[220px]">
            Key read from <code className="font-mono text-xs bg-amber-50 border border-yellow-200 px-1 rounded">OPENAI_API_KEY</code>.
            Changing it needs an admin server restart.
          </p>
          <button
            onClick={() => checkOpenai()}
            disabled={checkingOpenai}
            className="text-sm bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {checkingOpenai ? "Checking…" : "Test connection"}
          </button>
          <Badge ok={openaiOk} />
        </div>
        {openaiError && (
          <p className="text-xs text-red-500 mb-2">{openaiError}</p>
        )}
        {openaiModels.length > 0 && (
          <div className="bg-amber-50 border border-yellow-200 rounded-lg p-3">
            <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide mb-2">
              Offered models ({openaiModels.length})
            </p>
            <div className="flex flex-wrap gap-2 mb-3">
              {openaiModels.map(m => (
                <span key={m} className="text-xs font-mono bg-white border border-yellow-200 text-amber-800 px-2 py-0.5 rounded">
                  {m}
                </span>
              ))}
            </div>
            <p className="text-xs text-amber-600">
              A shortlist, not everything OpenAI offers — the rest are older models or a worse
              deal than one of these. Cheapest first:
              <span className="font-mono"> 6-luna</span> for filtering and folding,
              <span className="font-mono"> 6.1-sol</span> for summarisation,
              <span className="font-mono"> 6-astra</span> as the flagship.
              Newer options: <span className="font-mono">6.1-terra</span> (mid-range, half Sol&apos;s price),
              <span className="font-mono"> 6.2-sol</span>, and <span className="font-mono">6.2-astra</span> /
              <span className="font-mono"> 6.3-astra</span> (flagship, cheaper than 6-astra).
              Widen the list in <span className="font-mono">app/api/openai-models/route.ts</span>.
            </p>
          </div>
        )}
      </Section>

      {/* ── OpenRouter connection ── */}
      <Section title="OpenRouter connection" subtitle="Only needed if you are using OpenRouter for any task above.">
        <div className="flex gap-3 items-center mb-3 flex-wrap">
          <p className="text-sm text-amber-700 flex-1 min-w-[220px]">
            Key read from <code className="font-mono text-xs bg-amber-50 border border-yellow-200 px-1 rounded">OPENROUTER_API_KEY</code>.
            Changing it needs an admin server restart.
          </p>
          <button
            onClick={() => checkOpenrouter()}
            disabled={checkingOpenrouter}
            className="text-sm bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {checkingOpenrouter ? "Checking…" : "Test connection"}
          </button>
          <Badge ok={openrouterOk} />
        </div>
        {openrouterError && (
          <p className="text-xs text-red-500 mb-2">{openrouterError}</p>
        )}
        {openrouterOk && (
          <div className="bg-amber-50 border border-yellow-200 rounded-lg p-3">
            <p className="text-xs text-amber-700">
              {openrouterModels.length} text models available.
              {openrouterUsage?.usage != null && <> Spent so far on this key: ${openrouterUsage.usage.toFixed(2)}.</>}
              {openrouterUsage?.limit_remaining != null && <> Remaining limit: ${openrouterUsage.limit_remaining.toFixed(2)}.</>}
            </p>
            <p className="text-xs text-amber-600 mt-2">
              Model ids are <span className="font-mono">vendor/model</span>, e.g.
              <span className="font-mono"> anthropic/claude-haiku-4.5</span> or
              <span className="font-mono"> google/gemini-3.1-flash-lite</span>. Type in a model field above to search.
              OpenRouter adds a fee on top of the vendor&apos;s price, so a vendor you call a lot is cheaper through its own provider.
            </p>
          </div>
        )}
      </Section>

      {/* One shared option list for every OpenRouter model field. */}
      <datalist id="openrouter-model-options">
        {openrouterModels.map(m => (
          <option key={m.id} value={m.id}>{`${m.name}${formatPrice(m) ? ` — ${formatPrice(m)}` : ""}`}</option>
        ))}
      </datalist>

      {/* ── Ollama connection ── */}
      <Section title="Ollama connection" subtitle="Only needed if you are using Ollama for either task above.">
        <div className="flex gap-3 items-center mb-3 flex-wrap">
          <input
            className="border border-yellow-200 rounded-lg px-3 py-2 text-sm flex-1 min-w-[220px] focus:outline-none focus:border-yellow-400 font-mono"
            value={settings.ollama_base_url}
            onChange={e => patch("ollama_base_url", e.target.value)}
            placeholder="http://localhost:11434"
          />
          <button
            onClick={() => checkOllama(settings.ollama_base_url)}
            disabled={checking}
            className="text-sm bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {checking ? "Checking…" : "Test connection"}
          </button>
          <Badge ok={ollamaOk} />
        </div>
        {ollamaError && (
          <p className="text-xs text-red-500 mb-2">{ollamaError}</p>
        )}
        {ollamaModels.length > 0 && (
          <div className="bg-amber-50 border border-yellow-200 rounded-lg p-3">
            <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide mb-2">
              Pulled models ({ollamaModels.length})
            </p>
            <div className="flex flex-wrap gap-2">
              {ollamaModels.map(m => (
                <span key={m} className="text-xs font-mono bg-white border border-yellow-200 text-amber-800 px-2 py-0.5 rounded">
                  {m}
                </span>
              ))}
            </div>
          </div>
        )}
        {ollamaOk === false && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 mt-2 text-xs text-red-700">
            <p className="font-semibold mb-1">Ollama is not running or not reachable.</p>
            <p>Start it with: <code className="font-mono bg-red-100 px-1 rounded">ollama serve</code></p>
            <p className="mt-1">Pull a model with: <code className="font-mono bg-red-100 px-1 rounded">ollama pull llama3.2:3b</code></p>
          </div>
        )}
        <div className="flex items-center gap-4 mt-4 pt-3 border-t border-yellow-100">
          <button onClick={save} disabled={saving} className="bg-amber-900 hover:bg-amber-800 text-yellow-300 font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50">
            {saving ? "Saving…" : "Save"}
          </button>
          {saveMsg && <p className="text-sm text-amber-600">{saveMsg}</p>}
        </div>
      </Section>

      {/* ── Analytics ── */}
      <div className="mt-6 bg-white border border-yellow-200 rounded-xl p-5 flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide mb-0.5">Analytics</p>
          <p className="text-xs text-amber-600">Umami — privacy-friendly, no cookies</p>
        </div>
        <a
          href="https://cloud.umami.is/analytics/eu/websites"
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-4 py-2 rounded-lg transition-colors whitespace-nowrap"
        >
          Open Umami dashboard ↗
        </a>
      </div>

      {/* ── Current config summary ── */}
      <div className="mt-10 bg-white border border-yellow-200 rounded-xl p-5">
        <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide mb-3">Active configuration</p>
        <table className="w-full text-sm">
          <tbody>
            <ConfigRow
              label="Filter"
              provider={settings.filter_provider}
              model={settings.filter_model}
              extra={filterHasOverride ? "custom prompt" : "default prompt"}
            />
            <ConfigRow
              label="Summarise"
              provider={settings.summarise_provider}
              model={settings.summarise_model}
              extra={summariseHasOverride ? "custom style" : "default style"}
            />
          </tbody>
        </table>
      </div>

      {/* ── Positronitron ── */}
      <div className="mt-8">
        <h2 className="text-base font-semibold text-amber-900 mb-0.5">⚡ Positronitron</h2>
        <p className="text-xs text-amber-600 mb-3">
          Autonomous publishing mode. A scheduled job can handle any combination of fetching,
          filtering, summarising and publishing — pick how far the pipeline runs on its own.
        </p>
        <div className={`border rounded-xl p-5 transition-colors ${settings?.positronitron_mode && settings.positronitron_mode !== "off" ? "bg-green-50 border-green-300" : "bg-white border-yellow-200"}`}>
          <div className="mb-4">
            <label className="text-xs text-amber-700 font-medium block mb-2">Automation mode</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {POSITRONITRON_MODES.map((m) => {
                const selected = settings?.positronitron_mode === m;
                const meta = MODE_META[m];
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSettings((s) => s ? { ...s, positronitron_mode: m } : s)}
                    className={`text-left border rounded-lg px-3 py-2 transition-colors ${selected ? "bg-green-500 border-green-600 text-white" : "bg-white border-yellow-200 text-amber-800 hover:border-yellow-400"}`}
                    aria-pressed={selected}
                  >
                    <div className="flex items-baseline gap-2">
                      <span className="text-sm font-semibold">{meta.label}</span>
                      <span className={`text-[11px] ${selected ? "text-green-100" : "text-amber-500"}`}>{meta.tagline}</span>
                    </div>
                    <p className={`text-[11px] mt-1 leading-snug ${selected ? "text-green-50" : "text-amber-600"}`}>{meta.description}</p>
                  </button>
                );
              })}
            </div>
          </div>
          <div className={`flex items-center gap-3 ${settings?.positronitron_mode === "off" ? "opacity-50" : ""}`}>
            <label className="text-xs text-amber-700 font-medium whitespace-nowrap">Articles per batch:</label>
            <input
              type="number"
              min={1}
              max={10}
              value={settings?.positronitron_count ?? "3"}
              onChange={(e) => setSettings((s) => s ? { ...s, positronitron_count: e.target.value } : s)}
              className="border border-yellow-200 rounded px-2 py-1 text-sm w-16 text-amber-800 focus:outline-none focus:border-yellow-400"
            />
            <span className="text-xs text-amber-500">most positive articles selected per run</span>
          </div>
          <div className={`mt-4 pt-4 border-t border-yellow-100 ${settings?.positronitron_mode === "off" ? "opacity-50" : ""}`}>
            <label className="text-xs text-amber-700 font-medium">Source confidence weights:</label>
            <div className="flex items-center gap-3 mt-1.5 flex-wrap">
              {weightsInfo ? (
                <span className="text-xs text-amber-600">
                  {weightsInfo.source_count} sources, {(weightsInfo.global_confidence * 100).toFixed(1)}% global confidence
                  <span className="text-amber-400 ml-1">
                    (computed {new Date(weightsInfo.computed_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })})
                  </span>
                </span>
              ) : (
                <span className="text-xs text-amber-400">Not yet computed</span>
              )}
              <button
                onClick={async () => {
                  setWeightsComputing(true);
                  setWeightsMsg(null);
                  try {
                    const res = await fetch("/api/source-confidence", { method: "POST" });
                    const data = await res.json();
                    if (res.ok) {
                      setWeightsInfo({ computed_at: data.computed_at, global_confidence: data.global_confidence, source_count: data.source_count });
                      setWeightsMsg("Weights recomputed.");
                      setTimeout(() => setWeightsMsg(null), 3000);
                    } else {
                      setWeightsMsg(`Error: ${data.error ?? res.statusText}`);
                    }
                  } catch (err) {
                    setWeightsMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
                  } finally {
                    setWeightsComputing(false);
                  }
                }}
                disabled={weightsComputing}
                className="text-xs bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {weightsComputing ? "Computing…" : "Recompute weights"}
              </button>
              {weightsMsg && <span className="text-xs text-amber-600">{weightsMsg}</span>}
            </div>
            <p className="text-[11px] text-amber-400 mt-1">
              Weights are auto-recomputed when switching to full automation. Recompute manually after a batch of approvals/discards.
            </p>
          </div>

          <div className={`mt-4 ${settings?.positronitron_mode === "off" ? "opacity-50" : ""}`}>
            <label className="text-xs text-amber-700 font-medium">Run schedule:</label>
            <div className="flex flex-wrap items-center gap-2 mt-1.5">
              {runTimes.map((time, i) => (
                <div key={i} className="flex items-center gap-1">
                  <input
                    type="time"
                    value={time}
                    onChange={(e) => {
                      const updated = [...runTimes];
                      updated[i] = e.target.value;
                      setRunTimes(updated);
                    }}
                    className="border border-yellow-200 rounded px-2 py-1 text-sm text-amber-800 focus:outline-none focus:border-yellow-400"
                  />
                  {runTimes.length > 1 && (
                    <button
                      onClick={() => setRunTimes(runTimes.filter((_, j) => j !== i))}
                      className="text-red-400 hover:text-red-600 text-sm px-1"
                      title="Remove this time"
                    >✕</button>
                  )}
                </div>
              ))}
              <button
                onClick={() => setRunTimes([...runTimes, "12:00"])}
                className="text-xs text-amber-600 hover:text-amber-800 border border-dashed border-yellow-300 rounded px-2 py-1"
              >+ Add time</button>
            </div>
            <p className="text-[11px] text-amber-400 mt-1">Add as many daily run times as you like. Changes take effect after saving.</p>
          </div>

          {/* ── Active prompts preview ──
              Surfaces exactly which filter and summarisation prompts the next
              auto run will use. Auto reads the same DB columns as manual,
              so editing the textareas higher up on this page is what changes
              what shows here — but until a user opens those sections it isn't
              obvious that auto picks them up. */}
          <div className={`mt-4 pt-4 border-t border-yellow-100 ${settings?.positronitron_mode === "off" ? "opacity-50" : ""}`}>
            <div className="text-xs text-amber-700 font-medium mb-2">
              Prompts the next auto run will use
            </div>

            <details className="mb-2 border border-yellow-200 rounded-lg bg-amber-50">
              <summary className="cursor-pointer px-3 py-2 text-xs select-none">
                <span className="font-medium text-amber-800">Positivity filter:</span>{" "}
                <span className="text-amber-600">
                  {filterHasOverride ? "custom override" : "default"}
                </span>
              </summary>
              <pre className="px-3 py-2 text-[11px] text-amber-700 whitespace-pre-wrap font-mono leading-relaxed border-t border-yellow-200 bg-white rounded-b-lg overflow-x-auto">{filterInstructionsPreview}</pre>
            </details>

            <details className="border border-yellow-200 rounded-lg bg-amber-50">
              <summary className="cursor-pointer px-3 py-2 text-xs select-none">
                <span className="font-medium text-amber-800">Summarisation style:</span>{" "}
                <span className="text-amber-600">
                  {summariseHasOverride ? "custom override" : "default style"}
                </span>
              </summary>
              <pre className="px-3 py-2 text-[11px] text-amber-700 whitespace-pre-wrap font-mono leading-relaxed border-t border-yellow-200 bg-white rounded-b-lg overflow-x-auto">{summariseStylePreview}</pre>
            </details>

            <p className="text-[11px] text-amber-500 mt-2 leading-relaxed">
              These are the prompts auto runs will use right now. Both manual and auto modes read the same values — edit them in the <span className="font-medium">Filtering</span> and <span className="font-medium">Summarisation &amp; translation</span> sections at the top of this page.
            </p>
          </div>

          <div className="flex items-center gap-3 mt-4 pt-3 border-t border-yellow-100">
            <button
              onClick={save}
              disabled={saving}
              className="bg-amber-900 hover:bg-amber-800 text-yellow-300 font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              onClick={async () => {
                setPtronRunning(true);
                setPtronResult(null);
                try {
                  const res = await fetch("/api/positronitron?manual=1", { method: "POST" });
                  const data = await res.json();
                  setPtronResult(res.ok ? `Done — ${data.scheduled ?? 0} article(s) scheduled.` : `Error: ${data.error ?? res.statusText}`);
                } catch (err) {
                  setPtronResult(`Error: ${err instanceof Error ? err.message : String(err)}`);
                } finally {
                  setPtronRunning(false);
                }
              }}
              disabled={ptronRunning}
              className="bg-green-600 hover:bg-green-700 text-white font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50"
            >
              {ptronRunning ? "Running…" : "▶ Run now"}
            </button>
            {saveMsg && <p className="text-sm text-amber-600">{saveMsg}</p>}
            {ptronResult && <p className="text-sm text-amber-600">{ptronResult}</p>}
          </div>
          <p className="text-[11px] text-amber-400 mt-3">
            Schedule: {runTimes.join(", ")} daily. A separate publish job handles the actual publishing of any articles Positronitron schedules.
          </p>
        </div>
      </div>

      {/* ── Social publishing ── */}
      <div className="mt-8">
        <h2 className="text-base font-semibold text-amber-900 mb-0.5">Social publishing</h2>
        <p className="text-xs text-amber-600 mb-3">
          Choose which connected accounts the 📣 button posts to. Connect new accounts in the{" "}
          <a href="https://app.postforme.dev" target="_blank" rel="noopener noreferrer"
            className="underline hover:text-amber-800">Post for Me dashboard ↗</a>.
        </p>
        <div className="bg-white border border-yellow-200 rounded-xl p-5">
          {socialLoading ? (
            <p className="text-sm text-amber-500">Loading accounts…</p>
          ) : socialAccounts.length === 0 ? (
            <p className="text-sm text-amber-500">
              No accounts found. Connect them in the{" "}
              <a href="https://app.postforme.dev" target="_blank" rel="noopener noreferrer"
                className="underline">Post for Me dashboard</a>.
            </p>
          ) : (
            <div className="space-y-2">
              {socialAccounts.map((acct) => {
                const meta = PLATFORM_META[acct.platform] ?? { label: acct.platform, emoji: "🌐", color: "bg-gray-100 text-gray-700" };
                const enabled = enabledIds.has(acct.id);
                return (
                  <label key={acct.id}
                    className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                      enabled ? "border-yellow-300 bg-yellow-50" : "border-yellow-100 hover:bg-amber-50/50"
                    }`}>
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={() => toggleSocialAccount(acct.id)}
                      className="accent-amber-600 w-4 h-4 shrink-0"
                    />
                    {acct.profile_photo_url ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img src={acct.profile_photo_url} alt="" className="w-8 h-8 rounded-full shrink-0 object-cover" />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-amber-100 flex items-center justify-center text-base shrink-0">
                        {meta.emoji}
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${meta.color}`}>
                          {meta.emoji} {meta.label}
                        </span>
                        {acct.status !== "connected" && (
                          <span className="text-xs text-red-500">● {acct.status}</span>
                        )}
                        {acct.platform === "instagram" && enabled && (
                          <span className="text-xs text-pink-500 italic">uses generated card image</span>
                        )}
                      </div>
                      <p className="text-xs text-amber-600 mt-0.5 truncate">@{acct.username}</p>
                    </div>
                  </label>
                );
              })}
              <div className="flex items-center gap-4 pt-2">
                <button
                  onClick={saveSocialAccounts}
                  disabled={socialSaving}
                  className="bg-amber-900 hover:bg-amber-800 text-yellow-300 font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50"
                >
                  {socialSaving ? "Saving…" : "Save"}
                </button>
                {socialSaveMsg && <p className="text-sm text-amber-600">{socialSaveMsg}</p>}
                <p className="text-xs text-amber-400 ml-auto">
                  {enabledIds.size} of {socialAccounts.length} enabled
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Substack cross-posting ── */}
      <div className="mt-8">
        <h2 className="text-base font-semibold text-amber-900 mb-0.5">Substack cross-posting</h2>
        <p className="text-xs text-amber-600 mb-3">
          Articles with the Substack toggle enabled are automatically cross-posted to{" "}
          <a href="https://positrontoday.substack.com" target="_blank" rel="noopener noreferrer"
            className="underline hover:text-amber-800">positrontoday.substack.com ↗</a>{" "}
          after publishing. Requires a valid <code className="font-mono bg-amber-50 px-1 rounded text-xs">SUBSTACK_SID</code> cookie.
        </p>
        <div className={`border rounded-xl p-5 transition-colors ${
          substackOk === true ? "bg-green-50 border-green-300" :
          substackOk === false ? "bg-red-50 border-red-300" :
          "bg-white border-yellow-200"
        }`}>
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3">
              <span className={`text-lg ${substackOk === true ? "" : substackOk === false ? "" : "animate-pulse"}`}>
                {substackOk === true ? "🟢" : substackOk === false ? "🔴" : "⏳"}
              </span>
              <div>
                <p className="text-sm font-medium text-amber-900">
                  {substackOk === null ? "Checking Substack connection…" :
                   substackOk ? "Substack connected" :
                   "Substack disconnected"}
                </p>
                {substackError && (
                  <p className="text-xs text-red-600 mt-0.5">{substackError}</p>
                )}
                {substackOk && (
                  <p className="text-xs text-green-600 mt-0.5">Cookie is valid — cross-posting will work</p>
                )}
              </div>
            </div>
            <button
              onClick={async () => {
                setSubstackChecking(true);
                setSubstackOk(null);
                setSubstackError(null);
                try {
                  const res = await fetch("/api/substack-status");
                  const data = await res.json();
                  setSubstackOk(data.ok ?? false);
                  setSubstackError(data.error ?? null);
                  setSubstackPending(typeof data.pending === "number" ? data.pending : null);
                  setSubstackLastFailure(data.lastFailure ?? null);
                } catch {
                  setSubstackOk(false);
                  setSubstackError("Failed to reach status endpoint");
                } finally {
                  setSubstackChecking(false);
                }
              }}
              disabled={substackChecking}
              className="text-sm bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {substackChecking ? "Checking…" : "Re-check"}
            </button>
          </div>
          {substackPending !== null && substackPending > 0 && (
            <p className="mt-3 text-xs text-amber-800">
              {substackPending} published article{substackPending === 1 ? "" : "s"} waiting to be cross-posted.
            </p>
          )}
          {substackLastFailure && (
            <div className="mt-3 bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700">
              <p className="font-semibold mb-1">
                Last cross-post failed · {new Date(substackLastFailure.at).toLocaleString("en-GB", { timeZone: "Europe/Brussels" })}
              </p>
              <p className="mb-1">&ldquo;{substackLastFailure.title}&rdquo; (article {substackLastFailure.articleId})</p>
              <p className="font-mono break-words whitespace-pre-wrap">{substackLastFailure.error}</p>
            </div>
          )}
          {substackOk === false && (
            <div className="mt-4 bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700">
              <p className="font-semibold mb-1">How to fix:</p>
              <ol className="list-decimal ml-4 space-y-1">
                <li>Sign into <a href="https://substack.com" target="_blank" rel="noopener noreferrer" className="underline">substack.com</a> in your browser</li>
                <li>Open DevTools → Application → Cookies → find <code className="font-mono bg-red-100 px-1 rounded">substack.sid</code></li>
                <li>Copy the value and update <code className="font-mono bg-red-100 px-1 rounded">SUBSTACK_SID</code> in your environment variables</li>
                <li>Restart the admin server, then re-check</li>
              </ol>
            </div>
          )}
        </div>
      </div>

      {/* ── Digest publishing ── */}
      <div className="mt-8">
        <h2 className="text-base font-semibold text-amber-900 mb-0.5">📬 Digest publishing</h2>
        <p className="text-xs text-amber-600 mb-3">
          Post a polaroid collage of 3–5 hand-picked articles to social media on a schedule.
          Pick articles for the digest on the History page using the 📬 button.
        </p>
        <div className={`border rounded-xl p-5 transition-colors ${digestTimes.length > 0 ? "bg-teal-50 border-teal-300" : "bg-white border-yellow-200"}`}>
          <div className="mb-4">
            <label className="text-xs text-amber-700 font-medium">Digest schedule:</label>
            <div className="flex flex-wrap items-center gap-2 mt-1.5">
              {digestTimes.map((time, i) => (
                <div key={i} className="flex items-center gap-1">
                  <input
                    type="time"
                    value={time}
                    onChange={(e) => {
                      const updated = [...digestTimes];
                      updated[i] = e.target.value;
                      setDigestTimes(updated);
                    }}
                    className="border border-yellow-200 rounded px-2 py-1 text-sm text-amber-800 focus:outline-none focus:border-yellow-400"
                  />
                  <button
                    onClick={() => setDigestTimes(digestTimes.filter((_, j) => j !== i))}
                    className="text-red-400 hover:text-red-600 text-sm px-1"
                    title="Remove this time"
                  >✕</button>
                </div>
              ))}
              <button
                onClick={() => setDigestTimes([...digestTimes, "12:00"])}
                className="text-xs text-amber-600 hover:text-amber-800 border border-dashed border-yellow-300 rounded px-2 py-1"
              >+ Add time</button>
            </div>
            <p className="text-[11px] text-amber-400 mt-1">
              {digestTimes.length === 0
                ? "No scheduled times — add one to enable automatic digest posting."
                : "Digest posts at these times daily (if at least 3 articles are picked; up to 5 are included). Save to apply."}
            </p>
          </div>

          <div className="flex items-center gap-2 mb-4 text-sm">
            <span className="text-xs text-amber-700 font-medium">Pending articles:</span>
            <span className={`text-xs font-bold px-2 py-0.5 rounded ${
              digestPending !== null && digestPending >= 3
                ? "bg-teal-100 text-teal-700"
                : "bg-amber-100 text-amber-700"
            }`}>
              {digestPending ?? "…"} / 3 min (up to 5)
            </span>
          </div>

          <div className="flex items-center gap-3 pt-3 border-t border-yellow-100">
            <button
              onClick={save}
              disabled={saving}
              className="bg-amber-900 hover:bg-amber-800 text-yellow-300 font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              onClick={() => window.open("/api/post-social-digest?preview=image", "_blank")}
              disabled={digestPending !== null && digestPending < 3}
              className="bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50"
            >
              Preview collage
            </button>
            <button
              onClick={async () => {
                setDigestRunning(true);
                setDigestResult(null);
                try {
                  const res = await fetch("/api/post-social-digest?manual=1", { method: "POST" });
                  const data = await res.json();
                  if (res.ok) {
                    setDigestResult(`Done — posted digest with ${data.articles?.length ?? 0} article(s).`);
                    setDigestPending(0);
                  } else {
                    setDigestResult(`Error: ${data.error ?? res.statusText}`);
                  }
                } catch (err) {
                  setDigestResult(`Error: ${err instanceof Error ? err.message : String(err)}`);
                } finally {
                  setDigestRunning(false);
                }
              }}
              disabled={digestRunning || (digestPending !== null && digestPending < 3)}
              className="bg-teal-600 hover:bg-teal-700 text-white font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50"
            >
              {digestRunning ? "Posting…" : "📬 Post digest now"}
            </button>
            {saveMsg && <p className="text-sm text-amber-600">{saveMsg}</p>}
            {digestResult && <p className="text-sm text-teal-700">{digestResult}</p>}
          </div>
        </div>
      </div>

      {/* ── Story folding ── */}
      <div className="mt-8">
        <h2 className="text-base font-semibold text-amber-900 mb-0.5">🗂️ Story folding</h2>
        <p className="text-xs text-amber-600 mb-3">
          The same news event arrives from many outlets and languages — one story reached the queue
          21 times in three weeks. After each pipeline run, newly accepted articles are matched to the
          stories already in the queue, so each story shows up once in Preview with its other versions
          one click away. A later version of a story you already approved is filed under it and stays
          out of the queue. Nothing is deleted. One short model call per run.
        </p>
        <div className={`border rounded-xl p-5 space-y-5 transition-colors ${settings.fold_enabled === "true" ? "bg-teal-50 border-teal-300" : "bg-white border-yellow-200"}`}>
          <label className="flex items-center gap-3 text-sm text-amber-800">
            <input
              id="fold-enabled"
              type="checkbox"
              checked={settings.fold_enabled === "true"}
              onChange={e => patch("fold_enabled", e.target.checked ? "true" : "false")}
              className="w-4 h-4 accent-teal-500"
            />
            <span className="font-medium">Fold repeats of the same story into one card</span>
          </label>

          <ProviderRow
            provider={settings.fold_provider}
            model={settings.fold_model}
            ollamaModels={ollamaModels}
            geminiModels={geminiModels}
            openaiModels={openaiModels}
            openrouterModels={openrouterModels}
            onProviderChange={v => patch("fold_provider", v)}
            onModelChange={v => patch("fold_model", v)}
          />
          <p className="text-xs text-amber-600 -mt-2">
            Sonnet 5 was checked against three weeks of real queue data: it found 92% of the repeats
            Opus 5 found, with 96% precision, at about $0.035 per run. When unsure it leaves articles
            apart — a missed match costs one extra card, a wrong one would hide a story.
          </p>

          <div className="pt-4 border-t border-yellow-100 flex items-center gap-2 flex-wrap">
            <label htmlFor="fold-window" className="text-xs text-amber-700 font-medium">Match against stories from the last</label>
            <input
              id="fold-window"
              type="number"
              min={1}
              max={30}
              className="w-16 border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400"
              value={settings.fold_window_days}
              onChange={e => patch("fold_window_days", e.target.value)}
            />
            <span className="text-xs text-amber-700">days</span>
          </div>
          <p className="text-xs text-amber-500 -mt-3">
            99% of repeats arrived within 5 days of the story&apos;s first article. Save to apply.
          </p>
        </div>
      </div>

      {/* ── Necessary Negativity ── */}
      <div className="mt-8">
        <h2 className="text-base font-semibold text-amber-900 mb-0.5">⚠️ Necessary Negativity</h2>
        <p className="text-xs text-amber-600 mb-3">
          Once a week, the consequential stories are pulled back out of the reject pile for climate,
          tech &amp; AI, and division &amp; social tension — ranked by consequence rather than by tone,
          then written up in English, Dutch and French. Six model calls per week.
        </p>
        <div className={`border rounded-xl p-5 space-y-5 transition-colors ${settings.neverskip_run_time ? "bg-teal-50 border-teal-300" : "bg-white border-yellow-200"}`}>

          <ProviderRow
            provider={settings.neverskip_provider}
            model={settings.neverskip_model}
            ollamaModels={ollamaModels}
            geminiModels={geminiModels}
            openaiModels={openaiModels}
            openrouterModels={openrouterModels}
            onProviderChange={v => patch("neverskip_provider", v)}
            onModelChange={v => patch("neverskip_model", v)}
          />
          <p className="text-xs text-amber-600 -mt-2">
            Picking the few stories that still matter out of ~500 weekly candidates is an open
            judgement call, not a rule check, so this defaults to the strongest model. A cheaper one
            measurably picks worse — in testing it passed over a proposed global AI moratorium in
            favour of a single lawsuit. At six calls a week the cost is small; lower it here if that changes.
          </p>

          {/* Schedule */}
          <div className="pt-4 border-t border-yellow-100">
            <label className="block text-xs text-amber-700 font-medium mb-1">Weekly schedule</label>
            <div className="flex gap-2 flex-wrap items-center">
              <select
                className="border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400"
                value={settings.neverskip_run_time ? settings.neverskip_run_time.split(" ")[0] : ""}
                onChange={e => {
                  const day = e.target.value;
                  if (!day) { patch("neverskip_run_time", ""); return; }
                  const time = settings.neverskip_run_time.split(" ")[1] || "06:00";
                  patch("neverskip_run_time", `${day} ${time}`);
                }}
              >
                <option value="">Off</option>
                {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => (
                  <option key={d} value={String(i)}>{d}</option>
                ))}
              </select>
              <input
                type="time"
                disabled={!settings.neverskip_run_time}
                className="border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400 disabled:bg-amber-50 disabled:text-amber-400"
                value={settings.neverskip_run_time.split(" ")[1] || "06:00"}
                onChange={e => {
                  const day = settings.neverskip_run_time.split(" ")[0] || "1";
                  patch("neverskip_run_time", `${day} ${e.target.value}`);
                }}
              />
              <label className="text-xs text-amber-700 font-medium ml-2">Max per theme:</label>
              <input
                type="number"
                min={1}
                max={10}
                className="w-16 border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400"
                value={settings.neverskip_count}
                onChange={e => patch("neverskip_count", e.target.value)}
              />
            </div>
            <p className="text-xs text-amber-500 mt-2">
              {settings.neverskip_run_time
                ? "Covers the week that just ended. A missed run (restart, downtime) is picked up on the next tick or the next boot — a week is never generated twice. Save to apply."
                : "Off — no weekly page is generated. Save to apply."}
            </p>
          </div>

          {/* Last completed week — published or not */}
          {nsStatus && (
            <div className="flex items-center gap-2 flex-wrap pt-4 border-t border-yellow-100">
              <span className="text-xs text-amber-700 font-medium">Last completed week ({nsStatus.week}):</span>
              <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                nsStatus.published === true  ? "bg-teal-100 text-teal-700"
                : nsStatus.published === false ? "bg-amber-100 text-amber-700"
                : "bg-gray-100 text-gray-600"
              }`}>
                {nsStatus.published === true ? "published"
                  : nsStatus.published === false ? "not yet generated"
                  : "unknown"}
              </span>
              <span className="text-xs text-amber-500">
                A manual run takes a couple of minutes — you can navigate away, and this tells you afterwards whether it landed.
              </span>
            </div>
          )}

          {/* Save + manual run */}
          <div className="flex items-center gap-3 flex-wrap pt-4 border-t border-yellow-100">
            <button
              onClick={save}
              disabled={saving}
              className="bg-amber-900 hover:bg-amber-800 text-yellow-300 font-medium px-5 py-2 rounded-lg text-sm transition-colors disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              onClick={async () => {
                setNsRunning(true);
                setNsResult(null);
                try {
                  const res = await fetch("/api/never-skip", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "run" }),
                  });
                  const data = await res.json();
                  if (!res.ok)        setNsResult(`Error: ${data.error ?? res.statusText}`);
                  else if (data.skipped) setNsResult(data.reason ?? "Nothing to do.");
                  else {
                    setNsResult(`Published ${data.week} — ${(data.themes ?? []).map((t: { theme: string; published: number }) => `${t.theme}: ${t.published}`).join(", ")}`);
                    setNsStatus(prev => prev ? { ...prev, published: true } : prev);
                  }
                } catch (err) {
                  setNsResult(`Error: ${err instanceof Error ? err.message : String(err)}`);
                } finally {
                  setNsRunning(false);
                }
              }}
              disabled={nsRunning}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-amber-100 text-amber-800 border border-amber-300 hover:bg-amber-200 disabled:opacity-50 transition-colors"
            >
              {nsRunning ? "Generating…" : "⚠️ Generate last week now"}
            </button>
            {saveMsg && <p className="text-sm text-amber-600">{saveMsg}</p>}
            {nsResult && <p className="text-sm text-teal-700">{nsResult}</p>}
          </div>
        </div>
      </div>

      {/* ── Editorial audio ── */}
      <div className="mt-8">
        <h2 className="text-base font-semibold text-amber-900 mb-0.5">🎙 Editorial audio</h2>
        <p className="text-xs text-amber-600 mb-3">
          Reads each editorial aloud with ElevenLabs text-to-speech and commits the MP3 alongside
          the article, so the page gets an audio player. Off by default: the cloned voice is a
          professional voice, which ElevenLabs only serves on a paid Creator-tier plan or above.
          Switching this on without one makes every generation fail with a 403.
        </p>
        <div className={`border rounded-xl p-5 space-y-3 transition-colors ${settings.editorial_audio_enabled === "true" ? "bg-teal-50 border-teal-300" : "bg-white border-yellow-200"}`}>
          <label className="flex items-center gap-3 text-sm text-amber-800">
            <input
              type="checkbox"
              checked={settings.editorial_audio_enabled === "true"}
              onChange={e => patch("editorial_audio_enabled", e.target.checked ? "true" : "false")}
              className="w-4 h-4 accent-teal-500"
            />
            <span className="font-medium">Generate audio for editorials</span>
          </label>
          <p className="text-xs text-amber-600">
            {settings.editorial_audio_enabled === "true"
              ? "On — publishing an editorial generates an MP3, and the 🎙 Generate Audio button is available on the editorial page. Requires ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID on the server."
              : "Off — no ElevenLabs calls are made. Editorials publish without audio; MP3s generated earlier stay on the site and keep playing."}
          </p>
        </div>
      </div>

      {/* ── Data & Migration ── */}
      <div className="mt-8">
        <h2 className="text-base font-semibold text-amber-900 mb-0.5">Data &amp; migration</h2>
        <p className="text-xs text-amber-600 mb-3">
          Download a full backup of your database or restore from a previous backup.
          Use this to migrate between local and cloud environments.
        </p>
        <div className="bg-white border border-yellow-200 rounded-xl p-5 space-y-5">

          {/* Backup */}
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <p className="text-sm font-medium text-amber-900">Download backup</p>
              <p className="text-xs text-amber-500 mt-0.5">
                Exports sources, topics, articles, tags, rejections, and settings as a JSON file.
              </p>
            </div>
            <button
              onClick={downloadBackup}
              disabled={backingUp}
              className="text-sm bg-amber-100 hover:bg-amber-200 text-amber-800 font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {backingUp ? "Preparing…" : "⬇ Download backup"}
            </button>
          </div>

          <hr className="border-yellow-100" />

          {/* Restore */}
          <div>
            <p className="text-sm font-medium text-amber-900 mb-0.5">Restore from backup</p>
            <p className="text-xs text-amber-500 mb-3">
              ⚠ Replaces <strong>all</strong> current data. Choose a <code className="font-mono bg-amber-50 px-1 rounded">.json</code> backup file exported from this admin.
            </p>
            <div className="flex items-center gap-3 flex-wrap">
              <input
                ref={restoreInput}
                type="file"
                accept=".json,application/json"
                disabled={restoring}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) restoreBackup(file);
                }}
                className="text-sm text-amber-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-yellow-200 file:text-xs file:font-medium file:text-amber-800 file:bg-amber-50 hover:file:bg-amber-100 file:cursor-pointer disabled:opacity-50"
              />
              {restoring && <span className="text-xs text-amber-500">Restoring…</span>}
            </div>
            {restoreMsg && (
              <div className={`mt-3 text-xs rounded-lg px-3 py-2 border ${
                restoreOk
                  ? "bg-green-50 border-green-200 text-green-700"
                  : "bg-red-50 border-red-200 text-red-700"
              }`}>
                {restoreMsg}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Account ── */}
      <div className="mt-8 bg-white border border-yellow-200 rounded-xl p-5 flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide mb-0.5">Session</p>
          <p className="text-xs text-amber-500">Sign out of the admin panel</p>
        </div>
        <button
          onClick={logout}
          disabled={loggingOut}
          className="text-sm bg-red-50 hover:bg-red-100 text-red-600 font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
        >
          {loggingOut ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────────────────────────

function Section({ title, subtitle, children }: {
  title: string; subtitle: string; children: React.ReactNode;
}) {
  return (
    <div className="mb-8">
      <h2 className="text-base font-semibold text-amber-900 mb-0.5">{title}</h2>
      <p className="text-xs text-amber-600 mb-3">{subtitle}</p>
      <div className="bg-white border border-yellow-200 rounded-xl p-5">
        {children}
      </div>
    </div>
  );
}

function ProviderRow({ provider, model, ollamaModels, geminiModels, openaiModels, openrouterModels, onProviderChange, onModelChange }: {
  provider: Provider;
  model: string;
  ollamaModels: string[];
  geminiModels: string[];
  openaiModels: string[];
  openrouterModels: OpenRouterModelOption[];
  onProviderChange: (v: Provider) => void;
  onModelChange: (v: string) => void;
}) {
  return (
    <div className="flex gap-3 flex-wrap items-start">
      {/* Provider picker */}
      <div className="flex-1 min-w-[160px]">
        <label className="block text-xs text-amber-600 mb-1 font-medium">Provider</label>
        <select
          className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400"
          value={provider}
          onChange={e => {
            const p = e.target.value as Provider;
            onProviderChange(p);
            if (p === "anthropic") onModelChange("claude-haiku-4-5-20251001");
            else if (p === "openai") onModelChange(openaiModels[0] ?? OPENAI_FALLBACK_MODEL);
            else if (p === "gemini") onModelChange(geminiModels[0] ?? GEMINI_FALLBACK_MODEL);
            else if (p === "openrouter") onModelChange(OPENROUTER_FALLBACK_MODEL);
            else if (ollamaModels.length > 0) onModelChange(ollamaModels[0]);
            else onModelChange("");
          }}
        >
          {(Object.keys(PROVIDER_LABELS) as Provider[]).map(p => (
            <option key={p} value={p}>{PROVIDER_LABELS[p]}</option>
          ))}
        </select>
      </div>

      {/* Model picker */}
      <div className="flex-1 min-w-[200px]">
        <label className="block text-xs text-amber-600 mb-1 font-medium">Model</label>
        {provider === "anthropic" ? (
          <select
            className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400"
            value={model}
            onChange={e => onModelChange(e.target.value)}
          >
            {ANTHROPIC_MODELS.map(m => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        ) : provider === "openai" ? (
          openaiModels.length > 0 ? (
            <select
              className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400"
              value={model}
              onChange={e => onModelChange(e.target.value)}
            >
              {/* The stored model may predate this list (gpt-4.1, o3, …); keep it
                  selectable rather than silently showing another. */}
              {(openaiModels.includes(model) ? openaiModels : [model, ...openaiModels]).map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          ) : (
            <input
              className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:border-yellow-400"
              placeholder="e.g. gpt-6-luna"
              value={model}
              onChange={e => onModelChange(e.target.value)}
            />
          )
        ) : provider === "gemini" ? (
          geminiModels.length > 0 ? (
            <select
              className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400"
              value={model}
              onChange={e => onModelChange(e.target.value)}
            >
              {/* The stored model may predate this list, or be one the key cannot
                  reach; keep it selectable rather than silently showing another. */}
              {(geminiModels.includes(model) ? geminiModels : [model, ...geminiModels]).map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          ) : (
            <input
              className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:border-yellow-400"
              placeholder="e.g. gemini-3.1-flash-lite"
              value={model}
              onChange={e => onModelChange(e.target.value)}
            />
          )
        ) : provider === "openrouter" ? (
          <>
            <input
              className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:border-yellow-400"
              list="openrouter-model-options"
              placeholder="e.g. anthropic/claude-haiku-4.5"
              value={model}
              onChange={e => onModelChange(e.target.value.trim())}
            />
            {openrouterModels.length > 0 && (() => {
              const match = openrouterModels.find(m => m.id === model);
              return match
                ? <p className="text-xs text-amber-500 mt-1">{match.name}{formatPrice(match) ? ` — ${formatPrice(match)}` : ""}</p>
                : <p className="text-xs text-red-500 mt-1">Not in OpenRouter&apos;s model list.</p>;
            })()}
          </>
        ) : ollamaModels.length > 0 ? (
          <select
            className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:border-yellow-400"
            value={model}
            onChange={e => onModelChange(e.target.value)}
          >
            {ollamaModels.map(m => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        ) : (
          <input
            className="w-full border border-yellow-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:border-yellow-400"
            placeholder="e.g. llama3.2:3b"
            value={model}
            onChange={e => onModelChange(e.target.value)}
          />
        )}
        {provider === "ollama" && ollamaModels.length === 0 && (
          <p className="text-xs text-amber-500 mt-1">Test the Ollama connection below to populate the model list.</p>
        )}
        {provider === "openai" && openaiModels.length === 0 && (
          <p className="text-xs text-amber-500 mt-1">Test the OpenAI connection below to populate the model list.</p>
        )}
        {provider === "openrouter" && openrouterModels.length === 0 && (
          <p className="text-xs text-amber-500 mt-1">Test the OpenRouter connection below to load the model list.</p>
        )}
        {provider === "gemini" && geminiModels.length === 0 && (
          <p className="text-xs text-amber-500 mt-1">Test the Gemini connection below to populate the model list.</p>
        )}
      </div>
    </div>
  );
}

function ConfigRow({ label, provider, model, extra }: {
  label: string; provider: string; model: string; extra?: string;
}) {
  return (
    <tr className="border-b border-yellow-50 last:border-0">
      <td className="py-1.5 pr-4 text-amber-600 font-medium w-24">{label}</td>
      <td className="py-1.5 pr-4">
        <span className={`text-xs px-2 py-0.5 rounded font-medium ${
          provider === "ollama"
            ? "bg-green-100 text-green-700"
            : provider === "openai"
              ? "bg-purple-100 text-purple-700"
              : provider === "gemini"
                ? "bg-indigo-100 text-indigo-700"
                : provider === "openrouter"
                  ? "bg-orange-100 text-orange-700"
                  : "bg-blue-100 text-blue-700"
        }`}>
          {provider === "ollama" ? "Ollama (local)" : provider === "openai" ? "OpenAI" : provider === "gemini" ? "Gemini" : provider === "openrouter" ? "OpenRouter" : "Anthropic"}
        </span>
      </td>
      <td className="py-1.5 pr-4 font-mono text-xs text-amber-800">{model}</td>
      {extra && <td className="py-1.5 text-xs text-amber-500 italic">{extra}</td>}
    </tr>
  );
}
