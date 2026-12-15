import http from "node:http";
import { streamChat, listModels, completeChat, AiError } from "../../src/lib/ai/client.ts";
import { freeOllamaForPictures, freeOllamaMemory, loadedOllamaModels, modelAfterWriting, ollamaRoot } from "../../src/lib/ai/ollama.ts";
import { matchModelId } from "../../src/lib/ai/providers.ts";
import { DEFAULT_SETTINGS, contextFor, favoritesFor, jobRef, ownJobRef, parseSettings, exportSettingsJson, importSettingsJson, withJobDefault } from "../../src/lib/settingsSchema.ts";

const seen: { url?: string; headers?: http.IncomingHttpHeaders; body?: any }[] = [];
let busyHits = 0;
const server = http.createServer((req, res) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => {
    seen.push({ url: req.url, headers: req.headers, body: data ? JSON.parse(data) : undefined });
    if (req.url?.endsWith("/models") || req.url?.includes("/models?")) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ data: [{ id: "b-model" }, { id: "a-model" }] }));
    }
    if (req.url === "/comfy/free") { res.setHeader("content-type", "application/json"); return res.end("{}"); }
    if (req.url === "/ol/api/ps") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ models: [{ name: "big:14b", model: "big:14b" }, { name: "tiny:1b" }] })); }
    if (req.url === "/ol/api/generate") { res.setHeader("content-type", "application/json"); return res.end("{}"); }
    // Busy: "at capacity" (Featherless's wording) twice, then answers; /full never stops being busy.
    if ((req.url === "/busy/chat/completions" && ++busyHits <= 2) || req.url === "/full/chat/completions") {
      res.statusCode = 503;
      res.setHeader("retry-after", "0");
      return res.end(JSON.stringify({ error: { message: "some/model is temporarily at capacity. Please try again shortly." } }));
    }
    if (req.url === "/bad/chat/completions") { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: "bad key" } })); }
    res.setHeader("content-type", "text/event-stream");
    const chunks = req.url!.startsWith("/anth")
      ? [
          'event: message_start\ndata: {"type":"message_start"}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Hmm."}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]
      // A thinking model given a small limit spends it all thinking and stops ("length") with no answer; with no
      // limit it answers. /cutthink-always never gets to an answer.
      : req.url!.startsWith("/cutthink")
      ? (seen.at(-1)!.body.max_tokens !== undefined || req.url!.startsWith("/cutthink-always")
        ? [
            'data: {"choices":[{"delta":{"reasoning_content":"Let me think about the choices"},"finish_reason":null}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n',
            "data: [DONE]\n\n",
          ]
        : [
            'data: {"choices":[{"delta":{"reasoning_content":"Done thinking."}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"[\\"Run\\", \\"Hide\\"]"},"finish_reason":"stop"}]}\n\n',
            "data: [DONE]\n\n",
          ])
      : req.url!.startsWith("/cutanth")
      ? (seen.at(-1)!.body.max_tokens < 1000
        ? [
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Hmm."}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          ]
        : [
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          ])
      : req.url!.startsWith("/think")
      ? [
          'data: {"choices":[{"delta":{"reasoning_content":"First, "}}]}\n\n',
          'data: {"choices":[{"delta":{"reasoning":"then."}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
          "data: [DONE]\n\n",
        ]
      : req.url!.startsWith("/tag")
      ? [
          'data: {"choices":[{"delta":{"content":"\\n<thi"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"nk>Plan it.</th"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"ink>\\n\\nHel"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"lo <think> stays"}}]}\n\n',
          "data: [DONE]\n\n",
        ]
      : [
          'data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"con',
          'tent":"lo"}}]}\r\n\r\n',
          "data: [DONE]\n\n",
        ];
    let i = 0;
    const next = () => { if (i < chunks.length) { res.write(chunks[i++]); setTimeout(next, 5); } else res.end(); };
    next();
  });
});
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as any).port;
const base = `http://localhost:${port}`;
const assert = (c: boolean, m: string) => { if (!c) { console.log("FAIL", m); process.exitCode = 1; } else console.log("ok  ", m); };

