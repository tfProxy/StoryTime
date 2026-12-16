// The character library: portraits, "Add to a story…" (link, copy, use the library one in place) and the card import.
const B = process.env.BASE_URL ?? "http://localhost:3111";
const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) process.exitCode = 1; };
const call = async (method, url, body) => { const r = await fetch(B + url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const putIcon = (url) => fetch(B + url, { method: "PUT", headers: { "Content-Type": "image/png" }, body: png });

// Stories: one with root -> A and root -> B, one with only a root, one with no chapters.
const mk = async (title, choices = []) => (await call("POST", "/api/stories", { title, chapter: { title: `${title} root`, body: "r", choices } })).json;
const one = await mk("Library one", ["A", "B"]);
const ch = (await call("GET", `/api/chapters/${one.chapter_id}`)).json.choices;
const a = (await call("POST", "/api/chapters", { choice_id: ch[0].id, title: "A", body: "A" })).json.chapter_id;
const b = (await call("POST", "/api/chapters", { choice_id: ch[1].id, title: "B", body: "B" })).json.chapter_id;
const two = await mk("Library two");
const empty = (await call("POST", "/api/stories", { title: "Library empty" })).json;
const emptyId = empty.story_id ?? empty.id;

const state = async (id) => (await call("GET", `/api/chapters/${id}/codex`)).json.entries;
const find = async (chapter, name) => (await state(chapter)).find((e) => e.name === name);

// A library character with facts and a portrait
const sid = (await call("POST", "/api/shared", { name: "Rowan Ashby", type: "character", aliases: ["Ro"] })).json.id;
await call("POST", `/api/shared/${sid}/facts`, { aspect: "Species", text: "Red fox." });
await call("POST", `/api/shared/${sid}/facts`, { aspect: "Eyes", text: "Amber eyes." });
ok((await fetch(`${B}/api/shared/${sid}/icon`)).status === 404, "no portrait at first");
let r = await putIcon(`/api/shared/${sid}/icon`);
const version = (await r.json()).version;
ok(r.ok && version > 0, "set a portrait");
r = await fetch(`${B}/api/shared/${sid}/icon?v=${version}`);
ok(r.ok && r.headers.get("content-type") === "image/png", "…and read it back");
ok((await fetch(`${B}/api/shared/${sid}/icon`, { method: "PUT", body: "not a picture" })).status === 415, "a portrait must be a picture");

// Link: at the first chapter, so on every branch, with the portrait as its icon
r = await call("POST", `/api/shared/${sid}/add-to-story`, { story_id: one.story_id, mode: "link" });
ok(r.status === 200 && r.json.added === true && r.json.chapter_id === one.chapter_id, "Link adds it at the story's first chapter");
const linked = r.json.entry_ids[0];
const onA = await find(a, "Rowan Ashby");
const onB = await find(b, "Rowan Ashby");
ok(onA?.shared_entry_id === sid && onB?.entry_id === linked && onA.facts.length === 2, "…so it is on both branches, linked, with the library's facts");
const icons = (await call("GET", `/api/stories/${one.story_id}/codex-icons`)).json.icons;
ok(icons[linked] > 0, "…and the story's entry starts with the library portrait as its icon");
r = await call("POST", `/api/shared/${sid}/add-to-story`, { story_id: one.story_id, mode: "link" });
ok(r.status === 409, "it can't be linked twice");
await call("POST", `/api/shared/${sid}/facts`, { aspect: "Height", text: "Tall." });
ok((await find(a, "Rowan Ashby")).facts.length === 3, "a later library fact reaches the linked story");

// Copy: the story's own entry, which doesn't follow the library
r = await call("POST", `/api/shared/${sid}/add-to-story`, { story_id: two.story_id, mode: "copy" });
ok(r.status === 200 && r.json.added, "Copy adds it");
let copy = await find(two.chapter_id, "Rowan Ashby");
ok(copy && copy.shared_entry_id === null && copy.facts.length === 3 && copy.aliases.join() === "Ro", "…as the story's own entry with the library's facts and keywords");
await call("POST", `/api/shared/${sid}/facts`, { aspect: "Tail", text: "Bushy." });
copy = await find(two.chapter_id, "Rowan Ashby");
ok(copy.facts.length === 3, "…and a later library fact does not reach it");
ok((await call("GET", `/api/stories/${two.story_id}/codex-icons`)).json.icons[copy.entry_id] > 0, "…and it gets the portrait too");

// A story with no chapters
r = await call("POST", `/api/shared/${sid}/add-to-story`, { story_id: emptyId, mode: "link" });
ok(r.status === 409 && /no chapters/.test(r.json.error), "a story without chapters says to write one first");

// Same name: the story has its own Mara (on branch B), with a fact on an aspect the library has
const mara = (await call("POST", "/api/shared", { name: "Mara", type: "character" })).json.id;
await call("POST", `/api/shared/${mara}/facts`, { aspect: "Ears", text: "Round ears." });
await call("POST", `/api/shared/${mara}/facts`, { aspect: "Hair", text: "Black hair." });
const own = (await call("POST", "/api/codex", { anchor_chapter_id: b, op: "create", name: "mara", type: "character" })).json.entry_id;
await call("POST", "/api/codex/facts", { anchor_chapter_id: b, entry_id: own, op: "set", aspect: "Ears", text: "Torn ears." });
await call("POST", "/api/codex/facts", { anchor_chapter_id: b, entry_id: own, op: "set", aspect: "Scent", text: "Smoke." });
r = await call("POST", `/api/shared/${mara}/add-to-story`, { story_id: one.story_id, mode: "link" });
ok(r.status === 200 && r.json.added === false && r.json.same_name.length === 1 && r.json.same_name[0].entry_id === own, "a same-named entry stops it, and is listed");
ok(!(await find(a, "Mara")), "…and nothing was added");
r = await call("POST", `/api/shared/${mara}/add-to-story`, { story_id: one.story_id, mode: "copy", replace: true });
ok(r.status === 200 && r.json.added === false, "Copy never replaces");
r = await call("POST", `/api/shared/${mara}/add-to-story`, { story_id: one.story_id, mode: "link", replace: true });
ok(r.status === 200 && r.json.added === true && r.json.entry_ids[0] === own, "with replace, the story's own entry is linked instead");
const merged = await find(b, "Mara");
const fact = (aspect) => merged.facts.find((f) => f.aspect === aspect);
ok(merged?.shared_entry_id === mara, "…it reads from the library entry now, under the library's name");
ok(fact("Ears")?.text === "Torn ears." && fact("Scent")?.text === "Smoke." && fact("Hair")?.text === "Black hair." && merged.facts.length === 3, "…keeping the story's own facts, with the library's it lacked");
const earsBase = (await call("GET", `/api/shared/${mara}`)).json.entry.facts.find((f) => f.aspect === "Ears").id;
ok(fact("Ears").fact_id === earsBase, "…its Ears is the story's version of the library's Ears");
r = await call("POST", "/api/codex/reset-fact", { anchor_chapter_id: b, entry_id: own, fact_id: earsBase });
ok(r.status < 300 && (await find(b, "Mara")).facts.find((f) => f.aspect === "Ears").text === "Round ears.", "…so Reset on it takes the library's");
ok(!(await find(a, "Mara")) && !(await find(a, "mara")), "branch A still has no Mara");

// The library list's counts
const usage = (await call("GET", `/api/shared/${sid}`)).json.used_in;
ok(usage.length === 1 && usage[0].story_id === one.story_id, "the linked story is listed under Used in (a copy is not)");

// Import: a character and a lorebook entry, all or none
r = await call("POST", "/api/shared/import", {
  entries: [
    { name: "Card Fox", type: "character", aliases: ["Foxy"], content: "Description:\nA fox.", facts: [{ aspect: "Species", text: "Fox." }, { aspect: "Personality", text: "Sly." }] },
    { name: "The Grey River", type: "place", aliases: ["the river"], content: "A slow river.", facts: [{ aspect: "", text: "A slow river." }] },
  ],
});
ok(r.status === 201 && r.json.ids.length === 2, "import makes the entries");
const imported = (await call("GET", `/api/shared/${r.json.ids[0]}`)).json.entry;
ok(imported.name === "Card Fox" && imported.facts.length === 2 && imported.content.startsWith("Description:") && imported.aliases.join() === "Foxy", "…with their facts, keywords and the original text");
ok((await call("GET", `/api/shared/${r.json.ids[1]}`)).json.entry.type === "place", "…and the lorebook entry as a place");
const before = (await call("GET", "/api/shared")).json.entries.length;
r = await call("POST", "/api/shared/import", { entries: [{ name: "Fine", type: "character" }, { name: "", type: "character" }] });
ok(r.status === 400 && (await call("GET", "/api/shared")).json.entries.length === before, "a bad entry saves none of them");

// Deleting a library entry takes its portrait with it
const spare = (await call("POST", "/api/shared", { name: "Spare", type: "item" })).json.id;
await putIcon(`/api/shared/${spare}/icon`);
ok((await call("DELETE", `/api/shared/${spare}`)).status === 200 && (await fetch(`${B}/api/shared/${spare}/icon`)).status === 404, "deleting an entry deletes its portrait");
