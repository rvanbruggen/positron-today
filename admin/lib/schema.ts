import db from "./db";

export async function initSchema() {
  // Core tables (idempotent)
  await db.executeMultiple(`
    CREATE TABLE IF NOT EXISTS sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('rss', 'website')),
      language TEXT NOT NULL DEFAULT 'en',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS topics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      emoji TEXT NOT NULL DEFAULT '📰',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS raw_articles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER NOT NULL REFERENCES sources(id),
      url TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      content TEXT,
      fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'discarded'))
    );

    CREATE TABLE IF NOT EXISTS articles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      raw_article_id INTEGER REFERENCES raw_articles(id),
      topic_id INTEGER REFERENCES topics(id),
      source_url TEXT NOT NULL,
      source_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'scheduled', 'published')),
      publish_date TEXT,
      title_nl TEXT,
      title_fr TEXT,
      title_en TEXT,
      summary_nl TEXT,
      summary_fr TEXT,
      summary_en TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      published_at TEXT
    );
  `);

  // Migrations — each is safe to run repeatedly; errors are silently ignored
  const migrations = [
    // v0.4: per-article emoji chosen by Claude during summarisation
    "ALTER TABLE articles ADD COLUMN article_emoji TEXT",

    // v0.4: many-to-many article ↔ tag join table
    `CREATE TABLE IF NOT EXISTS article_tags (
      article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
      tag_id     INTEGER NOT NULL REFERENCES topics(id)   ON DELETE CASCADE,
      PRIMARY KEY (article_id, tag_id)
    )`,

    // v0.7: RSS feed URL separate from website URL on sources
    "ALTER TABLE sources ADD COLUMN feed_url TEXT",

    // v0.7: store AI-rejected articles with reason for the negativity-bias log
    `CREATE TABLE IF NOT EXISTS rejected_articles (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id      INTEGER REFERENCES sources(id) ON DELETE SET NULL,
      source_name    TEXT NOT NULL DEFAULT '',
      url            TEXT NOT NULL UNIQUE,
      title          TEXT NOT NULL,
      snippet        TEXT,
      rejection_reason TEXT,
      fetched_at     TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // v0.8: key-value settings store for configurable LLM providers
    `CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,

    // v0.8.1: remember the GitHub path used when an article was first published
    // so re-publishing always overwrites the same file instead of creating a new one
    "ALTER TABLE articles ADD COLUMN published_path TEXT",

    // v0.9: rejection category slug for breakdown charts + backfill support
    "ALTER TABLE rejected_articles ADD COLUMN rejection_category TEXT",

    // v0.10: original source publication date captured from RSS isoDate/pubDate
    "ALTER TABLE raw_articles ADD COLUMN source_pub_date TEXT",

    // v0.10: same field on rejected_articles so rejections also carry the source date
    "ALTER TABLE rejected_articles ADD COLUMN source_pub_date TEXT",

    // v1.3: og:image captured at summarise time, stored for card thumbnails on the public site
    "ALTER TABLE articles ADD COLUMN image_url TEXT",

    // v1.11: timestamp of social media posting (previously referenced but never migrated)
    "ALTER TABLE articles ADD COLUMN social_posted_at TEXT",

    // v1.11: opt-in flag — when set, publish-scheduled also triggers a social media announcement
    "ALTER TABLE articles ADD COLUMN post_to_social_on_publish INTEGER NOT NULL DEFAULT 0",

    // v1.12: featured flag — card spans two columns on the public site
    "ALTER TABLE articles ADD COLUMN featured INTEGER NOT NULL DEFAULT 0",

    // v1.13: positivity score (1-10) assigned by the LLM during filtering
    "ALTER TABLE articles ADD COLUMN positivity_score REAL",
    "ALTER TABLE raw_articles ADD COLUMN positivity_score REAL",

    // v2.17: English-translated title/snippet for sources whose input language
    // is NOT one of the three output languages (en/nl/fr). Lets the human
    // reviewer evaluate Spanish/German/Danish/etc. articles on the Preview page
    // without having to read the original. Populated at fetch time as part of
    // the same LLM call that does the positivity filter.
    "ALTER TABLE raw_articles ADD COLUMN preview_title_en TEXT",
    "ALTER TABLE raw_articles ADD COLUMN preview_snippet_en TEXT",

    // Staging queue for the two-phase pipeline. Phase 1 (fetch) pulls RSS
    // items and inserts new ones here. Phase 2 (classify) drains this queue
    // through the LLM filter into raw_articles or rejected_articles.
    `CREATE TABLE IF NOT EXISTS pending_items (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id       INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      url             TEXT NOT NULL UNIQUE,
      title           TEXT NOT NULL,
      snippet         TEXT,
      source_pub_date TEXT,
      queued_at       TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // v2.20: server-side pipeline runs. Tracks progress so the client can
    // disconnect (e.g. mobile backgrounding) without interrupting the work.
    // Each row is one full fetch-feeds → classify cycle.
    `CREATE TABLE IF NOT EXISTS pipeline_runs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      status     TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'done', 'error')),
      phase      TEXT NOT NULL DEFAULT 'fetch',
      offset     INTEGER NOT NULL DEFAULT 0,
      total_sources   INTEGER NOT NULL DEFAULT 0,
      sources_done    INTEGER NOT NULL DEFAULT 0,
      queued     INTEGER NOT NULL DEFAULT 0,
      classified INTEGER NOT NULL DEFAULT 0,
      added      INTEGER NOT NULL DEFAULT 0,
      filtered   INTEGER NOT NULL DEFAULT 0,
      errored    INTEGER NOT NULL DEFAULT 0,
      queue_depth     INTEGER NOT NULL DEFAULT 0,
      error_message   TEXT,
      log        TEXT NOT NULL DEFAULT '[]',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT
    )`,

    // v2.23: task queue — each pipeline run is broken into discrete tasks
    // that any caller (browser poll or external cron) can pick up and execute.
    `CREATE TABLE IF NOT EXISTS pipeline_tasks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id      INTEGER NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL,
      seq         INTEGER NOT NULL DEFAULT 0,
      status      TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'done', 'error')),
      payload     TEXT NOT NULL DEFAULT '{}',
      error       TEXT,
      started_at  TEXT,
      finished_at TEXT
    )`,

    // v2.26: social digest — hand-pick articles for periodic bundled social posts
    "ALTER TABLE articles ADD COLUMN digest_pick INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE articles ADD COLUMN digest_posted_at TEXT",

    // v2.36: server-side "Summarise all" runs. Tracks progress so the
    // browser can disconnect (close the tab, background the app) without
    // interrupting the work — exactly like pipeline_runs does for fetch +
    // classify. Each row is one bulk-summarise-drafts cycle.
    `CREATE TABLE IF NOT EXISTS summarise_runs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      status        TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'done', 'error')),
      total         INTEGER NOT NULL DEFAULT 0,
      done          INTEGER NOT NULL DEFAULT 0,
      succeeded     INTEGER NOT NULL DEFAULT 0,
      failed        INTEGER NOT NULL DEFAULT 0,
      current_title TEXT,
      error_message TEXT,
      log           TEXT NOT NULL DEFAULT '[]',
      started_at    TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at   TEXT
    )`,

    // v2.38: Substack cross-posting
    "ALTER TABLE articles ADD COLUMN post_to_substack INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE articles ADD COLUMN substack_posted_at TEXT",

    // v3.1: Editorials — original long-form articles written by the site author
    `CREATE TABLE IF NOT EXISTS editorials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'ready', 'scheduled', 'published')),
      source_language TEXT NOT NULL DEFAULT 'en' CHECK(source_language IN ('en', 'nl', 'fr')),
      content_en TEXT,
      content_nl TEXT,
      content_fr TEXT,
      title_en TEXT,
      title_nl TEXT,
      title_fr TEXT,
      summary_en TEXT,
      summary_nl TEXT,
      summary_fr TEXT,
      article_emoji TEXT DEFAULT '✍️',
      image_filename TEXT,
      image_data TEXT,
      article_id INTEGER REFERENCES articles(id),
      published_path TEXT,
      published_at TEXT,
      post_to_substack INTEGER NOT NULL DEFAULT 1,
      substack_posted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // v3.2: Scheduled editorial publishing
    "ALTER TABLE editorials ADD COLUMN publish_date TEXT",

    // v3.6: ElevenLabs audio generation tracking
    // Must come BEFORE the table recreation so the column is copied across.
    "ALTER TABLE editorials ADD COLUMN audio_generated_at TEXT",

    // v3.2.1: Widen the CHECK constraint to include 'scheduled' status.
    // SQLite cannot ALTER a CHECK, so recreate the table.
    `CREATE TABLE IF NOT EXISTS editorials_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'ready', 'scheduled', 'published')),
      source_language TEXT NOT NULL DEFAULT 'en' CHECK(source_language IN ('en', 'nl', 'fr')),
      content_en TEXT,
      content_nl TEXT,
      content_fr TEXT,
      title_en TEXT,
      title_nl TEXT,
      title_fr TEXT,
      summary_en TEXT,
      summary_nl TEXT,
      summary_fr TEXT,
      article_emoji TEXT DEFAULT '✍️',
      image_filename TEXT,
      image_data TEXT,
      article_id INTEGER REFERENCES articles(id),
      published_path TEXT,
      published_at TEXT,
      post_to_substack INTEGER NOT NULL DEFAULT 1,
      substack_posted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      publish_date TEXT,
      audio_generated_at TEXT
    )`,
    `INSERT OR IGNORE INTO editorials_new
       SELECT id, slug, status, source_language,
              content_en, content_nl, content_fr,
              title_en, title_nl, title_fr,
              summary_en, summary_nl, summary_fr,
              article_emoji, image_filename, image_data,
              article_id, published_path, published_at,
              post_to_substack, substack_posted_at,
              created_at, updated_at, publish_date,
              audio_generated_at
       FROM editorials`,
    "DROP TABLE IF EXISTS editorials",
    "ALTER TABLE editorials_new RENAME TO editorials",

  // v3.4: per-source health tracking — record fetch outcomes so the admin
    // UI can surface broken feeds and auto-pause repeat offenders.
    "ALTER TABLE sources ADD COLUMN last_fetch_status TEXT",
    "ALTER TABLE sources ADD COLUMN last_fetch_error TEXT",
    "ALTER TABLE sources ADD COLUMN last_fetch_at TEXT",
    "ALTER TABLE sources ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sources ADD COLUMN paused INTEGER NOT NULL DEFAULT 0",
  ];

  for (const sql of migrations) {
    try { await db.execute(sql); } catch { /* already applied */ }
  }

  // v2.24: claim column so concurrent classify batches don't process the same rows
  try { await db.execute("ALTER TABLE pending_items ADD COLUMN claimed_at TEXT"); } catch { /* already applied */ }

  // v3.3: positivity score on rejected articles (matches raw_articles column)
  try { await db.execute("ALTER TABLE rejected_articles ADD COLUMN positivity_score REAL"); } catch { /* already applied */ }

  // v4.4: story folding. story_id is the id of the story's first article (NULL
  // until matched); fold_reason marks rows the pipeline took out of the queue
  // itself, so they are never mistaken for a human discard.
  try { await db.execute("ALTER TABLE raw_articles ADD COLUMN story_id INTEGER"); } catch { /* already applied */ }
  try { await db.execute("ALTER TABLE raw_articles ADD COLUMN fold_reason TEXT"); } catch { /* already applied */ }
  try { await db.execute("CREATE INDEX IF NOT EXISTS idx_raw_articles_story_id ON raw_articles(story_id)"); } catch { /* already applied */ }

  // v4.13: the score tracker groups by source and publication date; without
  // these indexes each run scanned both tables thousands of times.
  try { await db.execute("CREATE INDEX IF NOT EXISTS idx_raw_articles_source_pub ON raw_articles(source_id, source_pub_date)"); } catch { /* already applied */ }
  try { await db.execute("CREATE INDEX IF NOT EXISTS idx_rejected_articles_source_pub ON rejected_articles(source_id, source_pub_date)"); } catch { /* already applied */ }

  // v4.4: failed classifications are retried on later runs instead of deleted
  try { await db.execute("ALTER TABLE pending_items ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0"); } catch { /* already applied */ }

  // v4.6: decision provenance (see lib/decision-log.ts). prompt_versions holds
  // each distinct editable prompt once, keyed by its hash; decisions is an
  // append-only log of every accept / reject / pick / summarise, recording who
  // or what made it, with which model and which prompt version.
  try {
    await db.execute(`CREATE TABLE IF NOT EXISTS prompt_versions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      kind       TEXT NOT NULL,
      sha256     TEXT NOT NULL,
      text       TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (kind, sha256)
    )`);
  } catch { /* already applied */ }
  try {
    await db.execute(`CREATE TABLE IF NOT EXISTS decisions (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      url               TEXT NOT NULL,
      stage             TEXT NOT NULL,
      actor             TEXT NOT NULL CHECK(actor IN ('llm', 'human', 'rule')),
      verdict           TEXT NOT NULL,
      reason            TEXT,
      category          TEXT,
      score             REAL,
      provider          TEXT,
      model             TEXT,
      prompt_version_id INTEGER REFERENCES prompt_versions(id),
      call_path         TEXT,
      run_id            INTEGER,
      app_version       TEXT,
      created_at        TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  } catch { /* already applied */ }
  try { await db.execute("CREATE INDEX IF NOT EXISTS idx_decisions_url ON decisions(url)"); } catch { /* already applied */ }
  try { await db.execute("CREATE INDEX IF NOT EXISTS idx_decisions_stage_created ON decisions(stage, created_at)"); } catch { /* already applied */ }

  // v4.1: last audio-generation error, so a failed run is visible in the admin
  // instead of only in the container logs.
  try { await db.execute("ALTER TABLE editorials ADD COLUMN audio_error TEXT"); } catch { /* already applied */ }

  // One-time data migration: promote existing topic_id → article_tags
  try {
    await db.execute(`
      INSERT OR IGNORE INTO article_tags (article_id, tag_id)
      SELECT id, topic_id FROM articles WHERE topic_id IS NOT NULL
    `);
  } catch { /* already migrated */ }

  // v4.0.5: one article row per source article. Positronitron already used
  // INSERT OR IGNORE on raw_article_id, but with no unique index there was
  // nothing to conflict on, so the statement could never actually ignore and
  // two concurrent runs each inserted their own row for the same story.
  //
  // Unlike the migrations above this is NOT swallowed silently: if duplicates
  // already exist the index cannot be created, and a silent failure would
  // leave the guard permanently absent while looking installed.
  try {
    await db.execute(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_raw_article_id ON articles(raw_article_id) WHERE raw_article_id IS NOT NULL"
    );
  } catch (err) {
    const dupes = await db.execute(`
      SELECT raw_article_id, COUNT(*) AS n FROM articles
      WHERE raw_article_id IS NOT NULL
      GROUP BY raw_article_id HAVING n > 1
    `).catch(() => null);
    console.error(
      `[schema] Could not create idx_articles_raw_article_id: ${err instanceof Error ? err.message : err}. ` +
      `${dupes ? dupes.rows.length : "?"} source article(s) have more than one article row — ` +
      `de-duplicate them and restart to install the guard.`
    );
  }

  // Backfill audio_generated_at for editorials that have audio files on
  // GitHub but lost their DB timestamp due to the table-recreation bug
  // (editorials_new didn't include the column prior to v3.6.7).
  backfillAudioTimestamps().catch(() => {});
}

async function backfillAudioTimestamps() {
  const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
  const GITHUB_REPO = process.env.GITHUB_REPO;
  if (!GITHUB_TOKEN || !GITHUB_REPO) return;

  const missing = await db.execute(
    "SELECT id, slug FROM editorials WHERE audio_generated_at IS NULL AND status = 'published'"
  );
  if (missing.rows.length === 0) return;

  const headers = { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: "application/vnd.github+json" };
  let audioFiles: string[];
  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/contents/site/src/assets/editorials/audio`,
      { headers, signal: AbortSignal.timeout(10_000) }
    );
    if (!res.ok) return;
    const entries = await res.json() as { name: string }[];
    audioFiles = entries.map((e) => e.name);
  } catch { return; }

  let backfilled = 0;
  for (const row of missing.rows) {
    const slug = String(row.slug);
    if (audioFiles.includes(`${slug}-en.mp3`)) {
      await db.execute({
        sql: "UPDATE editorials SET audio_generated_at = datetime('now') WHERE id = ?",
        args: [row.id],
      });
      backfilled++;
    }
  }
  if (backfilled > 0) {
    console.log(`[schema] Backfilled audio_generated_at for ${backfilled} editorial(s)`);
  }
}
