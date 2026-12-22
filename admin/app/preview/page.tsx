"use client";

import { useEffect, useRef, useState } from "react";

type DuplicateHint = {
  id:           number;
  title:        string;
  source_name:  string;
  origin:       "pending" | "draft" | "scheduled" | "published";
  similarity:   number;
  shared_tokens: number;
  published_at: string | null;
};

type RawArticle = {
  id: number;
  source_name: string;
  source_language: string;
  url: string;
  title: string;
  content: string;
  fetched_at: string;
  status: string;
  duplicate_of: DuplicateHint | null;
  preview_title_en: string | null;
  preview_snippet_en: string | null;
  // Story folding: one card per story, see lib/story-fold.ts
  story_id?: number;
  story_state?: "open" | "skipped" | "approved";
  story_history?: { approved: number; skipped: number; latest: string | null } | null;
  story_versions?: StoryVersion[];
};

type StoryVersion = {
  id: number;
  title: string;
  url: string;
  source_name: string;
  source_language: string;
  preview_title_en: string | null;
};

const ORIGIN_LABELS: Record<DuplicateHint["origin"], string> = {
  pending:   "another article in this queue",
  draft:     "a draft article",
  scheduled: "a scheduled article",
  published: "a published article",
};

type LogLine =
  | { type: "start"; phase: "fetch-feeds"; totalSources: number; chunkSize?: number; offset?: number; hasMore?: boolean }
  | { type: "source"; name: string; url: string }
  | { type: "item"; verdict?: "queued"; title: string; source?: string }
  | { type: "source_done"; name: string; queued: number; skipped: number }
  | { type: "source_error"; name: string; message: string }
  | { type: "done"; phase: "fetch-feeds"; queued: number; skipped: number; hasMore: boolean; nextOffset: number; queueDepth: number }
  | { type: "start"; phase: "classify"; batchSize: number; queueDepth: number }
  | { type: "result"; verdict: "added" | "filtered" | "error"; title: string; reason?: string; message?: string; score?: number; category?: string }
  | { type: "done"; phase: "classify"; added: number; filtered: number; errored: number; processed: number; queueDepth: number; hasMore: boolean }
  | { type: "phase"; label: string }
  | { type: "exporting" }
  | { type: "exported"; count: number }
  | { type: "export_error"; message: string }
  | { type: "fatal"; message: string };

