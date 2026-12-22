"use client";

import { useEffect, useState, useRef } from "react";

type Editorial = {
  id: number;
  slug: string;
  status: "draft" | "ready" | "scheduled" | "published";
  source_language: string;
  title_en: string | null;
  title_nl: string | null;
  title_fr: string | null;
  summary_en: string | null;
  summary_nl: string | null;
  summary_fr: string | null;
  content_en: string | null;
  content_nl: string | null;
  content_fr: string | null;
  article_emoji: string | null;
  image_filename: string | null;
  article_id: number | null;
  post_to_substack: number;
  substack_posted_at: string | null;
  publish_date: string | null;
  published_at: string | null;
  audio_generated_at: string | null;
  audio_error: string | null;
  created_at: string;
  updated_at: string;
};

const STATUS_BADGE: Record<string, { bg: string; text: string; label: string }> = {
  draft:     { bg: "bg-gray-200", text: "text-gray-700", label: "Draft" },
  ready:     { bg: "bg-green-200", text: "text-green-800", label: "Ready" },
  scheduled: { bg: "bg-blue-200", text: "text-blue-800", label: "Scheduled" },
  published: { bg: "bg-tint-strong", text: "text-ink", label: "Published" },
};

const LANG_OPTIONS = [
  { value: "en", label: "🇬🇧 English" },
  { value: "nl", label: "🇳🇱 Nederlands" },
  { value: "fr", label: "🇫🇷 Français" },
];