const mk = (kind: any, baseUrl: string, extra: any = {}) => ({
  ...DEFAULT_SETTINGS,
  connections: [{ id: "c1", name: "Test", kind, baseUrl, apiKey: "k" }],
  defaults: { main: { connectionId: "c1", model: "m" }, cheap: { connectionId: "c1", model: "sm" } },
  ...extra,
});
const conn = (kind: any, baseUrl: string) => mk(kind, baseUrl).connections[0];

let out = await completeChat(mk("ollama", base + "/o/v1".replace("/v1","")) as any, { system: "sys", messages: [{ role: "user", content: "hi" }] });
assert(out === "Hello", "openai-compatible stream (split chunks, CRLF): " + JSON.stringify(out));
assert(seen.at(-1)!.url === "/o/chat/completions", "openai url " + seen.at(-1)!.url);
assert(seen.at(-1)!.body.messages[0].role === "system" && seen.at(-1)!.body.stream === true, "system msg + stream flag");
assert(seen.at(-1)!.headers!.authorization === "Bearer k", "bearer auth");
assert(!("temperature" in seen.at(-1)!.body), "no temperature when null");

out = await completeChat(mk("anthropic", base + "/anth/v1", { temperature: 0.7 }) as any, { system: "sys", messages: [{ role: "user", content: "hi" }], role: "cheap" });
assert(out === "Hello", "anthropic stream: " + out);
const a = seen.at(-1)!;
assert(a.url === "/anth/v1/messages" && a.headers!["x-api-key"] === "k" && a.headers!["anthropic-dangerous-direct-browser-access"] === "true", "anthropic url+headers");
assert(a.body.system === "sys" && a.body.max_tokens === 4096 && a.body.model === "sm" && a.body.temperature === 0.7, "anthropic body (summary model, temp, max_tokens)");

// A precise call (reading the story into JSON) asks for a low temperature, except from OpenAI and Anthropic.
await completeChat(mk("ollama", base + "/o", { temperature: 0.9 }) as any, { messages: [{ role: "user", content: "hi" }], precise: true });
assert(seen.at(-1)!.body.temperature === 0.2, "precise call to Ollama: temperature 0.2 over the setting: " + seen.at(-1)!.body.temperature);
await completeChat(mk("ollama", base + "/o") as any, { messages: [{ role: "user", content: "hi" }] });
assert(!("temperature" in seen.at(-1)!.body), "…an ordinary call keeps the setting (none)");
await completeChat(mk("anthropic", base + "/anth/v1", { temperature: 0.7 }) as any, { messages: [{ role: "user", content: "hi" }], precise: true });
assert(seen.at(-1)!.body.temperature === 0.7, "precise call to Anthropic keeps the setting");

