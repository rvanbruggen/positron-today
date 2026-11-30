/**
 * Positivity Score Tracker.
 *
 * Derives positivity scores from existing pipeline data (raw_articles
 * and rejected_articles) — no external API calls needed. Runs
 * automatically after each pipeline run and commits results to GitHub
 * so the static site can render a trend chart.
 *
 * Scoring: positivity_score 7-10 = positive, 4-6 = neutral, 1-3 = negative.
 * For legacy data where rejected articles have no score: accepted = positive,
 * rejected = negative.
 */

import { commitToGitHub, type StagedFile } from "@/lib/publish-core";
import db from "@/lib/db";

const GITHUB_REPO = process.env.GITHUB_REPO ?? "";
const GITHUB_TOKEN = process.env.GITHUB_TOKEN ?? "";

const DATA_PATH = "site/src/_data/scores.json";
const MAX_DAYS = 90;

interface ScoreEntry {
  date: string;
  source: string;
  url: string;
  score: number;
  total: number;
  breakdown: { positive: number; negative: number; neutral: number };
}

interface ScoresData {
  updated_at: string;
  entries: ScoreEntry[];
}

interface Counts { positive: number; negative: number; neutral: number }

/**
 * Positive / neutral / negative counts per source and publication date, from
 * one grouped query per table (it used to be two queries per source per date,
 * about 11,000 a run). A score of 7-10 is positive, 4-6 neutral, 1-3 negative;
 * an article without a score counts as positive if it was accepted and as
 * negative if it was rejected (legacy data).
 */
async function countsBySourceAndDate(cutoffStr: string): Promise<Map<string, Counts>> {
  const counts = new Map<string, Counts>();
  const tables: Array<{ table: string; unscored: "positive" | "negative" }> = [
    { table: "raw_articles", unscored: "positive" },
    { table: "rejected_articles", unscored: "negative" },
  ];

  for (const { table, unscored } of tables) {
    const result = await db.execute({
      sql: `SELECT source_id, source_pub_date AS d,
              SUM(CASE WHEN positivity_score IS NULL THEN 1 ELSE 0 END)                         AS unscored,
              SUM(CASE WHEN positivity_score >= 7 THEN 1 ELSE 0 END)                            AS positive,
              SUM(CASE WHEN positivity_score >= 4 AND positivity_score < 7 THEN 1 ELSE 0 END)   AS neutral,
              SUM(CASE WHEN positivity_score < 4 THEN 1 ELSE 0 END)                             AS negative
            FROM ${table}
            WHERE source_id IS NOT NULL AND source_pub_date IS NOT NULL AND source_pub_date >= ?
            GROUP BY source_id, source_pub_date`,
      args: [cutoffStr],
    });

    for (const row of result.rows) {
      const key = `${Number(row.source_id)}|${String(row.d)}`;
      const c = counts.get(key) ?? { positive: 0, negative: 0, neutral: 0 };
      c.positive += Number(row.positive);
      c.neutral += Number(row.neutral);
      c.negative += Number(row.negative);
      c[unscored] += Number(row.unscored);
      counts.set(key, c);
    }
  }
  return counts;
}

function cutoffDate(): string {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - MAX_DAYS);
  return cutoff.toISOString().slice(0, 10);
}

async function getAvailableDates(cutoffStr: string): Promise<string[]> {
  const result = await db.execute({
    sql: `
      SELECT DISTINCT source_pub_date as d FROM raw_articles
        WHERE source_pub_date IS NOT NULL AND source_pub_date >= ?
      UNION
      SELECT DISTINCT source_pub_date as d FROM rejected_articles
        WHERE source_pub_date IS NOT NULL AND source_pub_date >= ?
      ORDER BY d ASC
    `,
    args: [cutoffStr, cutoffStr],
  });
  return result.rows.map((r) => String(r.d)).filter(Boolean);
}