export default function EditorialsPage() {
  const [editorials, setEditorials] = useState<Editorial[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<"list" | "create" | "detail">("list");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selected, setSelected] = useState<Editorial | null>(null);

  // Create form state
  const [createLang, setCreateLang] = useState("en");
  const [createContent, setCreateContent] = useState("");
  const [createTitle, setCreateTitle] = useState("");
  const [createImageFiles, setCreateImageFiles] = useState<File[]>([]);
  const [createSubstack, setCreateSubstack] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // Action state
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // Whether editorial audio is switched on in Settings — the ElevenLabs
  // cloned voice needs a paid plan, so the whole feature is opt-in.
  const [audioEnabled, setAudioEnabled] = useState(false);

  // Schedule state
  const [scheduleDate, setScheduleDate] = useState("");

  // Edit state for translations
  const [editFields, setEditFields] = useState<Record<string, string>>({});

  // Preview state
  const [preview, setPreview] = useState<{
    editorial: { path: string; content: string };
    card: { path: string; content: string };
    images: string[];
  } | null>(null);
  const [previewTab, setPreviewTab] = useState<"rendered" | "source">("rendered");
  const previewRef = useRef<HTMLDivElement>(null);

  async function fetchList() {
    setLoading(true);
    const res = await fetch("/api/editorials");
    const data = await res.json();
    setEditorials(data);
    setLoading(false);
  }

  async function fetchDetail(id: number) {
    const res = await fetch(`/api/editorials/${id}`);
    const data = await res.json();
    setSelected(data);
    setEditFields({
      title_en: data.title_en ?? "",
      title_nl: data.title_nl ?? "",
      title_fr: data.title_fr ?? "",
      summary_en: data.summary_en ?? "",
      summary_nl: data.summary_nl ?? "",
      summary_fr: data.summary_fr ?? "",
      content_en: data.content_en ?? "",
      content_nl: data.content_nl ?? "",
      content_fr: data.content_fr ?? "",
    });
  }

  useEffect(() => { fetchList(); }, []);

  useEffect(() => {
    fetch("/api/llm-settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAudioEnabled(d?.editorial_audio_enabled === "true"))
      .catch(() => setAudioEnabled(false));
  }, []);

  function openDetail(id: number) {
    setSelectedId(id);
    setView("detail");
    fetchDetail(id);
  }

  async function handleCreate() {
    setError(""); setSuccess("");
    if (!createContent.trim()) { setError("Please upload or paste markdown content."); return; }

    setBusy("Creating...");
    const images: { filename: string; data: string }[] = [];
    for (const file of createImageFiles) {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      images.push({ filename: file.name, data: btoa(binary) });
    }

    const res = await fetch("/api/editorials", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: createContent,
        source_language: createLang,
        title: createTitle || undefined,
        images,
        post_to_substack: createSubstack ? 1 : 0,
      }),
    });

    const data = await res.json();
    setBusy("");
    if (!res.ok) { setError(data.error ?? "Failed to create editorial"); return; }

    setSuccess("Editorial created.");
    setCreateContent(""); setCreateTitle(""); setCreateImageFiles([]); setCreateSubstack(true);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (imageInputRef.current) imageInputRef.current.value = "";
    await fetchList();
    openDetail(data.id);
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.endsWith(".md") || file.name.endsWith(".txt") || file.type.startsWith("text/")) {
      const text = await file.text();
      setCreateContent(text);
      const headingMatch = text.match(/^#\s+(.+)/m);
      if (headingMatch && !createTitle) setCreateTitle(headingMatch[1]);
    } else {
      setError("Please upload a .md or .txt file");
    }
  }

  async function handleTranslate() {
    if (!selectedId) return;
    setError(""); setSuccess("");
    setBusy("Translating — this may take a minute...");
    const res = await fetch(`/api/editorials/${selectedId}/translate`, { method: "POST" });
    const data = await res.json();
    setBusy("");
    if (!res.ok) { setError(data.error ?? "Translation failed"); return; }
    setSuccess("Translation complete.");
    await fetchDetail(selectedId);
    await fetchList();
  }

  async function handleSaveEdits() {
    if (!selectedId) return;
    setError(""); setSuccess("");
    setBusy("Saving...");
    const res = await fetch(`/api/editorials/${selectedId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editFields),
    });
    const data = await res.json();
    setBusy("");
    if (!res.ok) { setError(data.error ?? "Save failed"); return; }
    setSuccess("Saved.");
    await fetchDetail(selectedId);
  }

  async function handlePreview() {
    if (!selectedId) return;
    setError(""); setPreview(null);
    setBusy("Generating preview...");
    const res = await fetch(`/api/editorials/${selectedId}/preview`);
    const data = await res.json();
    setBusy("");
    if (!res.ok) { setError(data.error ?? "Preview failed"); return; }
    setPreview(data);
    setPreviewTab("rendered");
    setTimeout(() => previewRef.current?.scrollIntoView({ behavior: "smooth" }), 100);
  }

  async function handlePublish() {
    if (!selectedId) return;
    setError(""); setSuccess("");
    setBusy("Publishing...");
    const res = await fetch(`/api/editorials/${selectedId}/publish`, { method: "POST" });
    const data = await res.json();
    setBusy("");
    if (!res.ok) { setError(data.error ?? "Publish failed"); return; }
    setSuccess(`Published! ${data.substackUrl ? `Substack: ${data.substackUrl}` : ""}`);
    await fetchDetail(selectedId);
    await fetchList();
  }

  async function handleSchedule() {
    if (!selectedId || !scheduleDate) return;
    setError(""); setSuccess("");
    setBusy("Scheduling...");
    const res = await fetch(`/api/editorials/${selectedId}/schedule`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publish_date: scheduleDate }),
    });
    const data = await res.json();
    setBusy("");
    if (!res.ok) { setError(data.error ?? "Schedule failed"); return; }
    setSuccess(`Scheduled for ${scheduleDate}`);
    await fetchDetail(selectedId);
    await fetchList();
  }

  async function handleUnschedule() {
    if (!selectedId) return;
    setError(""); setSuccess("");
    setBusy("Unscheduling...");
    const res = await fetch(`/api/editorials/${selectedId}/schedule`, { method: "DELETE" });
    const data = await res.json();
    setBusy("");
    if (!res.ok) { setError(data.error ?? "Unschedule failed"); return; }
    setSuccess("Unscheduled — editorial is back to Ready");
    setScheduleDate("");
    await fetchDetail(selectedId);
    await fetchList();
  }

  async function handleDelete(id: number, isPublished: boolean) {
    const msg = isPublished
      ? "This will remove the editorial from the live site and delete it permanently. Continue?"
      : "Delete this editorial?";
    if (!confirm(msg)) return;
    setBusy("Deleting…");
    try {
      const res = await fetch(`/api/editorials/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Delete failed");
        return;
      }
      setView("list");
      setSelected(null);
      await fetchList();
    } finally {
      setBusy("");
    }
  }

  async function handlePostSubstack(id: number) {
    setError(""); setSuccess("");
    setBusy("Posting to Substack…");
    try {
      const res = await fetch(`/api/editorials/${id}/post-substack`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? "Substack post failed"); return; }
      setSuccess(`Posted to Substack: ${data.url}`);
      await fetchDetail(id);
      await fetchList();
    } finally {
      setBusy("");
    }
  }

  async function handlePostSocial(editorialId: number, articleId: number | null) {
    if (!articleId) { setError("No linked article found — cannot post to social media"); return; }
    setError(""); setSuccess("");
    setBusy("Posting to social media…");
    try {
      const res = await fetch("/api/post-social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: articleId }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? "Social post failed"); return; }
      const platforms = data.platforms?.join(", ") ?? "all";
      setSuccess(`Posted to social media (${platforms})`);
      if (data.warning) setError(data.warning);
    } finally {
      setBusy("");
    }
  }

  async function handleGenerateAudio(id: number) {
    setError(""); setSuccess("");
    setBusy("Starting audio generation...");
    try {
      const res = await fetch(`/api/editorials/${id}/generate-audio`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? "Audio generation failed"); setBusy(""); return; }
      setSuccess("Audio generation started — this runs in the background. You can leave this page.");
      setBusy("");
      // Poll for completion. Generation happens after the response has gone
      // out, so success and failure both arrive via the row, not the request.
      const poll = setInterval(async () => {
        const check = await fetch(`/api/editorials/${id}`);
        if (check.ok) {
          const ed = await check.json();
          if (ed.audio_error) {
            clearInterval(poll);
            setSuccess("");
            setError(`Audio generation failed: ${ed.audio_error}`);
            await fetchDetail(id);
            return;
          }
          if (ed.audio_generated_at && (!selected?.audio_generated_at || ed.audio_generated_at !== selected.audio_generated_at)) {
            clearInterval(poll);
            setSuccess("Audio generation complete.");
            await fetchDetail(id);
            await fetchList();
          }
        }
      }, 5000);
      // Stop polling after 10 minutes
      setTimeout(() => clearInterval(poll), 600_000);
    } catch {
      setError("Failed to start audio generation");
      setBusy("");
    }
  }

  async function handleUnpublish(id: number) {
    if (!confirm("Remove this editorial from the live site? It will return to 'Ready' status so you can re-publish later.")) return;
    setBusy("Unpublishing…");
    try {
      const res = await fetch(`/api/editorials/${id}/unpublish`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Unpublish failed");
        return;
      }
      setSuccess("Editorial unpublished");
      await fetchDetail(id);
      await fetchList();
    } finally {
      setBusy("");
    }
  }

  function renderBadge(status: string) {
    const s = STATUS_BADGE[status] ?? STATUS_BADGE.draft;
    return <span className={`${s.bg} ${s.text} text-xs font-semibold px-2 py-0.5 `}>{s.label}</span>;
  }

  // ─── List view ─────────────────────────────────────────────────────
  if (view === "list") {
    return (
      <div>
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-3xl font-semibold text-ink">Editorials</h1>
          <button onClick={() => { setView("create"); setError(""); setSuccess(""); }}
            className="bg-ink hover:bg-ink-soft text-white font-medium px-4 py-2 text-sm transition-colors">
            + New Editorial
          </button>
        </div>

        {loading ? (
          <p className="text-muted text-sm">Loading...</p>
        ) : editorials.length === 0 ? (
          <div className="bg-white border border-rule p-8 text-center text-muted">
            No editorials yet. Click &ldquo;New Editorial&rdquo; to write one.
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {editorials.map(ed => (
              <button key={ed.id} onClick={() => openDetail(ed.id)}
                className="bg-white border border-rule px-5 py-4 text-left hover:border-ink transition-colors">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-ink text-sm truncate">
                      {ed.article_emoji ?? "✍️"} {ed.title_en ?? ed.slug}
                    </p>
                    <p className="text-xs text-muted mt-0.5">
                      {new Date(ed.created_at).toLocaleDateString()} · {ed.source_language.toUpperCase()}
                      {ed.publish_date && !ed.published_at && ` · Scheduled ${new Date(ed.publish_date).toLocaleString()}`}
                      {ed.published_at && ` · Published ${new Date(ed.published_at).toLocaleDateString()}`}
                    </p>
                  </div>
                  {renderBadge(ed.status)}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ─── Create view ───────────────────────────────────────────────────
  if (view === "create") {
    return (
      <div>
        <button onClick={() => setView("list")} className="text-sm text-muted hover:text-ink mb-4">
          ← Back to list
        </button>
        <h1 className="text-3xl font-semibold text-ink mb-6">New Editorial</h1>

        {error && <div className="bg-red-100 border border-red-300 text-red-700 text-sm px-4 py-2 mb-4">{error}</div>}
        {success && <div className="bg-green-100 border border-green-300 text-green-700 text-sm px-4 py-2 mb-4">{success}</div>}

        <div className="bg-white border border-rule p-5 space-y-4">
          <div>
            <label className="block text-sm font-medium text-ink mb-1">Source language</label>
            <select value={createLang} onChange={e => setCreateLang(e.target.value)}
              className="border border-rule-strong px-3 py-2 text-sm focus:outline-none focus:border-ink">
              {LANG_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">Title (optional — auto-extracted from # heading)</label>
            <input value={createTitle} onChange={e => setCreateTitle(e.target.value)}
              className="w-full border border-rule-strong px-3 py-2 text-sm focus:outline-none focus:border-ink"
              placeholder="Editorial title" />
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">Upload markdown file</label>
            <input ref={fileInputRef} type="file" accept=".md,.txt,text/*" onChange={handleFileUpload}
              className="text-sm text-soft" />
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">
              Content {createContent ? `(${createContent.length.toLocaleString()} chars)` : ""}
            </label>
            <textarea value={createContent} onChange={e => setCreateContent(e.target.value)}
              rows={12}
              className="w-full border border-rule-strong px-3 py-2 text-sm font-mono focus:outline-none focus:border-ink"
              placeholder="Paste or upload your editorial markdown here..." />
          </div>

          <div>
            <label className="block text-sm font-medium text-ink mb-1">
              Illustrations (optional) — referenced in the markdown as <code className="text-xs bg-tint px-1">![alt](filename.jpg)</code>
            </label>
            <input ref={imageInputRef} type="file" accept="image/*" multiple
              onChange={e => setCreateImageFiles(Array.from(e.target.files ?? []))}
              className="text-sm text-soft" />
            {createImageFiles.length > 0 && (
              <p className="text-xs text-muted mt-1">{createImageFiles.length} file{createImageFiles.length !== 1 ? "s" : ""}: {createImageFiles.map(f => f.name).join(", ")}</p>
            )}
          </div>

          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={createSubstack} onChange={e => setCreateSubstack(e.target.checked)}
              />
            Post to Substack on publish
          </label>

          <div className="flex gap-3 pt-2">
            <button onClick={handleCreate} disabled={!!busy}
              className="bg-ink hover:bg-ink-soft text-white font-medium px-5 py-2 text-sm transition-colors disabled:opacity-50">
              {busy || "Create Editorial"}
            </button>
            <button onClick={() => setView("list")} className="text-sm text-muted hover:text-ink">
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ─── Detail view ───────────────────────────────────────────────────
  if (view === "detail" && selected) {
    const isDraft = selected.status === "draft";
    const isReady = selected.status === "ready";
    const isScheduled = selected.status === "scheduled";
    const isPublished = selected.status === "published";

    return (
      <div>
        <button onClick={() => { setView("list"); setSelected(null); }} className="text-sm text-muted hover:text-ink mb-4">
          ← Back to list
        </button>

        <div className="flex items-center gap-3 mb-6">
          <h1 className="text-3xl font-semibold text-ink">
            {selected.article_emoji ?? "✍️"} {selected.title_en ?? selected.slug}
          </h1>
          {renderBadge(selected.status)}
        </div>

        {error && <div className="bg-red-100 border border-red-300 text-red-700 text-sm px-4 py-2 mb-4">{error}</div>}
        {success && <div className="bg-green-100 border border-green-300 text-green-700 text-sm px-4 py-2 mb-4">{success}</div>}
        {busy && <div className="bg-blue-100 border border-blue-300 text-blue-700 text-sm px-4 py-2 mb-4 animate-pulse">{busy}</div>}

        {/* Action bar */}
        <div className="flex flex-wrap gap-3 mb-6">
          {isDraft && (
            <button onClick={handleTranslate} disabled={!!busy}
              className="bg-ink hover:bg-ink-soft text-white font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
              Translate &amp; Summarise
            </button>
          )}
          {isReady && (
            <>
              <button onClick={handleTranslate} disabled={!!busy}
                className="bg-white hover:bg-panel text-ink border border-ink font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
                Re-translate
              </button>
              <button onClick={handlePreview} disabled={!!busy}
                className="bg-white hover:bg-panel text-ink border border-ink font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
                Preview
              </button>
              <button onClick={handlePublish} disabled={!!busy}
                className="bg-accent hover:bg-accent-strong text-ink font-medium px-5 py-2 text-sm transition-colors disabled:opacity-50">
                Publish
              </button>
            </>
          )}
          {isScheduled && (
            <>
              <span className="text-sm text-blue-700 font-medium self-center">
                Scheduled: {selected.publish_date ? new Date(selected.publish_date).toLocaleString() : "—"}
              </span>
              <button onClick={handleUnschedule} disabled={!!busy}
                className="bg-orange-100 hover:bg-orange-200 text-orange-700 font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
                ✕ Unschedule
              </button>
            </>
          )}
          {audioEnabled && (isReady || isScheduled || isPublished) && selected.content_en && (
            <button onClick={() => handleGenerateAudio(selected.id)} disabled={!!busy}
              className={`${selected.audio_generated_at ? "bg-tint hover:bg-tint-strong text-ink" : "bg-white hover:bg-panel text-ink border border-ink"} font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50`}>
              {selected.audio_generated_at ? "Regenerate Audio" : "Generate Audio"}
            </button>
          )}
          {isPublished && (
            <>
              <button onClick={() => handlePostSubstack(selected.id)} disabled={!!busy}
                className="bg-ink hover:bg-ink-soft text-white font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
                Post to Substack
              </button>
              <button onClick={() => handlePostSocial(selected.id, selected.article_id)} disabled={!!busy}
                className="bg-white hover:bg-panel text-ink border border-ink font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
                Post to Social
              </button>
              <button onClick={() => handleUnpublish(selected.id)} disabled={!!busy}
                className="bg-orange-100 hover:bg-orange-200 text-orange-700 font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
                ↩ Unpublish
              </button>
            </>
          )}
          <button onClick={() => handleDelete(selected.id, isPublished)} disabled={!!busy}
            className="bg-red-100 hover:bg-red-200 text-red-700 font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
            Delete
          </button>
        </div>

        {/* Schedule picker — shown for ready editorials */}
        {isReady && (
          <div className="bg-panel border border-rule p-4 mb-4 flex flex-wrap items-center gap-3">
            <span className="text-sm font-semibold text-ink">Schedule publication:</span>
            <input
              type="datetime-local"
              value={scheduleDate}
              onChange={(e) => setScheduleDate(e.target.value)}
              className="border border-rule-strong px-3 py-1.5 text-sm text-ink bg-white"
            />
            <button onClick={handleSchedule} disabled={!!busy || !scheduleDate}
              className="bg-ink hover:bg-ink-soft text-white font-medium px-4 py-1.5 text-sm transition-colors disabled:opacity-50">
              Schedule
            </button>
          </div>
        )}

        {/* Metadata */}
        <div className="bg-white border border-rule p-5 mb-4">
          <h2 className="text-xl font-semibold text-ink mb-3">Details</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm text-soft">
            <div><span className="text-muted">Slug:</span> {selected.slug}</div>
            <div><span className="text-muted">Language:</span> {selected.source_language.toUpperCase()}</div>
            <div><span className="text-muted">Created:</span> {new Date(selected.created_at).toLocaleString()}</div>
            {selected.publish_date && <div><span className="text-muted">Scheduled:</span> {new Date(selected.publish_date).toLocaleString()}</div>}
            {selected.published_at && <div><span className="text-muted">Published:</span> {new Date(selected.published_at).toLocaleString()}</div>}
            {selected.substack_posted_at && <div><span className="text-muted">Substack:</span> {new Date(selected.substack_posted_at).toLocaleString()}</div>}
            {selected.audio_generated_at && (
              <div className="col-span-2 md:col-span-4 flex flex-wrap items-center gap-3">
                <span className="text-muted">Audio:</span> {new Date(selected.audio_generated_at).toLocaleString()}
                <audio controls preload="none" src={`https://positron.today/assets/editorials/audio/${selected.slug}-en.mp3`} className="h-8" />
                <a href={`https://positron.today/assets/editorials/audio/${selected.slug}-en.mp3`} download
                  className="text-xs text-ink hover:text-muted underline">
                  Download MP3
                </a>
              </div>
            )}
            {selected.audio_error && (
              <div className="col-span-2 md:col-span-4 text-red-700">
                <span className="text-red-500">Audio error:</span> {selected.audio_error}
              </div>
            )}
            {selected.image_filename && (() => {
              let names: string[] = [];
              try { const arr = JSON.parse(selected.image_filename); names = Array.isArray(arr) ? arr : [selected.image_filename]; } catch { names = [selected.image_filename]; }
              return names.length > 0 ? <div className="col-span-2 md:col-span-4"><span className="text-muted">Images:</span> {names.join(", ")}</div> : null;
            })()}
          </div>
        </div>

        {/* Titles & Summaries (editable when not published) */}
        {(isReady || isScheduled || isPublished) && (
          <div className="bg-white border border-rule p-5 mb-4">
            <h2 className="text-xl font-semibold text-ink mb-3">Titles &amp; Summaries</h2>
            <div className="space-y-3">
              {(["en", "nl", "fr"] as const).map(lang => (
                <div key={lang} className="space-y-1">
                  <label className="text-xs font-medium text-muted uppercase">{lang} title</label>
                  <input
                    value={editFields[`title_${lang}`] ?? ""}
                    onChange={e => setEditFields({ ...editFields, [`title_${lang}`]: e.target.value })}
                    disabled={isPublished}
                    className="w-full border border-rule-strong px-3 py-1.5 text-sm focus:outline-none focus:border-ink disabled:bg-panel"
                  />
                  <label className="text-xs font-medium text-muted uppercase">{lang} summary</label>
                  <textarea
                    value={editFields[`summary_${lang}`] ?? ""}
                    onChange={e => setEditFields({ ...editFields, [`summary_${lang}`]: e.target.value })}
                    disabled={isPublished}
                    rows={3}
                    className="w-full border border-rule-strong px-3 py-1.5 text-sm focus:outline-none focus:border-ink disabled:bg-panel"
                  />
                </div>
              ))}
              {(isReady || isScheduled) && (
                <button onClick={handleSaveEdits} disabled={!!busy}
                  className="bg-ink hover:bg-ink-soft text-white font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
                  Save Changes
                </button>
              )}
            </div>
          </div>
        )}

        {/* Substack Note */}
        {(isReady || isScheduled || isPublished) && selected.title_en && selected.summary_en && (
          <SubstackNote editorial={selected} />
        )}

        {/* Content — editable when ready/scheduled, read-only otherwise */}
        {(["en", "nl", "fr"] as const).map(lang => {
          const content = (isReady || isScheduled) ? editFields[`content_${lang}`] : selected[`content_${lang}`];
          if (!content) return null;
          const charCount = content.length.toLocaleString();
          const canEdit = isReady || isScheduled;
          return (
            <details key={lang} className="bg-white border border-rule mb-4">
              <summary className="px-5 py-3 text-sm font-medium text-ink cursor-pointer hover:bg-panel">
                Content — {lang.toUpperCase()} ({charCount} chars)
              </summary>
              <div className="px-5 pb-4">
                {canEdit ? (
                  <textarea
                    value={editFields[`content_${lang}`] ?? ""}
                    onChange={e => setEditFields({ ...editFields, [`content_${lang}`]: e.target.value })}
                    rows={20}
                    className="w-full border border-rule-strong px-3 py-2 text-xs text-soft font-mono focus:outline-none focus:border-ink bg-panel"
                  />
                ) : (
                  <pre className="whitespace-pre-wrap text-xs text-soft font-mono max-h-96 overflow-y-auto bg-panel p-3">
                    {content}
                  </pre>
                )}
              </div>
            </details>
          );
        })}

        {/* Save button after content editors */}
        {(isReady || isScheduled) && (
          <div className="mb-4">
            <button onClick={handleSaveEdits} disabled={!!busy}
              className="bg-ink hover:bg-ink-soft text-white font-medium px-4 py-2 text-sm transition-colors disabled:opacity-50">
              Save Changes
            </button>
          </div>
        )}

        {/* Publish preview */}
        {preview && (
          <div ref={previewRef} className="bg-white border border-ink p-5 mb-4">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-semibold text-ink">Preview</h2>
              <button onClick={() => setPreview(null)} className="text-xs text-muted hover:text-ink">Dismiss</button>
            </div>

            <div className="flex gap-1 mb-4 border-b border-rule">
              <button onClick={() => setPreviewTab("rendered")}
                className={`px-3 py-1.5 text-xs font-medium transition-colors ${previewTab === "rendered" ? "bg-accent-soft text-ink border border-rule border-b-white -mb-px" : "text-muted hover:text-ink"}`}>
                Rendered
              </button>
              <button onClick={() => setPreviewTab("source")}
                className={`px-3 py-1.5 text-xs font-medium transition-colors ${previewTab === "source" ? "bg-accent-soft text-ink border border-rule border-b-white -mb-px" : "text-muted hover:text-ink"}`}>
                Source files
              </button>
            </div>

            {previewTab === "rendered" && selected && (
              <div className="border border-rule overflow-hidden">
                <div style={{
                  background: "#ffffff",
                  padding: "1.5rem",
                  fontFamily: "var(--font-serif)",
                  maxHeight: "70vh",
                  overflowY: "auto",
                }}>
                  <EditorialRenderedPreview editorial={selected} />
                </div>
              </div>
            )}

            {previewTab === "source" && (
              <div>
                <p className="text-xs text-muted mb-4">
                  Files that will be committed to GitHub on publish. Nothing has been sent yet.
                </p>

                {preview.images.length > 0 && (
                  <div className="mb-4">
                    <h3 className="text-xs font-semibold text-ink uppercase mb-1">Images ({preview.images.length})</h3>
                    <ul className="text-xs text-soft list-disc list-inside">
                      {preview.images.map(p => <li key={p}>{p}</li>)}
                    </ul>
                  </div>
                )}

                <details open className="mb-4">
                  <summary className="text-xs font-semibold text-ink uppercase cursor-pointer mb-1">
                    Editorial page — <code className="font-normal">{preview.editorial.path}</code>
                  </summary>
                  <pre className="whitespace-pre-wrap text-xs text-soft font-mono max-h-96 overflow-y-auto bg-panel p-3 mt-1">
                    {preview.editorial.content}
                  </pre>
                </details>

                <details className="mb-2">
                  <summary className="text-xs font-semibold text-ink uppercase cursor-pointer mb-1">
                    Homepage card — <code className="font-normal">{preview.card.path}</code>
                  </summary>
                  <pre className="whitespace-pre-wrap text-xs text-soft font-mono max-h-96 overflow-y-auto bg-panel p-3 mt-1">
                    {preview.card.content}
                  </pre>
                </details>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return <p className="text-muted text-sm">Loading editorial...</p>;
}

function simpleMarkdownToHtml(md: string): string {
  let html = md
    .replace(/^### (.+)$/gm, "<h3>$1</h3>")
    .replace(/^## (.+)$/gm, "<h2>$1</h2>")
    .replace(/^# (.+)$/gm, "<h1>$1</h1>")
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" />')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/^> (.+)$/gm, "<blockquote><p>$1</p></blockquote>")
    .replace(/^---+$/gm, "<hr />");

  const lines = html.split("\n");
  const result: string[] = [];
  let inList = false;
  let listType = "";

  for (const line of lines) {
    const ulMatch = line.match(/^[-*] (.+)/);
    const olMatch = line.match(/^\d+\. (.+)/);

    if (ulMatch) {
      if (!inList || listType !== "ul") { if (inList) result.push(`</${listType}>`); result.push("<ul>"); inList = true; listType = "ul"; }
      result.push(`<li>${ulMatch[1]}</li>`);
    } else if (olMatch) {
      if (!inList || listType !== "ol") { if (inList) result.push(`</${listType}>`); result.push("<ol>"); inList = true; listType = "ol"; }
      result.push(`<li>${olMatch[1]}</li>`);
    } else {
      if (inList) { result.push(`</${listType}>`); inList = false; }
      if (line.trim() === "" || line.startsWith("<h") || line.startsWith("<blockquote") || line.startsWith("<hr")) {
        result.push(line);
      } else if (line.trim()) {
        result.push(`<p>${line}</p>`);
      }
    }
  }
  if (inList) result.push(`</${listType}>`);

  return result.join("\n").replace(/<\/blockquote>\n<blockquote>/g, "\n");
}

function SubstackNote({ editorial }: { editorial: Editorial }) {
  const [copied, setCopied] = useState(false);
  const title = editorial.title_en ?? "Untitled";
  const summary = editorial.summary_en ?? "";
  const slug = editorial.slug;
  const emoji = editorial.article_emoji ?? "✍️";
  const url = `https://positron.today/editorials/${slug}/`;

  const firstSentence = summary.split(/(?<=[.!?])\s+/)[0] ?? summary;

  const noteText = `${emoji} New editorial: "${title}"

${firstSentence}

Read the full editorial on Positron.today:
${url}`;

  const handleCopy = () => {
    navigator.clipboard.writeText(noteText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="bg-white border border-rule p-5 mb-4">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-xl font-semibold text-ink">Substack Note</h2>
        <button onClick={handleCopy}
          className={`text-xs font-medium px-3 py-1.5 transition-colors ${copied ? "bg-green-100 text-green-700" : "bg-tint hover:bg-tint-strong text-soft"}`}>
          {copied ? "✓ Copied!" : "Copy to clipboard"}
        </button>
      </div>
      <pre className="whitespace-pre-wrap text-sm text-ink bg-panel p-4 font-sans leading-relaxed border border-rule">
        {noteText}
      </pre>
    </div>
  );
}

function rewriteImageSrcs(html: string, editorialId: number): string {
  return html.replace(/<img\s+src="([^"]+)"/g, (_match, src) => {
    if (src.startsWith("http") || src.startsWith("/")) return `<img src="${src}"`;
    const filename = src.split("/").pop();
    return `<img src="/api/editorials/${editorialId}/image/${filename}"`;
  });
}

function EditorialRenderedPreview({ editorial }: { editorial: Editorial }) {
  const title = editorial.title_en ?? editorial.slug;
  const titleNl = editorial.title_nl ?? title;
  const titleFr = editorial.title_fr ?? title;
  const contentHtml = rewriteImageSrcs(simpleMarkdownToHtml(editorial.content_en ?? ""), editorial.id);
  const date = new Date(editorial.created_at).toLocaleDateString("en-GB", { year: "numeric", month: "long", day: "numeric" });

  return (
    <>
      <style>{`
        .ep-header { border-top:4px solid #ffcc14; border-bottom:1px solid #121212; padding:1rem 0; margin-bottom:1.25rem; }
        .ep-title { font-size:2rem; font-weight:600; color:#121212; line-height:1.12; margin-bottom:0.6rem; }
        .ep-meta { font-family:var(--font-sans); font-size:0.8rem; color:#666666; }
        .ep-author { font-weight:600; color:#121212; }
        .ep-body { font-size:1.125rem; line-height:1.6; color:#121212; max-width:42rem; }
        .ep-body h1, .ep-body h2 { font-size:1.5rem; font-weight:600; line-height:1.2; margin:1.75rem 0 0.75rem; }
        .ep-body h3 { font-size:1.2rem; font-weight:600; margin:1.25rem 0 0.5rem; }
        .ep-body p { margin-bottom:1rem; }
        .ep-body ul, .ep-body ol { margin-bottom:1rem; padding-left:1.5rem; }
        .ep-body li { margin-bottom:0.35rem; }
        .ep-body a { text-decoration:underline; text-decoration-color:#ffcc14; text-decoration-thickness:2px; text-underline-offset:3px; }
        .ep-body img { max-width:100%; margin:1rem 0; }
        .ep-body blockquote { border-left:4px solid #ffcc14; padding-left:1rem; font-style:italic; margin:1rem 0; }
        .ep-body hr { border:none; border-top:1px solid #d8d8d8; margin:1.5rem 0; }
      `}</style>

      <div className="ep-header">
        <h1 className="ep-title">{title}</h1>
        <p className="ep-meta">
          <span className="ep-author">By Rik Van Bruggen</span> · {date}
        </p>
      </div>

      <div className="ep-body" dangerouslySetInnerHTML={{ __html: contentHtml }} />

      {(editorial.content_nl || editorial.content_fr) && (
        <details className="mt-4">
          <summary className="text-xs text-muted cursor-pointer hover:text-ink">
            View NL/FR translations
          </summary>
          <div className="mt-2 space-y-3">
            {editorial.content_nl && (
              <div>
                <p className="text-xs font-semibold text-ink mb-1">🇳🇱 {titleNl}</p>
                <div className="ep-body text-sm" dangerouslySetInnerHTML={{ __html: rewriteImageSrcs(simpleMarkdownToHtml(editorial.content_nl), editorial.id) }} />
              </div>
            )}
            {editorial.content_fr && (
              <div>
                <p className="text-xs font-semibold text-ink mb-1">🇫🇷 {titleFr}</p>
                <div className="ep-body text-sm" dangerouslySetInnerHTML={{ __html: rewriteImageSrcs(simpleMarkdownToHtml(editorial.content_fr), editorial.id) }} />
              </div>
            )}
          </div>
        </details>
      )}
    </>
  );
}