// The model's thinking goes to onThinking, never into the reply; the call says what it waits on first.
{
  let thought = "";
  const said: string[] = [];
  const onThinking = (t: string) => { thought += t; };
  const onStatus = (t: string) => said.push(t);
  // The tab's activity feed sees the call's steps, and the call is gone from it once it ends.
  const { activeCalls, subscribeActivity } = await import("../../src/lib/ai/activity.ts");
  const stepsSeen: string[] = [];
  const unsubscribe = subscribeActivity(() => { const c = activeCalls().at(-1); if (c && stepsSeen.at(-1) !== c.step) stepsSeen.push(`${c.label}: ${c.step}`); });
  out = await completeChat(mk("custom", base + "/think") as any, { messages: [{ role: "user", content: "hi" }], onThinking, onStatus, source: { label: "Summary" } });
  unsubscribe();
  const feed = [...new Set(stepsSeen)].join(" | ");
  assert(feed === "Summary: Starting… | Summary: Waiting for the model… | Summary: The model is thinking… | Summary: The model is answering…" && activeCalls().length === 0, `the activity feed follows the call's steps (${feed})`);
  assert(out === "Hello" && thought === "First, then.", `reasoning fields go to onThinking (${JSON.stringify(thought)})`);
  assert(said.join("|") === "Waiting for the model…", "the call says it waits for the model");
  thought = "";
  out = await completeChat(mk("custom", base + "/tag") as any, { messages: [{ role: "user", content: "hi" }], onThinking });
  assert(out === "Hello <think> stays" && thought === "Plan it.", `a <think> block opening the reply goes to onThinking, split across pieces (${JSON.stringify(out)}, ${JSON.stringify(thought)})`);
  thought = "";
  out = await completeChat(mk("anthropic", base + "/anth/v1") as any, { messages: [{ role: "user", content: "hi" }], onThinking });
  assert(out === "Hello" && thought === "Hmm.", "anthropic thinking goes to onThinking");
  const { thinkSplitter } = await import("../../src/lib/ai/client.ts");
  let t2 = "";
  const s = thinkSplitter((t) => { t2 += t; });
  assert(s.push("<th") === "" && s.end() === "<th", "a reply that only looks like <think> is given back at the end");
  const s2 = thinkSplitter((t) => { t2 += t; });
  assert(s2.push("<think>never closed") === "" && s2.end() === "" && t2 === "never closed", "a <think> block that never closes is all thinking");
}

// A thinking model that spends a short call's whole limit thinking (Suggest choices asks for 400) is asked again with
// room to think, instead of the call answering with nothing.
{
  let thought = "";
  const said: string[] = [];
  out = await completeChat(mk("custom", base + "/cutthink") as any, { messages: [{ role: "user", content: "x" }], maxTokens: 400, onThinking: (t) => { thought += t; }, onStatus: (t) => said.push(t) });
  const tries = seen.filter((s) => s.url === "/cutthink/chat/completions");
  assert(out === '["Run", "Hide"]', `a reply cut off while thinking is asked again and answers (${JSON.stringify(out)})`);
  assert(tries.length === 2 && tries[0].body.max_tokens === 400 && !("max_tokens" in tries[1].body), "…first with the call's limit, then with none");
  assert(thought === "Let me think about the choicesDone thinking." && said.some((s) => /ran out of room while thinking/.test(s)), "…the thinking of both tries is shown, and the call says why it asks again");
  try { await completeChat(mk("custom", base + "/cutthink-always") as any, { messages: [{ role: "user", content: "x" }], maxTokens: 400 }); assert(false, "should throw"); }
  catch (e) { assert(e instanceof AiError && /whole reply thinking/.test(e.message) && seen.filter((s) => s.url === "/cutthink-always/chat/completions").length === 2, "a model that never gets past thinking fails with a message, after one more try: " + (e as Error).message); }
  out = await completeChat(mk("anthropic", base + "/cutanth/v1") as any, { messages: [{ role: "user", content: "x" }], maxTokens: 400 });
  const anth = seen.filter((s) => s.url === "/cutanth/v1/messages");
  assert(out === "Hello" && anth.length === 2 && anth[1].body.max_tokens === 400 + 16_000, `anthropic: cut off while thinking, asked again with room (${anth.map((s) => s.body.max_tokens)})`);
  await completeChat(mk("custom", base + "/o") as any, { messages: [{ role: "user", content: "x" }], maxTokens: 400 });
  assert(seen.at(-1)!.body.max_tokens === 400 && seen.at(-2)!.url !== "/o/chat/completions", "a model that answers within its limit is asked once, with the limit");
}

