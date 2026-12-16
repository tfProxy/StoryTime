"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import AddToStory, { type StoryChoice } from "@/components/AddToStory";
import CardImport from "@/components/CardImport";
import { ENTRY_TYPES, TYPE_HEADINGS, type EntryType } from "@/lib/codex";
import { sharedIconUrl } from "@/lib/codexIconUrl";
import type { SharedEntry } from "@/lib/sharedCodex";

export type LibraryEntry = SharedEntry & {
  /** The portrait's version, or null when it has none. */
  icon: number | null;
  /** How many stories link to it. */
  stories: number;
  /** One line made from its facts. */
  blurb: string;
};

/** A library entry's round portrait, or its first letter when it has none. */
export function LibraryPortrait({ entry, size = "" }: { entry: Pick<LibraryEntry, "id" | "name" | "icon">; size?: "" | "large" | "small" }) {
  const cls = `codex-icon${size ? ` ${size}` : ""}`;
  if (entry.icon === null) {
    return (
      <span className={`${cls} codex-icon-empty`} aria-hidden="true">
        {entry.name.trim().charAt(0).toUpperCase()}
      </span>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={cls} src={sharedIconUrl(entry.id, entry.icon)} alt="" />;
}

function LibraryCard({ entry, stories }: { entry: LibraryEntry; stories: StoryChoice[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <li className="library-card">
      <Link href={`/shared/${entry.id}`} className="library-card-link">
        <LibraryPortrait entry={entry} size="large" />
        <span className="library-card-text">
          <strong className="library-card-name">{entry.name}</strong>
          {entry.blurb ? <span className="library-card-blurb">{entry.blurb}</span> : <span className="meta">No facts yet</span>}
          <span className="meta library-card-used">{entry.stories === 0 ? "Not in a story yet" : `In ${entry.stories} stor${entry.stories === 1 ? "y" : "ies"}`}</span>
        </span>
      </Link>
      {adding ? (
        <AddToStory sharedId={entry.id} name={entry.name} stories={stories} onClose={() => setAdding(false)} />
      ) : (
        <button type="button" className="secondary library-card-add" onClick={() => setAdding(true)}>
          Add to a story…
        </button>
      )}
    </li>
  );
}

/** The character library: character cards, then the other entries in a fold, with "+ New entry" and Import. */
export default function SharedCodexList({ entries, stories }: { entries: LibraryEntry[]; stories: StoryChoice[] }) {
  const router = useRouter();
  const [panel, setPanel] = useState<"new" | "import" | null>(null);
  const [name, setName] = useState("");
  const [type, setType] = useState<EntryType>("character");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/shared", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), type }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setError(data.error ?? `Request failed (${res.status})`);
      router.push(`/shared/${data.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const characters = entries.filter((e) => e.type === "character");
  const others = entries.filter((e) => e.type !== "character");

  return (
    <div style={{ display: "grid", gap: "1.25rem" }}>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button type="button" onClick={() => setPanel(panel === "new" ? null : "new")} aria-expanded={panel === "new"}>
          + New entry
        </button>
        <button type="button" className="secondary" onClick={() => setPanel(panel === "import" ? null : "import")} aria-expanded={panel === "import"}>
          Import a SillyTavern card…
        </button>
      </div>
      {panel === "new" && (
        <form
          className="fact-form"
          aria-label="New library entry"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <label>
            Name
            <input required autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Type
            <select value={type} onChange={(e) => setType(e.target.value as EntryType)}>
              {ENTRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <button type="submit" disabled={busy || !name.trim()}>
              {busy ? "Adding…" : "Add entry"}
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setPanel(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {panel === "import" && <CardImport onClose={() => setPanel(null)} />}

      <section>
        <h2>Characters</h2>
        {characters.length === 0 ? (
          <p className="meta">
            No characters yet. Add one with + New entry, import a SillyTavern card, or use Share on a character in one of your stories.
          </p>
        ) : (
          <ul className="library-grid">
            {characters.map((e) => (
              <LibraryCard key={e.id} entry={e} stories={stories} />
            ))}
          </ul>
        )}
      </section>

      {others.length > 0 && (
        <details className="library-others">
          <summary>
            Places, things and other entries <span className="meta">({others.length})</span>
          </summary>
          {ENTRY_TYPES.filter((t) => t !== "character").map((t) => {
            const group = others.filter((e) => e.type === t);
            if (group.length === 0) return null;
            return (
              <section key={t}>
                <h3>{TYPE_HEADINGS[t]}</h3>
                <ul className="library-grid">
                  {group.map((e) => (
                    <LibraryCard key={e.id} entry={e} stories={stories} />
                  ))}
                </ul>
              </section>
            );
          })}
        </details>
      )}
    </div>
  );
}
