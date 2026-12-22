"use client";

import { useEffect, useState, useRef, useMemo } from "react";
import { REJECTION_CATEGORIES, CATEGORY_MAP } from "@/lib/rejection-categories";
import { formatRejectionTimestamp } from "@/lib/schedule-time";
import DecisionTrail from "@/app/components/DecisionTrail";
import DecisionFilters from "@/app/components/DecisionFilters";
import { trailFacets, trailMatches, type PromptVersionInfo, type Trails } from "@/lib/decision-types";

type SortKey = "title" | "source" | "category" | "score" | "date";
type SortDir = "asc" | "desc";

type Rejection = {
  id: number;
  source_name: string;
  url: string;
  title: string;
  snippet: string | null;
  rejection_reason: string | null;
  rejection_category: string | null;
  fetched_at: string;
  source_pub_date: string | null;
  positivity_score: number | null;
};

type BackfillEvent =
  | { type: "start"; total: number }
  | { type: "progress"; id: number; title: string; category: string; reason: string; processed: number; total: number }
  | { type: "item_error"; id: number; title: string; message: string }
  | { type: "done"; processed: number; errors: number; total: number }
  | { type: "exporting" }
  | { type: "exported"; count: number }
  | { type: "export_error"; message: string }
  | { type: "fatal"; message: string };