assert(JSON.stringify(await listModels(conn("custom", base + "/o"))) === '["a-model","b-model"]', "listModels sorted");
assert(seen.at(-1)!.headers?.["user-agent"] === "StoryTime", "server requests name StoryTime as the User-Agent (Featherless refuses Node's default)");
try { await completeChat(mk("custom", base + "/bad") as any, { messages: [{ role: "user", content: "x" }] }); assert(false, "should throw"); }
catch (e) { assert(e instanceof AiError && String(e.message).includes("401") && String(e.message).includes("bad key"), "HTTP error surfaced: " + (e as Error).message); }
assert(seen.filter((s) => s.url === "/bad/chat/completions").length === 1, "a 401 is not retried");
const busyText = await completeChat(mk("custom", base + "/busy") as any, { messages: [{ role: "user", content: "x" }] });
assert(busyText.length > 0 && busyHits === 3, "a model at capacity is retried until it answers");
try { await completeChat(mk("custom", base + "/full") as any, { messages: [{ role: "user", content: "x" }] }); assert(false, "should throw"); }
catch (e) { assert(e instanceof AiError && /at capacity/.test(e.message) && seen.filter((s) => s.url === "/full/chat/completions").length === 6, "gives up after 5 retries with the provider's message: " + (e as Error).message); }
try { await completeChat(mk("custom", "http://localhost:1") as any, { messages: [{ role: "user", content: "x" }] }); }
catch (e) { assert(e instanceof AiError && /CORS/.test((e as Error).message), "network error hint"); }
try { await completeChat({ ...DEFAULT_SETTINGS } as any, { messages: [] }); assert(false, "no model"); }
catch (e) { assert(/No model is chosen/.test((e as Error).message), "no default model message"); }
try { await completeChat(mk("anthropic", base, { connections: [{ id: "c1", name: "A", kind: "anthropic", baseUrl: base, apiKey: "" }] }) as any, { messages: [] }); assert(false, "no key"); }
catch (e) { assert(/API key is set for A/.test((e as Error).message), "missing key message names the connection"); }

// Picking a model: an explicit one wins over the defaults, and can be on another connection.
const two = mk("ollama", base + "/o", {
  connections: [
    { id: "c1", name: "One", kind: "ollama", baseUrl: base + "/o", apiKey: "" },
    { id: "c2", name: "Two", kind: "openrouter", baseUrl: base + "/r", apiKey: "rk" },
  ],
});
await completeChat(two as any, { messages: [{ role: "user", content: "x" }], role: "cheap", model: { connectionId: "c2", model: "vendor/big" } });
assert(seen.at(-1)!.url === "/r/chat/completions" && seen.at(-1)!.body.model === "vendor/big" && seen.at(-1)!.headers!.authorization === "Bearer rk", "explicit model on another connection");
await completeChat(two as any, { messages: [{ role: "user", content: "x" }], role: "cheap" });
assert(seen.at(-1)!.url === "/o/chat/completions" && seen.at(-1)!.body.model === "sm", "role cheap uses the cheaper default");
await completeChat({ ...two, defaults: { main: two.defaults.main, cheap: null } } as any, { messages: [{ role: "user", content: "x" }], role: "cheap" });
assert(seen.at(-1)!.body.model === "m", "no cheaper default falls back to the main one");
try { await completeChat(two as any, { messages: [], model: { connectionId: "gone", model: "x" } }); assert(false, "gone"); }
catch (e) { assert(/has been removed/.test((e as Error).message), "a model on a removed connection is reported"); }
// Disable thinking is set per starred model. OpenRouter gets its own reasoning object.
const fav = (connectionId: string, model: string, off: boolean) => ({ connectionId, model, label: "", disableThinking: { write: off, other: off }, hiddenFrom: [] });
const thinking = { ...two, favorites: [fav("c2", "vendor/big", true), fav("c1", "m", true), fav("c1", "sm", false)] };
await completeChat(thinking as any, { messages: [{ role: "user", content: "x" }], model: { connectionId: "c2", model: "vendor/big" } });
assert(seen.at(-1)!.body.reasoning?.effort === "none" && !("reasoning_effort" in seen.at(-1)!.body), "openrouter: reasoning effort none");
await completeChat(thinking as any, { messages: [{ role: "user", content: "x" }] });
assert(seen.at(-1)!.body.reasoning_effort === "none" && !("reasoning" in seen.at(-1)!.body), "others: reasoning_effort none");
await completeChat(thinking as any, { messages: [{ role: "user", content: "x" }], role: "cheap" });
assert(seen.at(-1)!.body.model === "sm" && !("reasoning_effort" in seen.at(-1)!.body) && !("reasoning" in seen.at(-1)!.body), "a model with thinking left on is asked nothing about it, though another model has it off");
await completeChat({ ...two, favorites: [] } as any, { messages: [{ role: "user", content: "x" }] });
assert(!("reasoning_effort" in seen.at(-1)!.body), "a model that isn't starred is left to think");
// …and apart for writing chapters and for every other job: here it thinks when writing and not otherwise.
const split = { ...two, favorites: [{ ...fav("c1", "m", false), disableThinking: { write: false, other: true } }] };
await completeChat(split as any, { messages: [{ role: "user", content: "x" }], job: "write" });
assert(!("reasoning_effort" in seen.at(-1)!.body), "a call that writes a chapter uses the writing switch (thinking on)");
await completeChat(split as any, { messages: [{ role: "user", content: "x" }] });
assert(seen.at(-1)!.body.reasoning_effort === "none", "any other call, even with the writing model, uses the other switch (thinking off)");
const ctl = new AbortController(); ctl.abort();
try { await completeChat(mk("custom", base + "/o") as any, { messages: [{ role: "user", content: "x" }], signal: ctl.signal }); assert(false, "abort"); }
catch (e) { assert((e as any).name === "AbortError", "abort propagates"); }

