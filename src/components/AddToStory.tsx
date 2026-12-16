"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

export type StoryChoice = { id: string; title: string; hasChapters: boolean };

type Result =
  | { added: true; entry_ids: string[]; chapter_id: string }
  | { added: false; same_name: { entry_id: string; first_chapter_title: string }[] };

/**
 * "Add to a story…" for a character library entry: pick a story, Link (follows the library) or Copy (the story's own),
 * and Add. It joins the story at its first chapter. When the story has its own entry with the same name, it offers to
 * use the library one in its place (link only).
 */
export default function AddToStory({ sharedId, name, stories, onClose }: { sharedId: string; name: string; stories: StoryChoice[]; onClose?: () => void }) {
  const router = useRouter();
  const usable = stories.filter((s) => s.hasChapters);
  const [storyId, setStoryId] = useState(usable[0]?.id ?? "");
  const [mode, setMode] = useState<"link" | "copy">("link");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clash, setClash] = useState<{ entry_id: string; first_chapter_title: string }[] | null>(null);
  const [done, setDone] = useState<{ storyId: string; entryId: string; chapterId: string; replaced: boolean } | null>(null);
  const title = stories.find((s) => s.id === storyId)?.title ?? "";

  function pick(next: "link" | "copy") {
    setMode(next);
    setClash(null);
  }

  async function add(replace = false) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/shared/${sharedId}/add-to-story`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ story_id: storyId, mode, replace }),
      });
      const data = (await res.json().catch(() => ({}))) as Result & { error?: string };
      if (!res.ok) return setError(data.error ?? `Request failed (${res.status})`);
      if (!data.added) return setClash(data.same_name);
      setClash(null);
      setDone({ storyId, entryId: data.entry_ids[0], chapterId: data.chapter_id, replaced: replace });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="add-to-story" role="status">
        <p className="ok">
          {done.replaced ? `“${title}” now uses the library's ${name}.` : `${name} is in “${title}” from its first chapter.`}{" "}
          <Link href={`/s/${done.storyId}/codex/${encodeURIComponent(done.entryId)}?at=${done.chapterId}`}>Open it there</Link>
        </p>
        <div className="row">
          <button type="button" className="secondary" onClick={() => setDone(null)}>
            Add to another story
          </button>
          {onClose && (
            <button type="button" className="secondary" onClick={onClose}>
              Done
            </button>
          )}
        </div>
      </div>
    );
  }

  if (usable.length === 0) {
    return (
      <div className="add-to-story">
        <p className="meta">No story has a chapter yet. Write a story&apos;s first chapter, then add {name} to it.</p>
        {onClose && (
          <button type="button" className="secondary" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    );
  }

  return (
    <form
      className="fact-form add-to-story"
      aria-label={`Add ${name} to a story`}
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      {error && <p className="error">{error}</p>}
      <label>
        Story
        <select
          aria-label="Story"
          value={storyId}
          onChange={(e) => {
            setStoryId(e.target.value);
            setClash(null);
          }}
        >
          {stories.map((s) => (
            <option key={s.id} value={s.id} disabled={!s.hasChapters}>
              {s.title}
              {s.hasChapters ? "" : " (no chapters yet)"}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="add-to-story-mode">
        <legend>How</legend>
        <label>
          <input type="radio" name={`mode-${sharedId}`} checked={mode === "link"} onChange={() => pick("link")} />
          <span>
            <strong>Link</strong> <small>changes you make here in the library reach the story; the story can still change a fact for itself</small>
          </span>
        </label>
        <label>
          <input type="radio" name={`mode-${sharedId}`} checked={mode === "copy"} onChange={() => pick("copy")} />
          <span>
            <strong>Copy</strong> <small>the story gets its own version, as it is now, and doesn&apos;t follow the library</small>
          </span>
        </label>
      </fieldset>
      {clash ? (
        <div className="notice">
          <p>
            “{title}” already has its own {name}
            {clash.length === 1 ? ` (from “${clash[0].first_chapter_title}”)` : ` on ${clash.length} branches`}.
          </p>
          {mode === "link" ? (
            <>
              <p className="meta">
                Using the library one links it in place: the story keeps its own facts where they differ (Reset on a fact takes the library&apos;s), and
                gains the library facts it doesn&apos;t have.
              </p>
              <div className="row">
                <button type="button" disabled={busy} onClick={() => void add(true)}>
                  {busy ? "Linking…" : "Use the library one instead"}
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => setClash(null)}>
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <p className="meta">Rename the story&apos;s own entry first, or pick Link to use the library one in its place.</p>
          )}
        </div>
      ) : (
        <div className="row">
          <button type="submit" disabled={busy || !storyId}>
            {busy ? "Adding…" : "Add"}
          </button>
          {onClose && (
            <button type="button" className="secondary" disabled={busy} onClick={onClose}>
              Cancel
            </button>
          )}
        </div>
      )}
    </form>
  );
}
