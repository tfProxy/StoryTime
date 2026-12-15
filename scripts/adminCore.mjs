// Moderation operations on the StoryTime database. Plain JavaScript that takes the database
// handle as an argument, so the web admin page and the command-line tool share one
// implementation (the CLI runs on the server without the app's build tooling).
import crypto from "node:crypto";

/** @typedef {import("better-sqlite3").Database} Db */
/** @typedef {"chapter" | "story" | "codex_op" | "choice"} Kind */
/**
 * @typedef {object} ActivityRow
 * @property {Kind} kind
 * @property {string} id
 * @property {string} story_id
 * @property {string} story_title
 * @property {string} label
 * @property {string | null} preview
 * @property {number} at
 */

export const KINDS = /** @type {const} */ (["chapter", "story", "codex_op", "choice"]);

export class AdminError extends Error {}

const TABLE = { chapter: "chapters", story: "stories", codex_op: "codex_ops", choice: "choices" };

/** @param {Kind} kind */
function table(kind) {
  const t = TABLE[kind];
  if (!t) throw new AdminError(`Unknown kind "${kind}". Use one of: ${KINDS.join(", ")}`);
  return t;
}

/** @param {Db} db @param {Kind} kind @param {string} id */
function getRow(db, kind, id) {
  const row = db.prepare(`SELECT * FROM ${table(kind)} WHERE id = ?`).get(id);
  if (!row) throw new AdminError(`No ${kind.replace("_", " ")} with id ${id}`);
  return row;
}

/** Ids of every chapter below (and not including) the given one. */
function descendantIds(db, chapterId) {
  return db
    .prepare(
      `WITH RECURSIVE d(id) AS (
         SELECT c.id FROM choices ch JOIN chapters c ON c.parent_choice_id = ch.id WHERE ch.parent_chapter_id = ?
         UNION ALL
         SELECT c.id FROM d JOIN choices ch ON ch.parent_chapter_id = d.id JOIN chapters c ON c.parent_choice_id = ch.id
       )
       SELECT id FROM d`,
    )
    .all(chapterId)
    .map((r) => r.id);
}

/** @param {Db} db */
export function stats(db) {
  const n = (sql) => db.prepare(sql).get().n;
  return {
    stories: n(`SELECT COUNT(*) AS n FROM stories`),
    chapters: n(`SELECT COUNT(*) AS n FROM chapters`),
    codexOps: n(`SELECT COUNT(*) AS n FROM codex_ops`),
  };
}

/**
 * Newest items across stories, chapters, choices and codex changes, so you can scan what was
 * just posted.
 * @param {Db} db @param {{limit?: number, kind?: Kind, storyId?: string}} [opts]
 * @returns {ActivityRow[]}
 */
export function recentActivity(db, opts = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const parts = [
    {
      kind: "story",
      sql: `SELECT 'story' AS kind, s.id, s.id AS story_id, s.title AS story_title, s.title AS label,
                   substr(s.premise, 1, 240) AS preview, s.created_at AS at
              FROM stories s`,
    },
    {
      kind: "chapter",
      sql: `SELECT 'chapter' AS kind, c.id, c.story_id, s.title AS story_title, c.title AS label,
                   substr(c.body, 1, 240) AS preview, COALESCE(c.edited_at, c.posted_at) AS at
              FROM chapters c JOIN stories s ON s.id = c.story_id`,
    },
    {
      kind: "choice",
      sql: `SELECT 'choice' AS kind, ch.id, c.story_id, s.title AS story_title, ch.label AS label,
                   'on chapter: ' || c.title AS preview, ch.posted_at AS at
              FROM choices ch JOIN chapters c ON c.id = ch.parent_chapter_id JOIN stories s ON s.id = c.story_id`,
    },
    {
      kind: "codex_op",
      sql: `SELECT 'codex_op' AS kind, o.id, o.story_id, s.title AS story_title,
                   o.op || ': ' || CASE WHEN o.name = '' THEN '(entry)' ELSE o.name END AS label,
                   substr(o.content, 1, 240) AS preview, o.posted_at AS at
              FROM codex_ops o JOIN stories s ON s.id = o.story_id`,
    },
  ].filter((p) => !opts.kind || p.kind === opts.kind);

  const where = [];
  const params = [];
  if (opts.storyId) {
    where.push("story_id = ?");
    params.push(opts.storyId);
  }
  const sql = `SELECT * FROM (${parts.map((p) => p.sql).join(" UNION ALL ")})
               ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
               ORDER BY at DESC LIMIT ?`;
  // One parameter set per UNION part is not needed: filters apply to the wrapped result.
  return /** @type {ActivityRow[]} */ (db.prepare(sql).all(...params, limit));
}

/**
 * Permanently deletes an item. A chapter takes everything below it with it (choices, revisions,
 * codex changes anchored there, pictures, checks, retcons: every row that points at a deleted
 * chapter) and its incoming choice becomes an unwritten slot again. A choice takes the chapter
 * written for it (and everything below). A story takes all of its contents. Shared codex entries
 * stay, since other stories may use them.
 * @param {Db} db @param {Kind} kind @param {string} id
 */