// Freeing ComfyUI's memory first, for a connection that asks for it.
const local = (freeComfy: boolean, comfyUrl: string) => ({
  ...mk("ollama", base + "/o"),
  connections: [{ id: "c1", name: "Local", kind: "ollama", baseUrl: base + "/o", apiKey: "", freeComfy }],
  comfy: { ...DEFAULT_SETTINGS.comfy, url: comfyUrl },
});
const urlsOf = async (s: any) => {
  const from = seen.length;
  const text = await completeChat(s, { messages: [{ role: "user", content: "x" }] });
  return { text, urls: seen.slice(from).map((x) => x.url) };
};
let r = await urlsOf(local(true, base + "/comfy/"));
assert(r.text === "Hello" && JSON.stringify(r.urls) === '["/comfy/free","/o/chat/completions"]', "freeComfy: ComfyUI is asked to free its memory, then the text request is sent: " + JSON.stringify(r.urls));
const free = seen.find((x) => x.url === "/comfy/free")!;
assert(free.body.unload_models === true && free.body.free_memory === true, "…asking it to unload its models and free memory");
r = await urlsOf(local(false, base + "/comfy"));
assert(JSON.stringify(r.urls) === '["/o/chat/completions"]', "a connection without the setting doesn't touch ComfyUI");
r = await urlsOf(local(true, ""));
assert(r.text === "Hello" && JSON.stringify(r.urls) === '["/o/chat/completions"]', "with no ComfyUI address the setting does nothing");
r = await urlsOf(local(true, "http://localhost:1"));
assert(r.text === "Hello", "a ComfyUI that can't be reached doesn't stop the text request");
assert(parseSettings({ connections: [{ id: "a", kind: "ollama" }] }).connections[0].freeComfy === false, "settings saved before the option have it off");
assert(parseSettings({ connections: [{ id: "a", kind: "ollama", freeComfy: true }] }).connections[0].freeComfy === true, "…and it is kept when on");

