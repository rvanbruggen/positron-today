import type { Metadata } from "next";
import Link from "next/link";
import { APP_VERSION } from "@/lib/version";
import { getSettings } from "@/lib/settings";
import MobileNav from "@/app/components/MobileNav";
import ServiceWorkerRegistration from "@/app/components/ServiceWorkerRegistration";
import "./globals.css";

export const metadata: Metadata = {
  title: "Positron Today - Admin",
  description: "Admin panel for the Positron Today positive news site",
  manifest: "/manifest.json",
  icons: {
    icon: "/favicon.png",
    apple: "/apple-touch-icon-v2.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Positron",
  },
  other: {
    "mobile-web-app-capable": "yes",
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let positronitronMode: "off" | "fetch" | "summarise" | "full" = "off";
  try {
    const settings = await getSettings();
    positronitronMode = settings.positronitron_mode;
  } catch { /* settings table may not exist yet */ }
  const positronitronActive = positronitronMode !== "off";
  const modeBadge: Record<typeof positronitronMode, { label: string; title: string }> = {
    off:       { label: "",                 title: "" },
    fetch:     { label: "AUTO · fetch",   title: "Positronitron is fetching only — click to manage" },
    summarise: { label: "AUTO · drafts",  title: "Positronitron fetches + drafts summaries — click to manage" },
    full:      { label: "AUTO",           title: "Positronitron is fully autonomous — click to manage" },
  };
  return (
    <html lang="en">
      <head>
        <meta name="theme-color" content="#ffcc14" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
      </head>
      <body className="font-sans bg-white text-ink min-h-screen flex flex-col">
        <ServiceWorkerRegistration />
        <nav className="bg-accent border-b border-ink relative">
          <div className="max-w-screen-2xl mx-auto px-4 py-3 flex items-center gap-4 md:gap-6">
            <Link href="/" className="flex items-center gap-2 font-serif text-2xl font-semibold text-ink tracking-tight shrink-0">
              {/* Positron atom icon: three orbitals + nucleus with + */}
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="34" height="34" aria-hidden="true">
                <g fill="none" stroke="#121212" strokeWidth="6">
                  <ellipse cx="50" cy="50" rx="46" ry="16"/>
                  <ellipse cx="50" cy="50" rx="46" ry="16" transform="rotate(60 50 50)"/>
                  <ellipse cx="50" cy="50" rx="46" ry="16" transform="rotate(120 50 50)"/>
                </g>
                <circle cx="50" cy="50" r="22" fill="#ffcc14"/>
                <circle cx="50" cy="50" r="19" fill="#121212"/>
                <path d="M50 38v24M38 50h24" stroke="#ffcc14" strokeWidth="7.5"/>
              </svg>
              <span className="hidden sm:inline">Positron Today</span>
            </Link>
            <span className="text-ink text-sm hidden sm:inline">admin</span>

            {/* Desktop nav links — hidden on mobile */}
            <div className="hidden md:flex gap-5 ml-6 text-sm font-medium text-ink">
              <Link href="/sources" className="hover:underline underline-offset-4 decoration-2">Sources</Link>
              <Link href="/tags" className="hover:underline underline-offset-4 decoration-2">Tags</Link>
              <Link href="/preview" className="hover:underline underline-offset-4 decoration-2">Fetch &amp; Filter</Link>
              <Link href="/scheduled" className="hover:underline underline-offset-4 decoration-2">Summarise &amp; Publish</Link>
              <Link href="/history" className="hover:underline underline-offset-4 decoration-2">History</Link>
              <Link href="/editorials" className="hover:underline underline-offset-4 decoration-2">Editorials</Link>
              <Link href="/rejections" className="hover:underline underline-offset-4 decoration-2">Rejections</Link>
              <Link href="/settings" className="hover:underline underline-offset-4 decoration-2">Settings</Link>
            </div>

            {/* Right cluster — always visible */}
            <div className="ml-auto flex items-center gap-2 md:gap-3">
              {positronitronActive && (
                <Link href="/settings" className="text-xs bg-ink text-accent px-2.5 py-1 font-semibold" title={modeBadge[positronitronMode].title}>
                  {modeBadge[positronitronMode].label}
                </Link>
              )}
              <span className="text-xs text-ink hidden sm:inline">v{APP_VERSION}</span>
              <a
                href="https://positron.today/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs bg-ink text-white px-3 py-1.5 hover:bg-ink-soft transition-colors font-medium hidden md:inline-block"
              >
                View site ↗
              </a>
            </div>

            {/* Mobile hamburger menu */}
            <MobileNav />
          </div>
        </nav>
        <main className="max-w-screen-2xl mx-auto px-4 py-6 md:py-8 flex-1 w-full">
          {children}
        </main>
        <footer className="max-w-screen-2xl mx-auto w-full px-4 py-4 text-center text-xs text-muted">
          Positron Today admin · v{APP_VERSION} ·{" "}
          <a
            href="https://github.com/rvanbruggen/positron-today/blob/main/LICENSE"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-soft transition-colors underline"
            title="Source code licensed under the MIT License"
          >
            MIT License
          </a>
        </footer>
      </body>
    </html>
  );
}
