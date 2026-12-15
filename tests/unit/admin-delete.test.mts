import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ok = (c: boolean, m: string) => { console.log(c ? "ok  " : "FAIL", m); if (!c) process.exitCode = 1; };

// The admin tool's delete on a fully migrated database, with a row in every table that points at
// a chapter or story. The rows are made from the schema, so a table added later is covered too.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "storytime-admin-"));
const file = path.join(dir, "admin.db");
process.env.STORYTIME_DB = file;
const { db: appDb } = await import("../../src/lib/db.ts");
appDb().close();
// @ts-expect-error plain JavaScript module without types
const { AdminError, deleteItem } = await import("../../scripts/adminCore.mjs");

const db = new Database(file);
db.pragma("foreign_keys = ON");
type Col = { name: string; type: string; notnull: number; dflt_value: unknown; pk: number };
type Fk = { table: string; from: string };
const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]).map((t) => t.name);
const fks = (t: string) => db.prepare(`SELECT "table", "from" FROM pragma_foreign_key_list(?)`).all(t) as Fk[];
const count = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { n: number }).n;

let seq = 0;
/** Inserts a row with every required column filled; foreign keys to a story or chapter use `story` and `chapter`. */
function row(table: string, story: string, chapter: string, set: Record<string, unknown> = {}) {
  const cols = db.prepare(`SELECT * FROM pragma_table_info(?)`).all(table) as Col[];
  // CHECK (col IN ('a', 'b')): use the first value allowed.
  const sql = (db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(table) as { sql: string }).sql;
  const allowed = new Map([...sql.matchAll(/(\w+) IN \('([^']*)'/g)].map((m) => [m[1], m[2]]));
  const values: Record<string, unknown> = {};
  for (const c of cols) {
    const fk = fks(table).find((f) => f.from === c.name);
    if (c.name in set) values[c.name] = set[c.name];
    else if (allowed.has(c.name)) values[c.name] = allowed.get(c.name);
    else if (fk?.table === "stories") values[c.name] = story;
    else if (fk?.table === "chapters") values[c.name] = chapter;
    else if (fk && c.notnull) {
      // Another table's row: the one for the same chapter (made first, see the sort below).
      const parent = db.prepare(`SELECT id FROM "${fk.table}" WHERE chapter_id = ?`).get(chapter) as { id: string } | undefined;
      values[c.name] = parent?.id;
    } else if (fk) continue;
    else if (c.pk || (c.notnull && c.dflt_value == null)) values[c.name] = /INT|REAL/i.test(c.type) ? ++seq : `${table}-${++seq}`;
  }
  const names = Object.keys(values);
  db.prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...Object.values(values));
  return values;
}

db.pragma("foreign_keys = OFF");
const story = (id: string) => row("stories", id, "", { id, title: id, root_chapter_id: `${id}-root` });
const chapter = (id: string, s: string, choice: string | null) =>
  row("chapters", s, "", { id, story_id: s, parent_choice_id: choice, depth: 0, title: id, body: "b", posted_at: 1 });
const choice = (id: string, parent: string) => row("choices", "", parent, { id, parent_chapter_id: parent, label: id, posted_at: 1 });
// s: root -> [ca -> a -> [cb -> b], cc -> c];  t: another story that must be left alone.
story("s"); chapter("s-root", "s", null);
choice("ca", "s-root"); chapter("a", "s", "ca"); choice("cb", "a"); chapter("b", "s", "cb");
choice("cc", "s-root"); chapter("c", "s", "cc");
story("t"); chapter("t-root", "t", null);

// One row for b, c and t-root in every table that points at chapters.
// Tables that point at another of these come after it (retcon_changes after retcons).
const others = (t: string) => fks(t).filter((f) => f.table !== "chapters" && f.table !== "stories").length;
const chapterTables = tables.filter((t) => t !== "choices" && fks(t).some((f) => f.table === "chapters")).sort((x, y) => others(x) - others(y));
for (const t of chapterTables) for (const [s, ch] of [["s", "b"], ["s", "c"], ["t", "t-root"]]) row(t, s, ch);
// Rows two steps away: a mark on b's picture job, and a change on c that belongs to a retcon made at b.
const job = db.prepare(`SELECT id FROM picture_jobs WHERE chapter_id = 'b'`).get() as { id: string };
row("picture_marks", "s", "b", { job_id: job.id });
const retconAtB = db.prepare(`SELECT id FROM retcons WHERE chapter_id = 'b'`).get() as { id: string };
row("retcon_changes", "s", "c", { retcon_id: retconAtB.id });
// Rows that name a chapter without a foreign key.
row("ai_runs", "s", "", { start_chapter_id: "b" });
row("ai_runs", "s", "", { start_chapter_id: "c" });
row("continuity_verdicts", "s", "", { before_chapter_id: "s-root", after_chapter_id: "b" });
row("continuity_verdicts", "s", "", { before_chapter_id: "s-root", after_chapter_id: "c" });
// Story-level rows with no chapter (a cover picture job, the cover prompt, codex icons).
const storyTables = tables.filter((t) => t !== "chapters" && fks(t).some((f) => f.table === "stories") && !chapterTables.includes(t) && t !== "ai_runs" && t !== "continuity_verdicts");
for (const t of storyTables) for (const s of ["s", "t"]) row(t, s, "");
row("picture_jobs", "s", "", { chapter_id: null, moment: "cover" });
db.pragma("foreign_keys = ON");
ok((db.pragma("foreign_key_check") as unknown[]).length === 0, "the test data has no broken references");

const pointingAt = (ch: string) => chapterTables.filter((t) => fks(t).some((f) => f.table === "chapters" && count(`SELECT COUNT(*) AS n FROM "${t}" WHERE "${f.from}" = ?`, ch) > 0));

// A story's first chapter can't be deleted on its own.
let refused = false;
try { deleteItem(db, "chapter", "s-root"); } catch (e) { refused = e instanceof AdminError; }
ok(refused, "deleting a story's first chapter is refused");

// Chapter a: takes b with it, leaves c, the root and choice ca (now an unwritten slot).
const r1 = deleteItem(db, "chapter", "a");
ok(r1.chapters === 2, `deleting a chapter counts it and the one below (${r1.chapters})`);
ok(count(`SELECT COUNT(*) AS n FROM chapters WHERE id IN ('a', 'b')`) === 0, "the chapter and the one below it are gone");
ok(count(`SELECT COUNT(*) AS n FROM choices WHERE id = 'cb'`) === 0 && count(`SELECT COUNT(*) AS n FROM choices WHERE id = 'ca'`) === 1, "its choices go; the choice leading to it stays");
ok(pointingAt("b").length === 0, `nothing points at the deleted chapter (left: ${pointingAt("b").join(", ") || "none"})`);
ok(pointingAt("c").length === chapterTables.length, `a sibling chapter keeps all its rows (${pointingAt("c").length} of ${chapterTables.length})`);
ok(count(`SELECT COUNT(*) AS n FROM picture_marks WHERE job_id = ?`, job.id) === 0, "marks on the deleted chapter's picture jobs go");
ok(count(`SELECT COUNT(*) AS n FROM retcon_changes WHERE retcon_id = ?`, retconAtB.id) === 0, "a retcon made at the deleted chapter takes its changes on other chapters with it");
ok(count(`SELECT COUNT(*) AS n FROM ai_runs WHERE start_chapter_id = 'b'`) === 0 && count(`SELECT COUNT(*) AS n FROM ai_runs WHERE start_chapter_id = 'c'`) === 1, "AI runs that started at the deleted chapter go, others stay");
ok(count(`SELECT COUNT(*) AS n FROM continuity_verdicts WHERE after_chapter_id = 'b'`) === 0 && count(`SELECT COUNT(*) AS n FROM continuity_verdicts WHERE after_chapter_id = 'c'`) === 1, "continuity verdicts about the deleted chapter go, others stay");

// Choice cc: takes chapter c.
const r2 = deleteItem(db, "choice", "cc");
ok(r2.chapters === 1 && count(`SELECT COUNT(*) AS n FROM chapters WHERE id = 'c'`) === 0, "deleting a choice takes the chapter written for it");
ok(pointingAt("c").length === 0, "nothing points at that chapter");

// A codex change on its own.
const op = db.prepare(`SELECT id FROM codex_ops WHERE story_id = 't'`).get() as { id: string };
const r3 = deleteItem(db, "codex_op", op.id);
ok(r3.codexOps === 1 && count(`SELECT COUNT(*) AS n FROM codex_ops WHERE id = ?`, op.id) === 0, "a single codex change can be deleted");

// Story s: everything of its goes, story t is untouched.
const tBefore = Object.fromEntries(tables.map((t) => [t, count(`SELECT COUNT(*) AS n FROM "${t}"`)]));
const tRows = () => tables.map((t) => fks(t).filter((f) => f.table === "stories").map((f) => count(`SELECT COUNT(*) AS n FROM "${t}" WHERE "${f.from}" = 't'`)).join()).join(";");
const tRowsBefore = tRows();
deleteItem(db, "story", "s");
const left = tables.filter((t) => fks(t).some((f) => f.table === "stories" && count(`SELECT COUNT(*) AS n FROM "${t}" WHERE "${f.from}" = 's'`) > 0));
ok(left.length === 0 && count(`SELECT COUNT(*) AS n FROM stories WHERE id = 's'`) === 0, `deleting a story leaves nothing of it (left: ${left.join(", ") || "none"})`);
ok(tRows() === tRowsBefore && pointingAt("t-root").length >= chapterTables.length - 1, "another story keeps everything");
ok(tBefore.shared_entries === count(`SELECT COUNT(*) AS n FROM shared_entries`), "shared codex entries stay");
ok((db.pragma("foreign_key_check") as unknown[]).length === 0, "no broken references are left");

db.close();
fs.rmSync(dir, { recursive: true, force: true });