// Unloading Ollama's models before a picture job: the native API sits beside /v1, not under it.
assert(ollamaRoot("http://localhost:11434/v1") === "http://localhost:11434" && ollamaRoot(" http://h:1/v1/ ") === "http://h:1" && ollamaRoot("http://h:1") === "http://h:1" && ollamaRoot("http://h:1/proxy/v1") === "http://h:1/proxy", "ollamaRoot drops a trailing /v1 (and slashes, spaces) and keeps a path before it");
let from = seen.length;
assert((await freeOllamaMemory(base + "/ol/v1")) === true, "freeOllamaMemory reports it unloaded something");
assert(JSON.stringify(seen.slice(from).map((x) => x.url)) === '["/ol/api/ps","/ol/api/generate","/ol/api/generate"]', "…listing the loaded models, then one unload call each");
assert(JSON.stringify(seen.slice(from + 1).map((x) => x.body).sort((a, b) => a.model.localeCompare(b.model))) === '[{"model":"big:14b","keep_alive":0},{"model":"tiny:1b","keep_alive":0}]', "…with keep_alive 0 for each model");
assert((await freeOllamaMemory("http://localhost:1/v1")) === false, "an Ollama that can't be reached is not an error");
from = seen.length;
await freeOllamaForPictures([
  { ...conn("ollama", base + "/ol/v1"), freeForPictures: true },
  { ...conn("ollama", base + "/o/v1"), freeForPictures: false },
  { ...conn("openai", base + "/o/v1"), freeForPictures: true },
] as any);
assert(seen.slice(from).every((x) => x.url!.startsWith("/ol/")) && seen.length > from, "only Ollama connections with the box ticked are unloaded");
assert(parseSettings({ connections: [{ id: "a", kind: "ollama" }] }).connections[0].freeForPictures === false && parseSettings({ connections: [{ id: "a", kind: "ollama", freeForPictures: true }] }).connections[0].freeForPictures === true, "freeForPictures is off in older settings and kept when on");

// After writing, a summary or suggestions use the writing model while Ollama still has it loaded (big:14b and tiny:1b are).
{
  const s = parseSettings({
    connections: [
      { id: "ol", kind: "ollama", baseUrl: base + "/ol/v1" },
      { id: "ol2", kind: "ollama", baseUrl: base + "/ol/" },
      { id: "far", kind: "ollama", baseUrl: "http://localhost:1/v1" },
      { id: "cloud", kind: "openai", baseUrl: base + "/o/v1", apiKey: "k" },
    ],
    defaults: { main: { connectionId: "ol", model: "big:14b" }, cheap: { connectionId: "ol", model: "mid:7b" } },
  });
  const ref = (connectionId: string, model: string) => ({ connectionId, model });
  const big = ref("ol", "big:14b");
  const pick = (w: any, sm: any) => modelAfterWriting(s, w, sm).then((r) => JSON.stringify(r));
  assert((await pick(big, ref("ol", "mid:7b"))) === JSON.stringify({ role: "main", model: big }), "a loaded writing model replaces an unloaded small-job model on the same Ollama");
  assert((await pick(null, null)) === JSON.stringify({ role: "main", model: big }), "…the defaults too");
  assert((await pick(big, ref("ol2", "mid:7b"))) === JSON.stringify({ role: "main", model: big }), "…and another connection to the same server");
  assert((await pick(big, ref("ol", "tiny:1b"))) === JSON.stringify({ role: "cheap", model: ref("ol", "tiny:1b") }), "a small-job model that is loaded too is kept");
  assert((await pick(ref("ol", "huge:70b"), ref("ol", "mid:7b"))) === JSON.stringify({ role: "cheap", model: ref("ol", "mid:7b") }), "a writing model no longer loaded is not used");
  assert((await pick(big, ref("cloud", "gpt"))) === JSON.stringify({ role: "cheap", model: ref("cloud", "gpt") }), "a small-job model elsewhere is kept");
  assert((await pick(ref("far", "big:14b"), ref("far", "mid:7b"))) === JSON.stringify({ role: "cheap", model: ref("far", "mid:7b") }), "an Ollama that can't be reached keeps the small-job model");
  assert(JSON.stringify(await loadedOllamaModels(base + "/ol/v1").then((x) => [...x!].sort())) === '["big:14b","tiny:1b"]', "loadedOllamaModels lists what /api/ps has");
}