export default function PreviewPage() {
  const [articles, setArticles] = useState<RawArticle[]>([]);
  const [fetching, setFetching] = useState(false);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [progress, setProgress] = useState(0);
  const [totalSources, setTotalSources] = useState(0);
  const [sourcesDone, setSourcesDone] = useState(0);
  const [manualUrl, setManualUrl] = useState("");
  const [manualLoading, setManualLoading] = useState(false);
  const [manualResult, setManualResult] = useState<{ ok: boolean; message: string } | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [activeRunId, setActiveRunId] = useState<number | null>(null);
  const [pipelineCounters, setPipelineCounters] = useState({
    phase: "" as string,
    queued: 0,
    classified: 0,
    added: 0,
    filtered: 0,
    errored: 0,
    queue_depth: 0,
  });

  async function load() {
    const res = await fetch("/api/articles?status=pending");
    setArticles(await res.json());
  }
  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);

  // On mount, check for any active pipeline run
  useEffect(() => {
    let cancelled = false;

    async function checkForActiveRun() {
      try {
        const res = await fetch("/api/pipeline/status");
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const run = data.run ?? data;
        if (run && run.status === "running" && run.id) {
          setFetching(true);
          setActiveRunId(Number(run.id));
          startPolling(Number(run.id));
        }
      } catch {}
    }

    checkForActiveRun();
    return () => { cancelled = true; if (pollRef.current) clearInterval(pollRef.current); };
  }, []);

  function applyRunData(run: Record<string, unknown>) {
    const runLogs: LogLine[] = Array.isArray(run.log) ? run.log : JSON.parse(String(run.log ?? "[]"));
    setLogs(runLogs);

    const total = Number(run.total_sources ?? 0);
    const done = Number(run.sources_done ?? 0);
    setTotalSources(total);
    setSourcesDone(done);

    // Progress: rough estimate based on phase
    const phase = String(run.phase ?? "");
    if (phase === "fetch" && total > 0) {
      setProgress(Math.round((done / total) * 50));
    } else if (phase === "classify") {
      const qd = Number(run.queue_depth ?? 0);
      const classified = Number(run.classified ?? 0);
      const classifyTotal = classified + qd;
      setProgress(classifyTotal > 0 ? 50 + Math.round((classified / classifyTotal) * 40) : 60);
    } else if (phase === "positronitron" || phase === "publish" || phase === "social" || phase === "export") {
      setProgress(92);
    }

    setPipelineCounters({
      phase,
      queued: Number(run.queued ?? 0),
      classified: Number(run.classified ?? 0),
      added: Number(run.added ?? 0),
      filtered: Number(run.filtered ?? 0),
      errored: Number(run.errored ?? 0),
      queue_depth: Number(run.queue_depth ?? 0),
    });
  }

  function startPolling(runId: number) {
    if (pollRef.current) clearInterval(pollRef.current);

    const poll = async () => {
      try {
        const res = await fetch(`/api/pipeline/status?runId=${runId}`);
        if (!res.ok) return;
        const run = await res.json();
        if (!run || run.error) return;

        applyRunData(run);

        if (run.status === "done" || run.status === "error") {
          if (run.status === "done") setProgress(100);
          setFetching(false);
          setActiveRunId(null);
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = null;
          load();
        }
      } catch { /* network hiccup, keep polling */ }
    };

    poll();
    pollRef.current = setInterval(poll, 2000);
  }

  async function fetchNew() {
    setFetching(true);
    setLogs([]);
    setProgress(0);
    setTotalSources(0);
    setSourcesDone(0);
    setPipelineCounters({ phase: "", queued: 0, classified: 0, added: 0, filtered: 0, errored: 0, queue_depth: 0 });

    try {
      const res = await fetch("/api/pipeline/start", { method: "POST" });
      const data = await res.json();

      if (!res.ok) {
        if (data.runId) {
          setActiveRunId(data.runId);
          startPolling(data.runId);
          return;
        }
        setLogs([{ type: "fatal", message: data.error ?? `Error ${res.status}` }]);
        setFetching(false);
        return;
      }

      setActiveRunId(data.runId);
      startPolling(data.runId);
    } catch (err) {
      setLogs([{ type: "fatal", message: String(err) }]);
      setFetching(false);
    }
  }

  async function stopPipeline() {
    if (!activeRunId) return;
    try {
      await fetch("/api/pipeline/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: activeRunId }),
      });
    } catch {}
  }

  async function addManualUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!manualUrl.trim()) return;
    setManualLoading(true);
    setManualResult(null);
    try {
      const res = await fetch("/api/manual-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: manualUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setManualResult({ ok: false, message: data.error ?? `Error ${res.status}` });
      } else {
        setManualResult({ ok: true, message: `Added: "${data.title}"` });
        setManualUrl("");
        load();
      }
    } catch (err) {
      setManualResult({ ok: false, message: err instanceof Error ? err.message : "Unknown error" });
    }
    setManualLoading(false);
  }

  // `cardId` is the story card the article sits on: approving one version (or
  // discarding the story) settles the whole card server-side, so it all goes.
  async function updateStatus(id: number, status: "approved" | "discarded", cardId: number = id) {
    await fetch("/api/articles", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    setArticles(prev => prev.filter(a => a.id !== cardId));
  }

  const isCancelled = logs.some(l => l.type === "fatal" && "message" in l && l.message === "Cancelled by user");
  const isDone = isCancelled || logs.some(l => l.type === "exported" || l.type === "export_error" || l.type === "fatal");
  const totals = logs.reduce(
    (acc, l) => {
      if (l.type === "done" && l.phase === "fetch-feeds") {
        acc.queued += l.queued;
        acc.skipped += l.skipped;
      } else if (l.type === "done" && l.phase === "classify") {
        acc.added += l.added;
        acc.filtered += l.filtered;
        acc.errored += l.errored;
      }
      return acc;
    },
    { queued: 0, skipped: 0, added: 0, filtered: 0, errored: 0 },
  );
  const hasAnyDone = logs.some((l): l is Extract<LogLine, { type: "done" }> => l.type === "done");

  return (
    <div>
      <div className="flex items-center justify-between mb-1 gap-3 flex-wrap">
        <h1 className="text-3xl font-semibold text-ink">Fetch &amp; Filter</h1>
        <div className="flex gap-2">
          {fetching && (
            <button
              onClick={stopPipeline}
              className="bg-red-500 hover:bg-red-600 text-white font-medium px-4 py-2 text-sm transition-colors"
            >
              Stop
            </button>
          )}
          <button
            onClick={fetchNew}
            disabled={fetching}
            className="bg-accent hover:bg-accent-strong text-ink font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50"
          >
            {fetching ? "Fetching…" : "Fetch new articles"}
          </button>
        </div>
      </div>
      <p className="text-soft text-sm mb-4">
        Review incoming articles. Approve the ones worth summarising, discard the rest.
      </p>

      {/* Active pipeline banner */}
      {fetching && (
        <div className="bg-tint border border-rule-strong px-5 py-3 mb-4 flex items-center gap-3">
          <span className="inline-block w-2.5 h-2.5 rounded-full bg-ink animate-pulse shrink-0" />
          <span className="text-ink text-sm font-medium">
            {pipelineCounters.phase === "fetch"
              ? `Fetching articles from ${totalSources} sources…`
              : pipelineCounters.phase === "classify"
                ? `Classifying articles — ${pipelineCounters.queue_depth} remaining in queue…`
                : pipelineCounters.phase === "export"
                  ? "Exporting rejection log…"
                  : pipelineCounters.phase === "positronitron"
                    ? "Selecting and summarising articles…"
                    : pipelineCounters.phase === "publish"
                      ? "Publishing to GitHub…"
                      : pipelineCounters.phase === "social"
                        ? "Posting to social media…"
                        : "Pipeline running…"}
          </span>
        </div>
      )}

      {/* Manual URL input */}
      <form onSubmit={addManualUrl} className="bg-white px-5 py-4 border border-rule mb-4 flex gap-3 items-center">
        <input
          type="url"
          placeholder="Paste a URL to add manually…"
          value={manualUrl}
          onChange={e => { setManualUrl(e.target.value); setManualResult(null); }}
          className="flex-1 border border-rule-strong px-3 py-2 text-sm focus:outline-none focus:border-ink text-ink placeholder:text-faint"
        />
        <button
          type="submit"
          disabled={manualLoading || !manualUrl.trim()}
          className="bg-accent hover:bg-accent-strong text-ink font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50 shrink-0"
        >
          {manualLoading ? "Adding…" : "Add URL"}
        </button>
      </form>
      {manualResult && (
        <div className={`px-4 py-2 text-sm mb-4 ${manualResult.ok ? "bg-green-50 border border-green-200 text-green-700" : "bg-red-50 border border-red-200 text-red-700"}`}>
          {manualResult.message}
        </div>
      )}

      {/* ── Fetch log panel ── */}
      {(fetching || logs.length > 0) && (
        <div className="bg-ink mb-6 overflow-hidden">

          {/* Progress bar */}
          <div className="px-4 pt-3 pb-2">
            <div className="flex items-center justify-between text-xs text-console-muted mb-1.5">
              <span>
                {fetching
                  ? progress < 50
                    ? totalSources === 0
                      ? "Starting…"
                      : `Phase 1 — scanning source ${Math.min(sourcesDone + 1, totalSources)} of ${totalSources}…`
                    : progress < 100
                      ? "Phase 2 — classifying queued items…"
                      : "Finalising…"
                  : isCancelled ? "Stopped by user" : isDone ? "Fetch complete" : "Ready"}
              </span>
              <span>{progress}%</span>
            </div>
            <div className="h-1.5 bg-console-rule overflow-hidden">
              <div
                className="h-full bg-accent transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>

          {/* Pipeline counters */}
          {(pipelineCounters.queued > 0 || pipelineCounters.classified > 0) && (
            <div className="mx-4 mb-3 bg-console-panel border border-console-rule px-4 py-3">
              <div className="flex items-center gap-3 text-xs flex-wrap">
                <div className="flex items-center gap-1.5">
                  <span className="text-blue-300 font-semibold">{pipelineCounters.queued}</span>
                  <span className="text-console-muted">fetched</span>
                </div>
                <span className="text-console-muted">→</span>
                <div className="flex items-center gap-1.5">
                  <span className={`font-semibold ${pipelineCounters.queue_depth > 0 ? "text-accent" : "text-console-muted"}`}>
                    {pipelineCounters.queue_depth}
                  </span>
                  <span className="text-console-muted">in queue</span>
                  {pipelineCounters.phase === "classify" && pipelineCounters.queue_depth > 0 && (
                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
                  )}
                </div>
                <span className="text-console-muted">→</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-console font-semibold">{pipelineCounters.classified}</span>
                  <span className="text-console-muted">classified</span>
                </div>
                <span className="text-console-muted">→</span>
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-green-400 font-semibold">{pipelineCounters.added}</span>
                    <span className="text-console-muted">added</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-red-400 font-semibold">{pipelineCounters.filtered}</span>
                    <span className="text-console-muted">filtered</span>
                  </div>
                  {pipelineCounters.errored > 0 && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-orange-400 font-semibold">{pipelineCounters.errored}</span>
                      <span className="text-console-muted">errored</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Log lines */}
          <div
            ref={logRef}
            className="px-4 pb-4 font-mono text-xs leading-relaxed overflow-y-auto max-h-72"
          >
            {logs.map((line, i) => {
              if (line.type === "phase")
                return <div key={i} className="text-accent font-bold mt-3 border-t border-console-rule pt-2">▸ {line.label}</div>;
              if (line.type === "start" && line.phase === "fetch-feeds")
                return <div key={i} className="text-console-muted mt-1">Found {line.totalSources} sources — scanning all</div>;
              if (line.type === "start" && line.phase === "classify")
                return <div key={i} className="text-console-muted mt-1">Queue depth: {line.queueDepth} — classifying batch of {line.batchSize}</div>;
              if (line.type === "source")
                return null;
              if (line.type === "item" && line.verdict === "queued")
                return <div key={i} className="text-blue-300 pl-3">⏳ {line.title}</div>;
              if (line.type === "item")
                return <div key={i} className="text-console pl-3">→ {line.title}{line.source ? <span className="text-console-muted"> · {line.source}</span> : null}</div>;
              if (line.type === "result" && line.verdict === "added")
                return <div key={i} className="text-green-400 pl-3">✓ {line.title}</div>;
              if (line.type === "result" && line.verdict === "filtered")
                return <div key={i} className="text-red-400 pl-3">✗ {line.title}{line.reason ? <span className="text-red-400"> — {line.reason}</span> : null}</div>;
              if (line.type === "result" && line.verdict === "error")
                return <div key={i} className="text-orange-400 pl-3">⚠ {line.title}{line.message ? <span className="text-orange-400"> — {line.message}</span> : null}</div>;
              if (line.type === "source_done")
                return <div key={i} className="text-console-muted pl-3 pb-1">↳ +{line.queued} queued · {line.skipped} already known</div>;
              if (line.type === "source_error")
                return <div key={i} className="text-orange-400 pl-3">⚠ {line.name}: {line.message}</div>;
              if (line.type === "done" && line.phase === "fetch-feeds")
                return <div key={i} className="text-green-300 font-semibold mt-2">✅ Fetch done — {line.queued} queued · {line.skipped} skipped · queue depth {line.queueDepth}</div>;
              if (line.type === "done" && line.phase === "classify")
                return <div key={i} className="text-green-300 font-semibold mt-2">✅ Classify done — {line.added} added · {line.filtered} filtered{line.errored ?` · ${line.errored} errored` : ""} · queue depth {line.queueDepth}</div>;
              if (line.type === "fatal")
                return <div key={i} className="text-red-300 font-semibold mt-2">💥 {line.message}</div>;
              if (line.type === "exporting")
                return <div key={i} className="text-console-muted mt-2">📤 Publishing rejection log to public site…</div>;
              if (line.type === "exported")
                return <div key={i} className="text-green-400">✓ Public rejection log updated ({line.count} articles)</div>;
              if (line.type === "export_error")
                return <div key={i} className="text-orange-400">⚠ Could not update public site: {line.message}</div>;
              return null;
            })}
            {fetching && <div className="text-console-muted animate-pulse mt-1">▌</div>}
          </div>

          {/* Summary bar */}
          {hasAnyDone && (
            <div className="border-t border-console-rule px-4 py-2 flex gap-4 text-xs">
              <span className="text-green-400 font-semibold">+{totals.added} added</span>
              <span className="text-red-400">{totals.filtered} filtered</span>
              <span className="text-blue-300">{totals.queued} queued</span>
              <span className="text-console-muted">{totals.skipped} skipped</span>
              {totals.errored > 0 && <span className="text-orange-400">{totals.errored} errored</span>}
            </div>
          )}
        </div>
      )}

      {/* Article list */}
      <div className="flex flex-col gap-4">
        {articles.length === 0 && !fetching && (
          <p className="text-muted text-sm">
            No pending articles. Hit "Fetch new articles" to pull from your sources, or paste a URL above.
          </p>
        )}
        {articles.map(article => {
          const versions = article.story_versions ?? [];
          const settled = article.story_state === "approved" || article.story_state === "skipped";
          const body = (
          <>
            {article.duplicate_of && (
              <div className="mb-3 flex items-start gap-2 bg-orange-50 border border-orange-200 px-3 py-2 text-xs text-orange-800">
                <span className="shrink-0">⚠</span>
                <div className="min-w-0">
                  <p className="font-semibold">
                    Possible duplicate of {ORIGIN_LABELS[article.duplicate_of.origin]}
                    {" · "}
                    <span className="font-normal">{Math.round(article.duplicate_of.similarity * 100)}% similarity ({article.duplicate_of.shared_tokens} words shared)</span>
                  </p>
                  <p className="mt-0.5 text-orange-700 truncate">
                    <span className="italic">&ldquo;{article.duplicate_of.title}&rdquo;</span>
                    <span className="text-orange-500"> — {article.duplicate_of.source_name}</span>
                    {article.duplicate_of.published_at && (
                      <span className="text-orange-400">
                        {" "}· published {new Date(article.duplicate_of.published_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                      </span>
                    )}
                  </p>
                </div>
              </div>
            )}
            <div className="flex flex-col sm:flex-row items-start justify-between gap-3 sm:gap-4">
              <div className="min-w-0">
                <p className="text-xs text-muted mb-1">
                  {article.source_name}
                  {article.source_language && (
                    <span className="ml-2 inline-block bg-tint text-soft px-1.5 py-0.5 uppercase text-[10px] tracking-wide">
                      {article.source_language}
                    </span>
                  )}
                </p>
                <a href={article.url} target="_blank" rel="noopener noreferrer"
                  className="font-medium text-ink hover:text-muted transition-colors text-sm leading-snug">
                  {article.title}
                </a>
                {article.content && (
                  <p className="text-xs text-muted mt-2 line-clamp-3">{article.content}</p>
                )}
                {(article.preview_title_en || article.preview_snippet_en) && (
                  <div className="mt-2 border-l-2 border-accent pl-2">
                    <p className="text-[10px] text-muted font-semibold">English preview</p>
                    {article.preview_title_en && (
                      <p className="text-xs text-ink font-medium mt-0.5">{article.preview_title_en}</p>
                    )}
                    {article.preview_snippet_en && (
                      <p className="text-xs text-soft mt-0.5">{article.preview_snippet_en}</p>
                    )}
                  </div>
                )}
                <p className="text-xs text-muted mt-2">
                  {new Date(article.fetched_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                </p>
                {versions.length > 0 && (
                  <details className="mt-2 text-xs">
                    <summary className="cursor-pointer text-soft font-medium">
                      Also covered by {versions.length} other {versions.length === 1 ? "outlet" : "outlets"}
                    </summary>
                    <ul className="mt-1.5 flex flex-col gap-1.5">
                      {versions.map(v => (
                        <li key={v.id} className="flex items-start gap-2">
                          <button onClick={() => updateStatus(v.id, "approved", article.id)}
                            className="shrink-0 text-[11px] bg-green-50 hover:bg-green-100 text-green-700 px-2 py-0.5 transition-colors">
                            Use this one
                          </button>
                          <span className="min-w-0">
                            <span className="text-muted">{v.source_name}</span>
                            {" · "}
                            <a href={v.url} target="_blank" rel="noopener noreferrer" className="text-ink hover:text-muted">{v.title}</a>
                            {v.preview_title_en && <span className="text-soft"> — {v.preview_title_en}</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
              <div className="flex gap-2 sm:shrink-0 flex-wrap">
                <button onClick={() => updateStatus(article.id, "approved")}
                  className="bg-green-100 hover:bg-green-200 text-green-700 text-xs font-medium px-3 py-1.5 transition-colors">
                  ✓ Approve
                </button>
                <button onClick={() => updateStatus(article.id, "discarded")}
                  className={`text-xs font-medium px-3 py-1.5 transition-colors ${article.duplicate_of ? "bg-orange-200 hover:bg-orange-300 text-orange-800" : "bg-gray-100 hover:bg-gray-200 text-gray-500"}`}>
                  {versions.length > 0 ? `✕ Discard story (${versions.length + 1})` : "✕ Discard"}
                </button>
              </div>
            </div>
          </>
          );

          // A story already decided on review arrives collapsed: visible, openable, out of the way.
          if (settled) {
            return (
              <details key={article.id} className="bg-white/70 px-5 py-3 border border-dashed border-rule">
                <summary className="cursor-pointer text-xs text-muted">
                  <span className="font-semibold">
                    {article.story_state === "approved" ? "Already approved" : "You skipped this story"}
                  </span>
                  {article.story_history?.latest && <span className="italic"> — &ldquo;{article.story_history.latest}&rdquo;</span>}
                  <span> · new version: </span>
                  <span className="text-ink">{article.preview_title_en || article.title}</span>
                  {versions.length > 0 && <span> (+{versions.length} more)</span>}
                </summary>
                <div className="mt-3">{body}</div>
              </details>
            );
          }
          return (
            <div key={article.id}
              className={`bg-white p-5 border ${article.duplicate_of ? "border-orange-300 ring-1 ring-orange-100" : "border-rule"}`}>
              {body}
            </div>
          );
        })}
      </div>
    </div>
  );
}
