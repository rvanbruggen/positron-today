"use client";

import { useState } from "react";

export type EditableFields = {
  title_en: string;
  title_nl: string;
  title_fr: string;
  summary_en: string;
  summary_nl: string;
  summary_fr: string;
  article_emoji: string;
  featured: boolean;
  digest_pick: boolean;
  /** Pre-publish only — announce on social when the article publishes.
   *  Omitted for already-published articles (History), where it's moot. */
  post_to_social_on_publish?: boolean;
  post_to_substack?: boolean;
};

type Props = {
  articleId: number;
  initial: EditableFields;
  isPublished: boolean;
  onClose: () => void;
  onSaved: (fields: EditableFields) => void;
};

export default function EditArticleModal({ articleId, initial, isPublished, onClose, onSaved }: Props) {
  const [fields, setFields] = useState<EditableFields>({ ...initial });
  const [lang, setLang] = useState<"en" | "nl" | "fr">("en");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function update(key: keyof EditableFields, value: string) {
    setFields((f) => ({ ...f, [key]: value }));
  }

  async function save(andRepublish: boolean) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/articles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: articleId, content: fields }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? "Save failed"); setSaving(false); return; }

      if (andRepublish) {
        const pubRes = await fetch("/api/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: articleId }),
        });
        const pubData = await pubRes.json();
        if (!pubRes.ok) { setError(pubData.error ?? "Republish failed"); setSaving(false); return; }
      }

      onSaved(fields);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unexpected error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-white border border-ink w-full max-w-2xl max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-rule">
          <h2 className="text-lg font-bold text-ink">Edit Article</h2>
          <button
            onClick={onClose}
            className="text-muted hover:text-soft text-xl leading-none transition-colors"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 flex flex-col gap-4">
          {error && (
            <div className="bg-red-50 border border-red-200 px-4 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          {/* Emoji */}
          <div className="flex items-center gap-3">
            <label className="text-xs font-semibold text-soft w-16 shrink-0">
              Emoji
            </label>
            <input
              type="text"
              value={fields.article_emoji}
              onChange={(e) => update("article_emoji", e.target.value)}
              className="border border-rule-strong px-3 py-1.5 text-lg w-20 text-center focus:outline-none focus:border-ink"
              maxLength={4}
            />
          </div>

          {/* Featured toggle */}
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={!!fields.featured}
              onChange={(e) => setFields((f) => ({ ...f, featured: e.target.checked }))}
              className="accent-ink"
            />
            <span className="text-xs font-semibold text-soft">
              ⭐ Featured (wide card on public site)
            </span>
          </label>

          {/* Digest pick toggle */}
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={!!fields.digest_pick}
              onChange={(e) => setFields((f) => ({ ...f, digest_pick: e.target.checked }))}
              className="accent-ink"
            />
            <span className="text-xs font-semibold text-ink">
              Include in next social digest
            </span>
          </label>

          {/* Announce-on-social toggle — only meaningful before publishing */}
          {!isPublished && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={!!fields.post_to_social_on_publish}
                onChange={(e) => setFields((f) => ({ ...f, post_to_social_on_publish: e.target.checked }))}
                className="accent-ink"
              />
              <span className="text-xs font-semibold text-soft">
                Announce on social when published
              </span>
            </label>
          )}

          {/* Substack toggle — always visible */}
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={!!fields.post_to_substack}
              onChange={(e) => setFields((f) => ({ ...f, post_to_substack: e.target.checked }))}
              className="accent-ink"
            />
            <span className="text-xs font-semibold text-orange-700">
              Cross-post to Substack
            </span>
          </label>

          {/* Language tabs */}
          <div className="flex gap-1 border-b border-rule">
            {(["en", "nl", "fr"] as const).map((l) => (
              <button
                key={l}
                onClick={() => setLang(l)}
                className={`px-4 py-1.5 text-sm font-semibold uppercase transition-colors ${
                  lang === l
                    ? "bg-accent-soft text-ink border border-b-white border-rule -mb-px"
                    : "text-muted hover:text-ink"
                }`}
              >
                {l}
              </button>
            ))}
          </div>

          {/* Title */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-soft">
              Title ({lang.toUpperCase()})
            </label>
            <input
              type="text"
              value={fields[`title_${lang}`]}
              onChange={(e) => update(`title_${lang}`, e.target.value)}
              className="border border-rule-strong px-3 py-2 text-sm text-ink focus:outline-none focus:border-ink w-full"
            />
          </div>

          {/* Summary */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-soft">
              Summary ({lang.toUpperCase()})
            </label>
            <textarea
              value={fields[`summary_${lang}`]}
              onChange={(e) => update(`summary_${lang}`, e.target.value)}
              rows={6}
              className="border border-rule-strong px-3 py-2 text-sm text-ink focus:outline-none focus:border-ink w-full resize-y leading-relaxed"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-rule gap-3">
          <button
            onClick={onClose}
            disabled={saving}
            className="text-sm text-muted hover:text-soft transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <div className="flex gap-2">
            <button
              onClick={() => save(false)}
              disabled={saving}
              className="bg-accent-soft hover:bg-accent text-ink font-medium px-4 py-1.5 text-sm transition-colors disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            {isPublished && (
              <button
                onClick={() => save(true)}
                disabled={saving}
                className="bg-green-400 hover:bg-green-500 text-green-900 font-medium px-4 py-1.5 text-sm transition-colors disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save & Republish →"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