export function deleteItem(db, kind, id) {
  getRow(db, kind, id);
  if (kind === "chapter" && db.prepare(`SELECT 1 FROM stories WHERE root_chapter_id = ?`).get(id)) {
    throw new AdminError("That is a story's first chapter; delete the story instead.");
  }

  return db.transaction(() => {
    // chapters <-> choices reference each other, so check the constraints only at commit.
    db.pragma("defer_foreign_keys = ON");
    /** @type {Purge} */
    const p = { refs: references(db), removed: new Map(), chapterIds: [] };
    purge(db, p, table(kind), "id", [id]);
    // Rows that name a deleted chapter without a foreign key: AI runs that started there (or
    // below), and continuity verdicts that compare it with another chapter.
    if (p.chapterIds.length) {
      const list = JSON.stringify(p.chapterIds);
      const inList = (col) => `${col} IN (SELECT value FROM json_each(?))`;
      db.prepare(`DELETE FROM ai_runs WHERE ${inList("start_chapter_id")}`).run(list);
      db.prepare(`DELETE FROM continuity_verdicts WHERE ${inList("before_chapter_id")} OR ${inList("after_chapter_id")}`).run(list, list);
    }
    return { chapters: p.chapterIds.length, codexOps: p.removed.get("codex_ops") ?? 0 };
    // Immediate: take the write lock first, so the busy timeout waits for the running app instead of failing halfway ("database is locked").
  }).immediate();
}

/**
 * @typedef {{ table: string, from: string, to: string }} Ref
 * @typedef {{ refs: Map<string, Ref[]>, removed: Map<string, number>, chapterIds: string[] }} Purge
 */

/**
 * Every foreign key in the database, by the table it points at. Read from the schema rather than
 * listed by hand, so a table added by a later migration is cleaned up too.
 * @param {Db} db @returns {Map<string, Ref[]>}
 */
function references(db) {
  /** @type {Map<string, Ref[]>} */
  const refs = new Map();
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all();
  for (const { name } of tables) {
    for (const fk of db.prepare(`SELECT "table" AS parent, "from", "to" FROM pragma_foreign_key_list(?)`).all(name)) {
      // A key written as REFERENCES t (no column) points at t's primary key.
      const to = fk.to ?? db.prepare(`SELECT name FROM pragma_table_info(?) WHERE pk = 1`).get(fk.parent)?.name ?? "rowid";
      refs.set(fk.parent, [...(refs.get(fk.parent) ?? []), { table: name, from: fk.from, to }]);
    }
  }
  return refs;
}

/**
 * Deletes the rows of `tbl` whose `column` is one of `values`, after first deleting (the same
 * way) every row anywhere that points at them. A chapter's choices lead to the chapters written
 * for them, so this walks a whole branch, trashed chapters included.
 * @param {Db} db @param {Purge} p @param {string} tbl @param {string} column @param {unknown[]} values
 */
function purge(db, p, tbl, column, values) {
  if (!values.length) return;
  // One JSON parameter instead of a "?" per value, so a whole story stays under SQLite's limit.
  const list = JSON.stringify(values);
  const where = `"${column}" IN (SELECT value FROM json_each(?))`;
  for (const ref of p.refs.get(tbl) ?? []) {
    const keys = db.prepare(`SELECT DISTINCT "${ref.to}" AS k FROM "${tbl}" WHERE ${where}`).all(list).map((r) => r.k);
    purge(db, p, ref.table, ref.from, keys.filter((k) => k != null));
  }
  if (tbl === "chapters") p.chapterIds.push(...db.prepare(`SELECT id FROM chapters WHERE ${where}`).all(list).map((r) => r.id));
  const n = db.prepare(`DELETE FROM "${tbl}" WHERE ${where}`).run(list).changes;
  p.removed.set(tbl, (p.removed.get(tbl) ?? 0) + n);
}

/**
 * Puts an earlier revision's text back as the chapter's current version. The version being
 * replaced is kept in the history, so this can itself be undone. Rolling summaries below the
 * chapter are cleared because they were built from the old text.
 * @param {Db} db @param {string} chapterId @param {number} revision
 */
export function revertChapter(db, chapterId, revision) {
  return db.transaction(() => {
    const cur = getRow(db, "chapter", chapterId);
    const old = db.prepare(`SELECT * FROM chapter_revisions WHERE chapter_id = ? AND revision = ?`).get(chapterId, revision);
    if (!old) throw new AdminError(`Chapter has no revision ${revision}`);
    const now = Date.now();
    db.prepare(
      `INSERT INTO chapter_revisions (id, chapter_id, revision, title, body, summary, path_summary, edit_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomBytes(8).toString("base64url"), chapterId, cur.revision, cur.title, cur.body, cur.summary,
      cur.path_summary, cur.edit_note, cur.edited_at ?? cur.posted_at,
    );
    const next = cur.revision + 1;
    db.prepare(
      `UPDATE chapters SET title = ?, body = ?, summary = NULL, path_summary = NULL, revision = ?,
              edited_at = ?, edit_note = ? WHERE id = ?`,
    ).run(old.title, old.body, next, now, `Reverted to revision ${revision}`, chapterId);
    const below = descendantIds(db, chapterId);
    if (below.length) {
      db.prepare(`UPDATE chapters SET path_summary = NULL WHERE id IN (${below.map(() => "?").join(",")})`).run(...below);
    }
    return { revision: next };
  }).immediate();
}