async function fetchExistingScores(): Promise<ScoresData> {
  const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${DATA_PATH}`;
  // The raw media type returns the file itself. The default JSON response
  // leaves `content` empty for files over 1 MB, which made every run treat the
  // scores as missing and recompute all of them.
  const headers = {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: "application/vnd.github.raw+json",
  };

  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return { updated_at: "", entries: [] };

    return JSON.parse(await res.text()) as ScoresData;
  } catch (err) {
    console.warn("[score-tracker] Could not fetch existing scores:", err instanceof Error ? err.message : err);
    return { updated_at: "", entries: [] };
  }
}

function pruneOldEntries(entries: ScoreEntry[]): ScoreEntry[] {
  const cutoffStr = cutoffDate();
  return entries.filter((e) => e.date >= cutoffStr);
}

/** With `opts.stage`, the scores file is staged for a batched commit instead of committed. */
export async function runScoreTracker(opts: { stage?: StagedFile[] } = {}): Promise<{
  ok: boolean;
  scored: number;
  failed: number;
}> {
  console.log("[score-tracker] Starting score collection from pipeline data…");

  const result = await db.execute("SELECT id, name, url FROM sources WHERE active = 1 ORDER BY name");
  const allSources = result.rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    url: String(r.url),
  }));

  const existing = await fetchExistingScores();
  const now = new Date().toISOString();

  // Build a set of existing date+source keys to avoid duplicates
  const existingKeys = new Set(
    existing.entries.map((e) => `${e.date}|${e.source}`),
  );

  // Score all available dates, not just today
  const cutoffStr = cutoffDate();
  const dates = await getAvailableDates(cutoffStr);
  console.log(`[score-tracker] ${allSources.length} sources, ${dates.length} dates in DB, ${existingKeys.size} existing entries`);
  if (dates.length > 0) {
    console.log(`[score-tracker] Date range: ${dates[0]} → ${dates[dates.length - 1]}`);
  }

  const results: ScoreEntry[] = [];
  let skipped = 0;
  let deduped = 0;

  const counts = await countsBySourceAndDate(cutoffStr);

  for (const date of dates) {
    for (const source of allSources) {
      if (existingKeys.has(`${date}|${source.name}`)) { deduped++; continue; }
      const c = counts.get(`${source.id}|${date}`);
      const total = c ? c.positive + c.neutral + c.negative : 0;
      if (!c || total === 0) { skipped++; continue; }
      results.push({
        date,
        source: source.name,
        url: source.url,
        score: Math.round((c.positive / total) * 100),
        total,
        breakdown: { positive: c.positive, negative: c.negative, neutral: c.neutral },
      });
    }
  }

  console.log(`[score-tracker] ${results.length} new scores, ${deduped} already existed, ${skipped} had no articles`);

  if (results.length === 0) {
    console.log("[score-tracker] No new scores to add, skipping commit");
    return { ok: false, scored: 0, failed: skipped };
  }

  const allEntries = pruneOldEntries([...existing.entries, ...results]);

  const data: ScoresData = {
    updated_at: now,
    entries: allEntries,
  };

  // No indentation: pretty-printing made the file a third larger and pushed it
  // past GitHub's 1 MB limit for the contents API.
  const content = JSON.stringify(data);
  console.log(`[score-tracker] Committing ${allEntries.length} entries (${Math.round(content.length / 1024)} KB)…`);

  const message = `Update positivity scores (${now.slice(0, 10)})`;
  if (opts.stage) {
    opts.stage.push({ path: DATA_PATH, content, message });
    console.log(`[score-tracker] Staged ${results.length} new scores for the batched commit`);
    return { ok: true, scored: results.length, failed: skipped };
  }

  try {
    await commitToGitHub(DATA_PATH, content, message);
    console.log(`[score-tracker] Committed ${results.length} new scores across ${dates.length} dates`);
  } catch (err) {
    const cause = err instanceof Error && "cause" in err ? ` cause=${(err as { cause?: unknown }).cause}` : "";
    console.error(`[score-tracker] Commit failed: ${err instanceof Error ? err.message : err}${cause}`);
    throw err;
  }
  return { ok: true, scored: results.length, failed: skipped };
}
