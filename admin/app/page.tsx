export const dynamic = "force-dynamic";

import Link from "next/link";
import { initSchema } from "@/lib/schema";
import db from "@/lib/db";

export default async function DashboardPage() {
  await initSchema();

  const [sourcesResult, topicsResult, pendingResult, scheduledResult] =
    await Promise.all([
      db.execute("SELECT COUNT(*) as count FROM sources WHERE active = 1"),
      db.execute("SELECT COUNT(*) as count FROM topics"),
      db.execute("SELECT COUNT(*) as count FROM raw_articles WHERE status = 'pending'"),
      db.execute("SELECT COUNT(*) as count FROM articles WHERE status = 'scheduled'"),
    ]);

  const stats = {
    sources: Number(sourcesResult.rows[0].count),
    topics: Number(topicsResult.rows[0].count),
    pending: Number(pendingResult.rows[0].count),
    scheduled: Number(scheduledResult.rows[0].count),
  };

  return (
    <div>
      <h1 className="text-3xl font-semibold text-ink mb-1">Dashboard</h1>
      <p className="text-soft text-sm mb-8">
        Good morning! Here&apos;s where things stand.
      </p>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        {[
          { label: "Active sources", value: stats.sources, href: "/sources" },
          { label: "Topics", value: stats.topics, href: "/topics" },
          { label: "Pending review", value: stats.pending, href: "/preview" },
          { label: "Ready to publish", value: stats.scheduled, href: "/scheduled" },
        ].map((stat) => (
          <Link
            key={stat.label}
            href={stat.href}
            className="bg-white p-5 border border-rule hover:border-ink transition-colors"
          >
            <div className="font-serif text-4xl font-semibold text-ink">{stat.value}</div>
            <div className="text-sm text-muted mt-1">{stat.label}</div>
          </Link>
        ))}
      </div>

      <div className="grid md:grid-cols-2 gap-6">
        <div className="bg-white p-6 border border-rule">
          <h2 className="text-xl font-semibold text-ink mb-3">Quick actions</h2>
          <div className="flex flex-col gap-2">
            <Link href="/preview" className="text-sm text-soft hover:text-ink">
              → Fetch &amp; review new articles manually
            </Link>
            <Link href="/sources" className="text-sm text-soft hover:text-ink">
              → Add a new source
            </Link>
            <Link href="/scheduled" className="text-sm text-soft hover:text-ink">
              → View upcoming publications
            </Link>
          </div>
        </div>

        <div className="bg-white p-6 border border-rule">
          <h2 className="text-xl font-semibold text-ink mb-3">About this system</h2>
          <p className="text-sm text-soft leading-relaxed">
            Positiviteiten curates positive news from around the world. Add sources,
            fetch articles, write summaries in Dutch, French and English, then publish
            to the public site.
          </p>
        </div>
      </div>
    </div>
  );
}