function CategoryBadge({ slug }: { slug: string | null }) {
  if (!slug) return <span className="text-xs text-faint italic">uncategorised</span>;
  const cat = CATEGORY_MAP.get(slug);
  if (!cat) return <span className="text-xs text-faint italic">{slug}</span>;
  return (
    <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 border font-medium ${cat.color}`}>
      {cat.emoji} {cat.label}
    </span>
  );
}

type RejectionsResponse = {
  items: Rejection[];
  trails: Trails;
  prompts: PromptVersionInfo[];
  total: number;
  topSources: { source: string; count: number }[];
  byCategory: Record<string, number>;
  uncategorisedCount: number;
};

export default function RejectionsPage() {
  const [items, setItems] = useState<Rejection[]>([]);
  const [total, setTotal] = useState(0);
  const [topSources, setTopSources] = useState<{ source: string; count: number }[]>([]);
  const [byCat, setByCat] = useState<Record<string, number>>({});
  const [uncategorisedCount, setUncategorisedCount] = useState(0);
  const [filter, setFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [trails, setTrails] = useState<Trails>({});
  const [prompts, setPrompts] = useState<PromptVersionInfo[]>([]);
  const [modelFilter, setModelFilter] = useState("all");
  const [promptFilter, setPromptFilter] = useState("all");
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  // Backfill state
  const [backfilling, setBackfilling] = useState(false);
  const [backfillLog, setBackfillLog] = useState<string[]>([]);
  const [backfillDone, setBackfillDone] = useState(false);
  const [backfillProgress, setBackfillProgress] = useState<{ processed: number; total: number } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 100;
  const logRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  async function load() {
    const res = await fetch("/api/rejected");
    const data: RejectionsResponse = await res.json();
    setItems(data.items);
    setTrails(data.trails ?? {});
    setPrompts(data.prompts ?? []);
    setTotal(data.total);
    setTopSources(data.topSources);
    setByCat(data.byCategory);
    setUncategorisedCount(data.uncategorisedCount);
  }
  useEffect(() => { load(); }, []);

  // Auto-scroll backfill log
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [backfillLog]);

  async function approve(id: number) {
    const res = await fetch("/api/rejected", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (res.ok) {
      setItems(prev => prev.filter(i => i.id !== id));
    } else {
      const data = await res.json();
      alert(data.error ?? "Could not approve");
    }
  }

  async function remove(id: number) {
    await fetch(`/api/rejected?id=${id}`, { method: "DELETE" });
    setItems(prev => prev.filter(i => i.id !== id));
  }

  async function exportToSite() {
    setExporting(true);
    setExportMsg(null);
    const res = await fetch("/api/export-rejections", { method: "POST" });
    const data = await res.json();
    setExporting(false);
    setExportMsg(res.ok ? `✓ Exported ${data.exported} articles to the public site` : `Error: ${data.error}`);
  }

  function stopBackfill() {
    abortRef.current?.abort();
    setBackfillLog(prev => [...prev, "⏹ Stopped by user."]);
    setBackfillDone(true);
    setBackfilling(false);
  }

  async function resetCategories() {
    if (!confirm("This will clear all rejection categories so you can re-run the backfill. Continue?")) return;
    setResetting(true);
    await fetch("/api/backfill-categories", { method: "DELETE" });
    setResetting(false);
    setBackfillLog([]);
    setBackfillDone(false);
    setBackfillProgress(null);
    await load(); // reload items so uncategorised count updates
  }

  async function startBackfill() {
    const abort = new AbortController();
    abortRef.current = abort;
    setBackfilling(true);
    setBackfillDone(false);
    setBackfillLog(["Starting backfill…"]);
    setBackfillProgress(null);

    let res: Response;
    try {
      res = await fetch("/api/backfill-categories", { method: "POST", signal: abort.signal });
    } catch {
      setBackfillLog(prev => [...prev, "⏹ Aborted."]);
      setBackfilling(false);
      return;
    }
    if (!res.body) { setBackfilling(false); return; }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line) as BackfillEvent;
            if (ev.type === "start") {
              setBackfillLog(prev => [...prev, `Found ${ev.total} articles to categorise.`]);
            } else if (ev.type === "progress") {
              setBackfillProgress({ processed: ev.processed, total: ev.total });
              const cat = CATEGORY_MAP.get(ev.category);
              setBackfillLog(prev => [...prev, `[${ev.processed}/${ev.total}] ${cat?.emoji ?? "?"} ${cat?.label ?? ev.category} — ${ev.title.slice(0, 60)}`]);
              setItems(prev => prev.map(i => i.id === ev.id ? { ...i, rejection_category: ev.category, rejection_reason: ev.reason } : i));
            } else if (ev.type === "item_error") {
              setBackfillLog(prev => [...prev, `⚠ Error on "${ev.title.slice(0, 40)}": ${ev.message}`]);
            } else if (ev.type === "done") {
              setBackfillLog(prev => [...prev, `✓ Done — ${ev.processed} categorised, ${ev.errors ?? 0} errors.`]);
              setBackfillDone(true);
            } else if (ev.type === "exporting") {
              setBackfillLog(prev => [...prev, "Exporting to public site…"]);
            } else if (ev.type === "exported") {
              setBackfillLog(prev => [...prev, `✓ Exported ${ev.count} articles.`]);
            } else if (ev.type === "export_error") {
              setBackfillLog(prev => [...prev, `⚠ Export error: ${ev.message}`]);
            } else if (ev.type === "fatal") {
              setBackfillLog(prev => [...prev, `✗ Fatal: ${ev.message}`]);
              setBackfillDone(true);
            }
          } catch { /* malformed line */ }
        }
      }
    } catch {
      // AbortError or network error — already handled by stopBackfill
    }
    setBackfilling(false);
  }

  // Stats come from the API (full-table COUNTs, not derived from the capped list).

  function handleSort(key: SortKey) {
    if (sortKey === key) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDir("asc"); }
  }

  function SortIcon({ col }: { col: SortKey }) {
    if (sortKey !== col) return <span className="ml-1 opacity-30">↕</span>;
    return <span className="ml-1">{sortDir === "asc" ? "↑" : "↓"}</span>;
  }

  // Reset to page 1 whenever filters or sort change
  const prevFilter = useRef(filter);
  const prevCategoryFilter = useRef(categoryFilter);
  if (prevFilter.current !== filter || prevCategoryFilter.current !== categoryFilter) {
    prevFilter.current = filter;
    prevCategoryFilter.current = categoryFilter;
    if (currentPage !== 1) setCurrentPage(1);
  }

  const facets = useMemo(() => trailFacets(trails), [trails]);

  const shown = useMemo(() => {
    const filtered = items.filter(i => {
      if (categoryFilter !== "all" && (i.rejection_category ?? "") !== categoryFilter) return false;
      if (!trailMatches(trails[i.url], modelFilter, promptFilter)) return false;
      if (!filter) return true;
      return (
        i.title.toLowerCase().includes(filter.toLowerCase()) ||
        i.source_name.toLowerCase().includes(filter.toLowerCase()) ||
        (i.rejection_reason ?? "").toLowerCase().includes(filter.toLowerCase())
      );
    });
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortKey === "title")    cmp = a.title.localeCompare(b.title);
      else if (sortKey === "source")   cmp = a.source_name.localeCompare(b.source_name);
      else if (sortKey === "category") cmp = (a.rejection_category ?? "").localeCompare(b.rejection_category ?? "");
      else if (sortKey === "score") cmp = (a.positivity_score ?? 0) - (b.positivity_score ?? 0);
      else cmp = a.fetched_at.localeCompare(b.fetched_at); // date
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [items, filter, categoryFilter, modelFilter, promptFilter, trails, sortKey, sortDir]);

  return (
    <div>
      {/* Header */}
      <div className="flex items-start justify-between gap-4 mb-1 flex-wrap">
        <h1 className="text-3xl font-semibold text-ink">Rejection Log</h1>
        <div className="flex flex-col items-end gap-1">
          <button onClick={exportToSite} disabled={exporting || items.length === 0}
            className="bg-ink hover:bg-ink-soft text-white font-medium px-4 py-1.5 text-sm transition-colors disabled:opacity-50">
            {exporting ? "Exporting..." : "Export to public site →"}
          </button>
          {exportMsg && <p className="text-xs text-muted">{exportMsg}</p>}
        </div>
      </div>
      <p className="text-soft text-sm mb-6">
        Articles filtered out by the AI positivity check. Override to send to the review queue.
      </p>

      {/* Stats */}
      {total > 0 && (
        <div className="flex gap-4 mb-6 flex-wrap items-start">
          {/* Total */}
          <div className="bg-white p-4 border border-rule text-center min-w-[110px]">
            <p className="text-3xl font-bold text-ink">{total}</p>
            <p className="text-xs text-muted mt-0.5">articles rejected</p>
          </div>

          {/* Per-source */}
          <div className="bg-white p-4 border border-rule flex-1 min-w-[200px]">
            <p className="text-xs font-semibold text-soft mb-3">Top sources</p>
            <div className="flex flex-col gap-1.5">
              {topSources.map(({ source: src, count }) => {
                const pct = total > 0 ? Math.round((count / total) * 100) : 0;
                return (
                  <div key={src} className="flex items-center gap-2">
                    <span className="text-xs text-ink w-32 truncate shrink-0">{src}</span>
                    <div className="flex-1 h-2 bg-tint overflow-hidden">
                      <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="text-xs text-muted w-14 text-right shrink-0">{count} ({pct}%)</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Per-category */}
          {Object.keys(byCat).length > 0 && (
            <div className="bg-white p-4 border border-rule flex-1 min-w-[200px]">
              <p className="text-xs font-semibold text-soft mb-3">By category</p>
              <div className="flex flex-col gap-1.5">
                {REJECTION_CATEGORIES.filter(c => byCat[c.slug]).map(cat => {
                  const count = byCat[cat.slug] ?? 0;
                  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
                  return (
                    <div key={cat.slug} className="flex items-center gap-2">
                      <span className="text-xs w-36 truncate shrink-0">{cat.emoji} {cat.label}</span>
                      <div className="flex-1 h-2 bg-tint overflow-hidden">
                        <div className="h-full" style={{ width: `${pct}%`, backgroundColor: cat.colorHex }} />
                      </div>
                      <span className="text-xs text-muted w-14 text-right shrink-0">{count} ({pct}%)</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Backfill panel */}
      <div className="bg-white border border-rule p-4 mb-6">
        <div className="flex items-center justify-between gap-4 mb-2 flex-wrap">
          <div>
            <p className="text-sm font-semibold text-ink">Backfill categories</p>
            <p className="text-xs text-muted mt-0.5">
              {uncategorisedCount > 0
                ? `${uncategorisedCount} article${uncategorisedCount !== 1 ? "s" : ""} still need a category. Uses the configured filter provider (Ollama recommended).`
                : "All articles have been categorised. ✓"}
            </p>
          </div>
          <div className="flex gap-2 shrink-0">
            {backfilling ? (
              <button onClick={stopBackfill}
                className="bg-red-100 hover:bg-red-200 text-red-800 font-medium px-4 py-1.5 text-sm transition-colors whitespace-nowrap">
                ⏹ Stop
              </button>
            ) : (
              <button onClick={startBackfill}
                disabled={uncategorisedCount === 0}
                className="bg-tint hover:bg-tint-strong text-ink font-medium px-4 py-1.5 text-sm transition-colors disabled:opacity-50 whitespace-nowrap">
                Backfill now
              </button>
            )}
            <button onClick={resetCategories}
              disabled={backfilling || resetting}
              title="Clear all categories and re-run backfill"
              className="bg-white hover:bg-red-50 text-red-600 border border-red-200 font-medium px-3 py-1.5 text-sm transition-colors disabled:opacity-50 whitespace-nowrap">
              {resetting ? "Resetting…" : "Reset"}
            </button>
          </div>
        </div>

        {backfillLog.length > 0 && (
          <>
            {backfillProgress && !backfillDone && (
              <div className="w-full h-1.5 bg-tint overflow-hidden mb-2">
                <div className="h-full bg-accent transition-all duration-300"
                  style={{ width: `${Math.round((backfillProgress.processed / backfillProgress.total) * 100)}%` }} />
              </div>
            )}
            <div ref={logRef}
              className="bg-ink p-3 text-xs font-mono text-console max-h-40 overflow-y-auto leading-relaxed">
              {backfillLog.map((line, i) => <div key={i}>{line}</div>)}
            </div>
          </>
        )}
      </div>

      {/* Filters */}
      <div className="bg-white px-5 py-3 border border-rule mb-5 flex flex-wrap gap-4 items-center">
        <input
          className="border border-rule-strong px-3 py-1.5 text-sm flex-1 min-w-[200px] focus:outline-none focus:border-ink"
          placeholder="Filter by title, source, or reason…"
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
        <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}
          className="border border-rule-strong px-3 py-1.5 text-sm bg-white focus:outline-none focus:border-ink">
          <option value="all">All categories</option>
          {REJECTION_CATEGORIES.map(c => (
            <option key={c.slug} value={c.slug}>{c.emoji} {c.label}</option>
          ))}
        </select>
        <DecisionFilters
          models={facets.models} prompts={facets.prompts}
          model={modelFilter} prompt={promptFilter}
          onModel={(v) => { setModelFilter(v); setCurrentPage(1); }}
          onPrompt={(v) => { setPromptFilter(v); setCurrentPage(1); }}
        />
        {(filter || categoryFilter !== "all" || modelFilter !== "all" || promptFilter !== "all") && (
          <button onClick={() => { setFilter(""); setCategoryFilter("all"); setModelFilter("all"); setPromptFilter("all"); setCurrentPage(1); }}
            className="text-xs text-muted hover:text-soft transition-colors">
            Clear ✕
          </button>
        )}
        <span className="text-sm text-muted ml-auto">
          {shown.length} of {items.length}
          {total > items.length && <span className="ml-1 text-muted">(most recent {items.length} of {total})</span>}
        </span>
      </div>

      {/* Table */}
      {(() => {
        const totalPages = Math.ceil(shown.length / PAGE_SIZE);
        const pageItems = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
        return shown.length === 0 ? (
        <p className="text-muted text-sm">
          {items.length === 0 ? "No rejections yet — fetch some articles first." : "No matches."}
        </p>
      ) : (
        <>
        <div className="bg-white border border-rule overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-rule bg-panel">
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-soft">
                  <button onClick={() => handleSort("title")} className="flex items-center hover:text-ink transition-colors">
                    Title<SortIcon col="title" />
                  </button>
                </th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-soft hidden md:table-cell">
                  <button onClick={() => handleSort("source")} className="flex items-center hover:text-ink transition-colors">
                    Source<SortIcon col="source" />
                  </button>
                </th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-soft hidden lg:table-cell">
                  <button onClick={() => handleSort("category")} className="flex items-center hover:text-ink transition-colors">
                    Category<SortIcon col="category" />
                  </button>
                </th>
                <th className="text-center px-4 py-2.5 text-xs font-semibold text-soft hidden lg:table-cell">
                  <button onClick={() => handleSort("score")} className="flex items-center justify-center hover:text-ink transition-colors">
                    Score<SortIcon col="score" />
                  </button>
                </th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-soft hidden md:table-cell">Decision</th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-soft whitespace-nowrap">
                  <button onClick={() => handleSort("date")} className="flex items-center hover:text-ink transition-colors">
                    Date<SortIcon col="date" />
                  </button>
                </th>
                <th className="text-right px-4 py-2.5 text-xs font-semibold text-soft">Actions</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((item, i) => {
                const isLast = i === pageItems.length - 1;
                return (
                  <tr key={item.id} className={`${!isLast ? "border-b border-rule" : ""} hover:bg-panel/40 transition-colors`}>

                    {/* Title */}
                    <td className="px-4 py-2.5 max-w-xs">
                      <a href={item.url} target="_blank" rel="noopener noreferrer"
                        className="font-medium text-ink hover:text-muted transition-colors line-clamp-2 leading-snug block">
                        {item.title}
                      </a>
                      {item.rejection_reason && (
                        <p className="text-xs text-red-400 italic mt-0.5 line-clamp-1">✗ {item.rejection_reason}</p>
                      )}
                      {/* On phones the Decision column is hidden; show the trail here instead. */}
                      <div className="md:hidden mt-1">
                        <DecisionTrail steps={trails[item.url]} prompts={prompts} />
                      </div>
                    </td>

                    {/* Source */}
                    <td className="px-4 py-2.5 hidden md:table-cell">
                      <span className="text-xs text-muted whitespace-nowrap">{item.source_name}</span>
                    </td>

                    {/* Category */}
                    <td className="px-4 py-2.5 hidden lg:table-cell">
                      <CategoryBadge slug={item.rejection_category} />
                    </td>

                    {/* Score */}
                    <td className="px-4 py-2.5 text-center hidden lg:table-cell">
                      {item.positivity_score != null ? (
                        <span className={`inline-block text-xs font-bold px-1.5 py-0.5 ${
                          item.positivity_score <= 3 ? "bg-red-100 text-red-700" :
                          item.positivity_score <= 6 ? "bg-tint text-soft" :
                          "bg-green-100 text-green-700"
                        }`}>
                          {item.positivity_score}
                        </span>
                      ) : (
                        <span className="text-faint text-xs">—</span>
                      )}
                    </td>

                    {/* Decision */}
                    <td className="px-4 py-2.5 hidden md:table-cell">
                      <DecisionTrail steps={trails[item.url]} prompts={prompts} />
                    </td>

                    {/* Date */}
                    <td className="px-4 py-2.5 text-xs text-muted whitespace-nowrap">
                      {item.source_pub_date ? (
                        <div>
                          <div title="Original source date">{item.source_pub_date.slice(0, 10)}</div>
                          <div className="text-faint text-[10px]" title="Date and time fetched by us (Brussels local time)">fetched {formatRejectionTimestamp(item.fetched_at)}</div>
                        </div>
                      ) : (
                        <span title="Date and time fetched by us (Brussels local time)">{formatRejectionTimestamp(item.fetched_at)}</span>
                      )}
                    </td>

                    {/* Actions */}
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2 justify-end whitespace-nowrap">
                        <button onClick={() => approve(item.id)}
                          className="text-xs bg-accent-soft hover:bg-accent text-ink font-medium px-2 py-1 transition-colors">
                          Override ↑
                        </button>
                        <button onClick={() => remove(item.id)}
                          className="text-xs text-red-400 hover:text-red-600 transition-colors">
                          Delete
                        </button>
                      </div>
                    </td>

                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between mt-4 text-sm text-soft">
              <button
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="px-3 py-1.5 border border-rule bg-white disabled:opacity-40 hover:border-ink transition-colors text-xs font-medium"
              >
                ← Previous
              </button>
              <span className="text-xs text-muted">
                Page {currentPage} of {totalPages} &nbsp;·&nbsp; {shown.length} results
              </span>
              <button
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="px-3 py-1.5 border border-rule bg-white disabled:opacity-40 hover:border-ink transition-colors text-xs font-medium"
              >
                Next →
              </button>
            </div>
          )}
        </>
      );
      })()}
    </div>
  );
}
