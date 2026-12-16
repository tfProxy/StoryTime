import { db } from "./db";
import { checkImage, PostError } from "./stories";

// A character library entry's portrait (migration 56): one picture per shared entry, shown on the library's cards and
// its page. A story keeps its own icon for the entry (./codexIcons); when it adds the entry and has none, it gets a
// copy of this one (`copySharedIconToStory`), and when a story's entry is shared, its icon becomes this one.

/** Every shared entry's portrait version (when it was last set), by shared entry id; entries without one are left out. */
export function sharedIconVersions(): Record<string, number> {
  const rows = db().prepare(`SELECT shared_entry_id, updated_at FROM shared_icons`).all() as { shared_entry_id: string; updated_at: number }[];
  return Object.fromEntries(rows.map((r) => [r.shared_entry_id, r.updated_at]));
}

export function sharedIconVersion(sharedId: string): number | null {
  const row = db().prepare(`SELECT updated_at FROM shared_icons WHERE shared_entry_id = ?`).get(sharedId) as { updated_at: number } | undefined;
  return row?.updated_at ?? null;
}

export function getSharedIcon(sharedId: string): { type: string; bytes: Buffer; version: number } | undefined {
  const row = db().prepare(`SELECT image, type, updated_at FROM shared_icons WHERE shared_entry_id = ?`).get(sharedId) as
    | { image: Buffer; type: string; updated_at: number }
    | undefined;
  return row && { type: row.type, bytes: row.image, version: row.updated_at };
}

export function setSharedIcon(sharedId: string, bytes: Buffer): { version: number } {
  const type = checkImage(bytes, "portrait");
  if (!db().prepare(`SELECT 1 FROM shared_entries WHERE id = ?`).get(sharedId)) throw new PostError("That library entry doesn't exist", 404);
  const version = Math.max(Date.now(), (sharedIconVersion(sharedId) ?? 0) + 1);
  db()
    .prepare(
      `INSERT INTO shared_icons (shared_entry_id, image, type, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (shared_entry_id) DO UPDATE SET image = excluded.image, type = excluded.type, updated_at = excluded.updated_at`,
    )
    .run(sharedId, bytes, type, version);
  return { version };
}

export function removeSharedIcon(sharedId: string): { ok: true } {
  const done = db().prepare(`DELETE FROM shared_icons WHERE shared_entry_id = ?`).run(sharedId);
  if (done.changes === 0) throw new PostError("That entry has no portrait", 404);
  return { ok: true };
}

/** Gives a story's entry the library portrait as its icon, unless the entry has an icon already. */
export function copySharedIconToStory(sharedId: string, storyId: string, entryId: string) {
  db()
    .prepare(
      `INSERT OR IGNORE INTO codex_icons (story_id, entry_id, image, type, updated_at)
       SELECT ?, ?, image, type, ? FROM shared_icons WHERE shared_entry_id = ?`,
    )
    .run(storyId, entryId, Date.now(), sharedId);
}

/** Gives a shared entry the story entry's icon as its portrait, unless it has one already. */
export function copyStoryIconToShared(storyId: string, entryId: string, sharedId: string) {
  db()
    .prepare(
      `INSERT OR IGNORE INTO shared_icons (shared_entry_id, image, type, updated_at)
       SELECT ?, image, type, ? FROM codex_icons WHERE story_id = ? AND entry_id = ?`,
    )
    .run(sharedId, Date.now(), storyId, entryId);
}
