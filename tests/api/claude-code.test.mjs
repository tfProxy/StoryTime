// A "Claude Code" connection. The bridge (scripts/claude-bridge.mjs) is started here with the stand-in command
// tests/fakeClaude.mjs in place of `claude`; then it is asked directly, through StoryTime's route (a page's way to
// it), and by the work queue writing a Generate.
import path from "node:path";
import Database from "better-sqlite3";
import { promptFor, startBridge } from "../../scripts/claude-bridge.mjs";

const B = process.env.BASE_URL ?? "http://localhost:3111";
const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) process.exitCode = 1; };
const call = async (method, url, body) => {
  const r = await fetch(B + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => {
  const stop = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > stop) return null;
    await sleep(100);
  }
};
const lines = async (res) => (await res.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const user = (content) => [{ role: "user", content }];

const command = JSON.stringify([process.execPath, path.join(import.meta.dirname, "..", "fakeClaude.mjs")]);
const TOKEN = "bridge-password";
const bridge = await startBridge({ port: 3587, token: TOKEN, command });
const open = await startBridge({ port: 3588, command });
const broken = await startBridge({ port: 3589, command: path.join(import.meta.dirname, "no-such-claude") });
/** Asks a bridge directly. */
const direct = (b, what, body, token = TOKEN) =>
  fetch(`${b.url}/${what}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
const chat = async (body, b = bridge) => {
  const res = await direct(b, "chat", body);
  const got = await lines(res);
  return { status: res.status, got, text: got.map((l) => l.text ?? "").join(""), error: got.find((l) => l.error)?.error };
};
/** Asks through StoryTime, as a page does. */
const viaApp = (body) => fetch(`${B}/api/ai/claude-code`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

let before;
const key = "fill:api-claude-code";
try {
  // ---- the bridge itself ----
  let res = await direct(bridge, "check");
  let j = await res.json();
  ok(res.status === 200 && j.ok === true && j.version === "9.9.9 (Claude Code)", `the check finds Claude Code and its version (${JSON.stringify(j)})`);
  ok(j.models.includes("sonnet") && j.models.includes("opus"), "…and lists the model names it takes");
  ok((await direct(bridge, "check", undefined, "")).status === 401 && (await direct(bridge, "chat", { messages: user("Hi") }, "wrong")).status === 401, "a bridge with a password refuses requests without it");
  ok((await (await direct(open, "check", undefined, "")).json()).ok === true, "a bridge without one answers anyone");
  j = await (await direct(broken, "check")).json();
  ok(j.ok === false && /isn't installed where the bridge runs/.test(j.error), "where the command is missing, the check says so");

  let a = await chat({ model: "sonnet", system: "Be brief.", messages: user("Hello\n“there” ☰") });
  ok(a.text === "[sonnet] Be brief. | Hello\n“there” ☰", `the model, the system prompt and the prompt reach the command, and its reply comes back (${JSON.stringify(a.text)})`);
  ok(a.got.filter((l) => l.text).length === 2 && a.got.some((l) => l.thinking === "Thinking it over."), "…in the pieces it was written in, with the thinking apart");
  a = await chat({ messages: user("Hi") });
  ok(a.text === "[default] You are a helpful assistant. | Hi", "without a model or a system prompt, Claude Code's default model and a plain system prompt are used");
  a = await chat({ model: "sonnet", messages: user("Hi"), disableThinking: true });
  ok(a.text.startsWith("[sonnet, no thinking]"), "thinking can be turned off");
  a = await chat({ model: "whole", messages: user("Hi") });
  ok(a.text === "[whole] You are a helpful assistant. | Hi", "a reply that only comes in the result is used");
  const long = "x".repeat(300_000);
  a = await chat({ model: "sonnet", system: long, messages: user(long) });
  ok(a.text.length === 600_000 + "[sonnet]  | ".length, "a prompt far longer than a command line goes through");
  ok(promptFor(user("/help me")) === "The message:\n/help me", "a prompt that starts with / is not sent as one of Claude Code's commands");
  const convo = promptFor([{ role: "user", content: "A" }, { role: "assistant", content: "B" }, { role: "user", content: "C" }]);
  ok(convo.includes("<user>\nA\n</user>") && convo.includes("<assistant>\nB\n</assistant>") && convo.endsWith("<user>\nC\n</user>"), "a conversation is written out as one prompt");

  a = await chat({ model: "bad-model", messages: user("Hi") });
  ok(a.status === 200 && /issue with the selected model \(bad-model\)/.test(a.error ?? ""), `a model Claude Code refuses ends with what it said (${a.error})`);
  a = await chat({ model: "signed-out", messages: user("Hi") });
  ok(/Not logged in/.test(a.error ?? "") && /claude setup-token/.test(a.error ?? ""), "not being signed in ends with how to sign in");
  a = await chat({ model: "sonnet; rm -rf /", messages: user("Hi") });
  ok(/not a model name/.test(a.error ?? ""), "a model name with anything but a name's characters is refused before the command starts");
  a = await chat({ messages: user("Hi") }, broken);
  ok(/isn't installed where the bridge runs/.test(a.error ?? ""), "a missing command ends with a sentence saying so");
  ok((await direct(bridge, "chat", { messages: [] })).status === 400 && (await direct(bridge, "chat", { nope: 1 })).status === 400, "a body that is not a call is a 400");
  ok((await direct(bridge, "nothing")).status === 404, "any other address is a 404");

  // Stopping: the caller goes away part-way, and the command is stopped (it would otherwise write for a minute).
  const stop = new AbortController();
  const started = Date.now();
  const slow = await fetch(`${bridge.url}/chat`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ model: "slow", messages: user("Hi") }), signal: stop.signal });
  const reader = slow.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  stop.abort();
  await reader.read().catch(() => {});
  a = await chat({ model: "sonnet", messages: user("after") });
  ok(first.includes('"thinking"') && a.text.endsWith("| after") && Date.now() - started < 20_000, "a call can be stopped part-way, and the bridge goes on answering");

  // ---- through StoryTime, as a page asks ----
  res = await viaApp({ baseUrl: bridge.url, apiKey: TOKEN, what: "check" });
  j = await res.json();
  ok(res.status === 200 && j.ok === true && j.models.includes("sonnet"), "StoryTime passes a page's check on to the bridge");
  res = await viaApp({ baseUrl: bridge.url, apiKey: TOKEN, what: "chat", body: { model: "opus", system: "S", messages: user("P") } });
  ok((res.headers.get("content-type") ?? "").startsWith("application/x-ndjson") && (await lines(res)).map((l) => l.text ?? "").join("") === "[opus] S | P", "…and a call, with the reply coming back as lines of JSON");
  j = await (await viaApp({ baseUrl: bridge.url, apiKey: "wrong", what: "check" })).json();
  ok(j.ok === false && /password/.test(j.error), `the wrong password is told in a sentence (${j.error})`);
  j = await (await viaApp({ baseUrl: "http://localhost:1", what: "check" })).json();
  ok(j.ok === false && /Couldn't reach http:\/\/localhost:1\/check/.test(j.error) && /bridge running/.test(j.error), "a bridge that is not running is told in a sentence");
  const down = await lines(await viaApp({ baseUrl: "http://localhost:1", what: "chat", body: { messages: user("P") } }));
  ok(/Couldn't reach/.test(down[0]?.error ?? ""), "…for a call too");
  ok((await viaApp({ baseUrl: "file:///etc/passwd", what: "check" })).status === 400 && (await viaApp({ what: "chat" })).status === 400, "a request without a web address is a 400");
  // "Test from server" in Settings uses the same check.
  j = (await call("POST", "/api/queue/check", { kind: "ai", provider: "claudecode", baseUrl: bridge.url, apiKey: TOKEN })).json;
  ok(j.ok === true && /4 models available/.test(j.text), `Settings' "Test from server" reaches the bridge (${j.text})`);

  // ---- a Generate on a Claude Code connection: the work queue (the server) asks the bridge ----
  before = (await call("GET", "/api/settings")).json.settings;
  const ref = { connectionId: "cc", model: "sonnet" };
  await call("PUT", "/api/settings", {
    ...(before ?? {}),
    connections: [{ id: "cc", name: "My Claude", kind: "claudecode", baseUrl: bridge.url, apiKey: TOKEN }],
    favorites: [],
    defaults: { main: ref, cheap: ref },
    autoCodex: false,
  });
  const saved = (await call("GET", "/api/settings")).json.settings.connections[0];
  ok(saved.kind === "claudecode" && saved.baseUrl === bridge.url, "a Claude Code connection is kept in the settings");
  const href = "/stories/s1/chapters/c1/write";
  const r = await call("POST", "/api/queue/generate", {
    key,
    href,
    label: "A chapter",
    ctx: { storyTitle: "Story", premise: "A lighthouse keeper", path: [] },
    direction: "go on",
    length: "short",
    model: null,
    suggestModel: null,
    after: { choiceText: false },
    base: { title: "", body: "" },
    draft: { key, href, label: "A chapter", updatedAt: 0, storyTitle: "", premise: "", newChoiceLabel: "", title: "", body: "", choices: [""], prompt: "", undo: [] },
  });
  ok(r.status === 201, "a Generate on a Claude Code connection is accepted");
  const logged = await until(async () => (await call("GET", "/api/ai-log")).json?.calls?.find((c) => c.connection === "My Claude" && c.status !== "running") ?? null);
  ok(logged && logged.status === "ok" && logged.model === "sonnet", `the server wrote it through the bridge (${JSON.stringify(logged && { status: logged.status, model: logged.model, error: logged.error })})`);
  const full = logged ? (await call("GET", `/api/ai-log/${logged.id}`)).json.call : null;
  ok(full?.reply.startsWith("[sonnet] ") && full.reply.includes("A lighthouse keeper") && full.temperature === null, "…with the story in the prompt, the command's reply as the text, and no temperature");
} finally {
  await call("DELETE", `/api/queue/generate?key=${encodeURIComponent(key)}`);
  await call("DELETE", `/api/queue/items/${encodeURIComponent(`gen:${key}`)}`);
  await call("DELETE", `/api/drafts/${encodeURIComponent(key)}`);
  // Back to no settings at all when there were none (tests/api/settings.test.mjs starts from that).
  if (before === null) {
    const db = new Database(process.env.TEST_DB);
    db.prepare("DELETE FROM settings WHERE key = 'settings'").run();
    db.close();
  } else if (before !== undefined) await call("PUT", "/api/settings", before);
  await Promise.all([bridge.close(), open.close(), broken.close()]);
}