// settings parse / export / import
assert(parseSettings(null).contextTokens === 8000, "parse null -> defaults");
const messy = parseSettings({
  temperature: 9,
  connections: [
    { id: "a", name: "A", kind: "nope", baseUrl: "u", apiKey: 3 },
    { name: "no id" },
    { id: "a", name: "dup" },
    { id: "b", kind: "openrouter" },
  ],
  favorites: [{ connectionId: "a", model: "x" }, { connectionId: "a", model: "x" }, { connectionId: "zz", model: "y" }, { connectionId: "b", model: " " }],
  defaults: { main: { connectionId: "zz", model: "y" }, cheap: { connectionId: "a", model: "x" } },
  activeProvider: "old-format",
});
assert(messy.temperature === null && messy.connections.length === 2 && messy.connections[0].kind === "custom" && messy.connections[0].apiKey === "" && messy.connections[1].kind === "openrouter", "tolerant parse: connections");
assert(parseSettings({ connections: [{ id: "f", kind: "featherless" }] }).connections[0].kind === "featherless", "parse: featherless connection kind is kept");
assert(parseSettings({ connections: [{ id: "n", kind: "nanogpt" }] }).connections[0].kind === "nanogpt", "parse: nanogpt connection kind is kept");
{
  const ids = ["TheDrummer/Artemis-v1.1", "thedrummer/artemis-31b-v1.2", "a_b"];
  assert(matchModelId("TheDrummer/Artemis v1.1", ids) === "TheDrummer/Artemis-v1.1", "a model name typed with spaces finds its id (NanoGPT shows names, wants ids)");
  assert(matchModelId(" THEDRUMMER/ARTEMIS-31B-V1.2 ", ids) === "thedrummer/artemis-31b-v1.2" && matchModelId("a_b", ids) === "a_b", "…case is ignored, and an exact id is kept");
  assert(matchModelId("Something else", ids) === null, "…and a name that matches nothing is null");
}
assert(messy.favorites.length === 1 && messy.favorites[0].label === "", "tolerant parse: favorites deduped, dangling ones dropped");
assert(messy.defaults.main === null && messy.defaults.cheap?.model === "x", "tolerant parse: defaults pointing at missing connections are cleared");

// Per-model thinking and jobs. The old global "Disable thinking" carries over to every starred model.
const conns = [{ id: "a", kind: "ollama" }];
const old = parseSettings({ connections: conns, disableThinking: true, favorites: [{ connectionId: "a", model: "x" }, { connectionId: "a", model: "y", disableThinking: false }] });
const th = (f: { disableThinking: { write: boolean; other: boolean } }) => JSON.stringify(f.disableThinking);
assert(th(old.favorites[0]) === '{"write":true,"other":true}' && th(old.favorites[1]) === '{"write":false,"other":false}' && !("disableThinking" in old), "the old global switch is moved onto starred models that have no setting of their own");
const oneSwitch = parseSettings({ connections: conns, favorites: [{ connectionId: "a", model: "x", disableThinking: true }, { connectionId: "a", model: "y", disableThinking: { write: false, other: true } }] });
assert(th(oneSwitch.favorites[0]) === '{"write":true,"other":true}' && th(oneSwitch.favorites[1]) === '{"write":false,"other":true}', "a model's single switch from before sets both; the split one is kept");
const fresh = parseSettings({ connections: conns, favorites: [{ connectionId: "a", model: "x" }] });
assert(th(fresh.favorites[0]) === '{"write":false,"other":false}' && fresh.favorites[0].hiddenFrom.length === 0, "a starred model starts thinking as usual and offered for every job");
const hidden = parseSettings({ connections: conns, favorites: [{ connectionId: "a", model: "x", hiddenFrom: ["summaries", "summaries", "nope", 3, "write"] }] });
assert(JSON.stringify(hidden.favorites[0].hiddenFrom) === '["write","summaries"]', "jobs opted out of are kept once each, unknown ones dropped: " + JSON.stringify(hidden.favorites[0].hiddenFrom));
const oldJobs = parseSettings({ connections: conns, favorites: [{ connectionId: "a", model: "x", hiddenFrom: ["summary", "suggest", "picture"] }] });
assert(JSON.stringify(oldJobs.favorites[0].hiddenFrom) === '["choices","summaries","codex","tags","picture"]', "the jobs from before the grid become today's: " + JSON.stringify(oldJobs.favorites[0].hiddenFrom));
const picks = parseSettings({ connections: conns, favorites: [{ connectionId: "a", model: "big", hiddenFrom: ["summaries", "choices"] }, { connectionId: "a", model: "small" }] });
assert(favoritesFor(picks, "summaries").map((f) => f.model).join() === "small" && favoritesFor(picks, "write").length === 2, "favoritesFor leaves out models opted out of the job");

