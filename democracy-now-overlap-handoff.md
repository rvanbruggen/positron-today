# Handoff: Democracy Now overlap analysis

Paste the prompt below into a **local** Claude Code session started in `~/Downloads` (where `positron.db` and `positron.db-wal` are).

---

I want to know how much of what the "Democracy Now" RSS feed publishes also appears in the traditional news sources we ingest (The Guardian, The Guardian Europe, The New York Times, De Standaard Binnenland/Buitenland/Economie, BBC, Le Monde, VRT Nws, NRC, etc.).

Data: `positron.db` in this folder, a copy of the Positron Today SQLite database (with its `-wal` file). Open it read-only; don't modify it. The schema is defined in `admin/lib/schema.ts` of github.com/rvanbruggen/positron-today. Relevant tables: `sources`, `raw_articles`, `articles`, `rejected_articles`. First inspect the schema (`.schema`) to find the title, source, date and URL columns.

What we already know (from the repo's exports, 6 Dec 2026):
- Democracy Now: 234 articles from 2026-09-09 to 2026-12-04, all rejected (223 negative, 11 neutral, 0 positive).
- A 7-article sample (3-4 Dec) showed: big news events (Nvidia CEO Senate hearing, Taybeh church arson) were covered heavily by NYT, Guardian, De Standaard and others; Democracy Now's own features (Santa Fe archbishop on the nuclear ban treaty, Nagasaki "Burnt Mary" bust) were not covered anywhere else.

Please:
1. Pull all Democracy Now articles and all other sources' articles (published and rejected) for the same period.
2. For each Democracy Now article, find matches in other sources within ±3 days. Use title similarity plus keyword/entity matching, and handle Dutch, French and German titles (translate titles or use multilingual matching). Exclude the daily "Headlines for <date>" roundups and report them separately.
3. Report: overall overlap %, overlap per traditional source (especially Guardian, NYT, De Standaard), which topics overlap vs. which are unique to Democracy Now, and a list of example matches with dates and sources.
4. Show the match threshold you used, and spot-check a sample of matches by hand so the numbers are trustworthy.
