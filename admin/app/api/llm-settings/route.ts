import { NextRequest } from "next/server";
import { getSettings, setSettings, type LLMSettings } from "@/lib/settings";
import { initSchema } from "@/lib/schema";

export async function GET() {
  try {
    await initSchema();
    const settings = await getSettings();
    return Response.json(settings);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const currentSettings = await getSettings();
    const body = await request.json() as Partial<LLMSettings>;
    const allowed: (keyof LLMSettings)[] = [
      "filter_provider",
      "filter_model",
      "summarise_provider",
      "summarise_model",
      "ollama_base_url",
      "filter_prompt_override",
      "summarise_style_override",
      "positronitron_mode",
      "positronitron_count",
      "positronitron_run_times",
      "digest_run_times",
      "neverskip_provider",
      "neverskip_model",
      "neverskip_run_time",
      "neverskip_count",
      "fold_enabled",
      "fold_provider",
      "fold_model",
      "fold_window_days",
      "editorial_audio_enabled",
      "openrouter_provider_prefs",
    ];
    const patch: Partial<LLMSettings> = {};
    for (const key of allowed) {
      if (key in body && typeof body[key] === "string") {
        (patch as Record<string, string>)[key] = body[key] as string;
      }
    }
    if (patch.openrouter_provider_prefs?.trim()) {
      try {
        const parsed = JSON.parse(patch.openrouter_provider_prefs);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      } catch {
        return Response.json(
          { error: "OpenRouter host settings must be a JSON object, e.g. { \"quantizations\": [\"fp8\"] }" },
          { status: 400 },
        );
      }
    }
    if (Object.keys(patch).length === 0) {
      return Response.json({ error: "No valid fields provided" }, { status: 400 });
    }
    await setSettings(patch);

    // Recompute source confidence weights when switching to full automation
    if (patch.positronitron_mode === "full" && currentSettings.positronitron_mode !== "full") {
      try {
        const { computeAndStoreWeights } = await import("@/lib/source-confidence");
        await computeAndStoreWeights();
      } catch (err) {
        console.warn("[llm-settings] Source confidence computation failed:", err);
      }
    }

    // Reload the scheduler if run times changed
    if (patch.positronitron_run_times || patch.digest_run_times || patch.neverskip_run_time !== undefined) {
      try {
        const { reloadScheduler } = await import("@/lib/scheduler");
        await reloadScheduler();
      } catch (err) {
        console.warn("[llm-settings] Scheduler reload failed:", err);
      }
    }

    const updated = await getSettings();
    return Response.json(updated);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}