// ---- each job's default model and context ----
{
  const r = (model: string) => ({ connectionId: "a", model });
  const s = parseSettings({ connections: conns, defaults: { main: r("w"), cheap: r("c") }, imagePromptModel: r("p"), contextTokens: 8000, favorites: [{ connectionId: "a", model: "w", context: 32000 }, { connectionId: "a", model: "c" }] });
  const job = (u: Parameters<typeof jobRef>[1]) => jobRef(s, u)?.model;
  assert(job("write") === "w" && job("summaries") === "c" && job("choices") === "c" && job("codex") === "c" && job("tags") === "c", "old settings: Writing is the default model, every small job the cheaper one");
  assert(job("picture") === "p" && !("imagePromptModel" in s), "the old picture-prompt model becomes the Picture prompts default");
  const t = withJobDefault(s, "codex", r("w"));
  assert(jobRef(t, "codex")?.model === "w" && jobRef(t, "tags")?.model === "c", "setting one job's default leaves the others");
  const u = withJobDefault(s, "summaries", r("w"));
  assert(jobRef(u, "summaries")?.model === "w" && jobRef(u, "choices")?.model === "w" && jobRef(t, "choices")?.model === "c", "the jobs left as Same as Summaries follow it");
  assert(jobRef(withJobDefault(t, "codex", null), "codex")?.model === "c" && ownJobRef(t, "codex")?.model === "w" && ownJobRef(s, "codex") === null, "a job set back to blank follows Summaries again");
  assert(jobRef(withJobDefault(s, "write", r("c")), "write")?.model === "c", "Writing's default is the main model");
  assert(contextFor(s, "write") === 32000 && contextFor(s, "summaries") === 8000 && contextFor(s, "summaries", r("w")) === 32000, "a job's context is its model's own, else the global one");
  assert(parseSettings({ connections: conns, favorites: [{ connectionId: "a", model: "x", context: 5 }] }).favorites[0].context === null, "a context too small is dropped");
  const legacy: any = { ...DEFAULT_SETTINGS, defaults: { main: r("w"), cheap: r("c") } };
  assert(jobRef(legacy, "codex")?.model === "c", "settings with only main and cheap still work");
}
assert(JSON.stringify(importSettingsJson(exportSettingsJson(picks)).favorites) === JSON.stringify(picks.favorites), "per-model settings survive export and import");
assert(!("activeProvider" in messy), "old fields are dropped");
const rt = importSettingsJson(exportSettingsJson({ ...DEFAULT_SETTINGS, contextTokens: 1234 }));
assert(rt.contextTokens === 1234, "export/import round-trip");
try { importSettingsJson('{"x":1}'); assert(false, "bad file"); } catch (e) { assert(/settings file/.test((e as Error).message), "rejects foreign file"); }
server.close();
