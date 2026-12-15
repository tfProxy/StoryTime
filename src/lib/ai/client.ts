// LLM client, used from the browser (a page's own requests go from the user's browser straight to the provider) and
// from the StoryTime server (the work queue's Generates and AI runs, in src/lib/worker). The keys are in the settings
// the server keeps, so the server has them; it needs plain `fetch`, which both have.
import { providerInfo, type Protocol, type ProviderKind } from "./providers";
import { defaultRef, favoriteFor, findConnection, jobRef, type AiJob, type Connection, type ModelRef, type ModelUse, type Settings } from "../settingsSchema";
import { freeComfyMemory } from "../comfy/client";
import { startActivity } from "./activity";

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type ChatRequest = {
  system?: string;
  messages: ChatMessage[];
  /** Which default model to use when `model` isn't given: the main one, or the cheaper one for small jobs. */
  role?: "main" | "cheap";
  /** The job the call does, whose default model (Settings › Models) is used before `role`'s. */
  use?: ModelUse;
  /** A specific model to use instead of the default (picked on the writing page). */
  model?: ModelRef | null;
  /** "write" for calls that write chapter text; picks the starred model's thinking setting. Anything else is "other". */
  job?: AiJob;
  /**
   * A call that reads the story and answers in JSON with quotes from it (codex scans, tags, facts), not one that writes:
   * asked for at PRECISE_TEMPERATURE instead of the setting, so a small model copies quotes and follows the format.
   */
  precise?: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Where the call comes from, for the prompt history. A call without one is recorded as "Other". */
  source?: AiSource;
  /** Told what the call is waiting on before the reply starts ("Freeing ComfyUI's memory…", "Waiting for the model…"). */
  onStatus?: (text: string) => void;
  /** Given each piece of the model's reasoning, for models that think before they answer. It is not part of the reply. */
  onThinking?: (piece: string) => void;
  /**
   * Keep this call for good (connection, model, settings, prompt, reply and time taken; see keptRequests.ts), for calls
   * that write chapter text. Told the kept record's id before the request goes out, so the text can point to it.
   */
  onKeep?: (id: string) => void;
};

/** The short, stable label of a call (they are the history's filter list), and what it was made for. */
export type AiSource = { label: string; storyId?: string; chapterId?: string; runId?: string; itemKey?: string };

/** What a helper takes from its caller: the ids. The helper adds its own label (`{ label: "Facts", ...opts.source }`). */
export type AiSourceIds = Omit<AiSource, "label">;

/** What the recorder gets once per call. The connection is its name, never its key. */
export type ChatRecord = {
  at: number;
  ms: number;
  source?: AiSource;
  system?: string;
  messages: ChatMessage[];
  connection: string | null;
  model: string | null;
  role: "main" | "cheap" | null;
  temperature: number | null;
  thinkingOff: boolean;
  reply: string;
  status: "ok" | "failed" | "stopped";
  error?: string;
  /** Set for a call to keep for good (ChatRequest.onKeep), with what the prompt history leaves out. */
  keep?: KeptCallDetails;
};

/** What a kept call adds to its record, so the request can be made again. Never the key. */
export type KeptCallDetails = {
  id: string;
  connectionId: string | null;
  kind: ProviderKind | null;
  baseUrl: string | null;
  job: AiJob | null;
  maxTokens: number | null;
  /** From the start of the call until the first text arrived (null if none did). */
  firstTextMs: number | null;
};
export type ChatRecorder = (record: ChatRecord) => void | Promise<unknown>;

// The recorder lives on globalThis, not in a module variable: Next.js loads this file more than once (the
// instrumentation bundle, the route bundles), and the copy that makes a call must see the recorder whichever copy set it.
const recorderHolder = globalThis as unknown as { __storytimeChatRecorder?: ChatRecorder };
export function setChatRecorder(fn: ChatRecorder | undefined) {
  recorderHolder.__storytimeChatRecorder = fn;
}

function report(record: ChatRecord) {
  try {
    // A recorder that fails, now or later, never changes the call.
    void Promise.resolve(recorderHolder.__storytimeChatRecorder?.(record)).catch(() => {});
  } catch {
    // ignore
  }
}

export class AiError extends Error {}

type Resolved = {
  connectionId: string;
  kind: ProviderKind;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number | null;
  disableThinking: boolean;
  /** Free ComfyUI's memory first (see Connection.freeComfy). */
  freeComfy: boolean;
  /** The connection's name, for the prompt history. */
  connection: string;
};

function checkConnection(c: Connection) {
  const info = providerInfo(c.kind);
  const name = c.name || info.label;
  if (!c.baseUrl.trim()) throw new AiError(`No server URL is set for ${name}. Open Settings.`);
  if (info.needsKey && !c.apiKey.trim()) throw new AiError(`No API key is set for ${name}. Open Settings.`);
  return info;
}

/**
 * The temperature of a `precise` call. Ollama's default of 0.8 made Cydonia-24B paraphrase about half its quotes in
 * codex scans; at 0.2 most were copied. OpenAI and Anthropic are left to the setting: their reasoning models refuse a
 * temperature, and they copy well anyway.
 */
export const PRECISE_TEMPERATURE = 0.2;
const PRECISE_KINDS: ProviderKind[] = ["ollama", "openrouter", "featherless", "nanogpt", "custom"];

function resolve(settings: Settings, req: Pick<ChatRequest, "role" | "use" | "model" | "job" | "precise">): Resolved {
  const ref = req.model ?? (req.use ? jobRef(settings, req.use) : defaultRef(settings, req.role ?? "main"));
  if (!ref || !ref.model.trim()) throw new AiError("No model is chosen. Open Settings and pick a default model.");
  const conn = findConnection(settings, ref.connectionId);
  if (!conn) throw new AiError(`The connection for ${ref.model} has been removed. Pick another model.`);
  const info = checkConnection(conn);
  return {
    connectionId: conn.id,
    kind: conn.kind,
    protocol: info.protocol,
    baseUrl: conn.baseUrl.trim().replace(/\/+$/, ""),
    apiKey: conn.apiKey.trim(),
    model: ref.model.trim(),
    // Claude Code has no temperature to set.
    temperature: info.protocol === "bridge" ? null : req.precise && PRECISE_KINDS.includes(conn.kind) ? PRECISE_TEMPERATURE : settings.temperature,
    // Set per starred model; a model that isn't starred is left to think as it does by default.
    disableThinking: favoriteFor(settings, ref)?.disableThinking[req.job ?? "other"] ?? false,
    freeComfy: conn.freeComfy,
    connection: conn.name || info.label,
  };
}

function headers(r: Pick<Resolved, "protocol" | "apiKey">): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  // On the server, name ourselves: Featherless answers Node's default User-Agent ("node") with "404 Gone." on
  // its model list. Browsers set their own and a page can't change it.
  if (typeof window === "undefined") h["User-Agent"] = "StoryTime";
  if (r.protocol === "anthropic") {
    h["x-api-key"] = r.apiKey;
    h["anthropic-version"] = "2023-06-01";
    // Required by Anthropic for calls made straight from a browser.
    h["anthropic-dangerous-direct-browser-access"] = "true";
  } else if (r.apiKey) {
    h["Authorization"] = `Bearer ${r.apiKey}`;
  }
  return h;
}

// Waits before each retry of a busy provider (about a minute and a half in all). A Retry-After header from the
// provider is used instead, up to a minute.
const BUSY_WAITS_MS = [5_000, 10_000, 20_000, 30_000, 30_000];
// Busy or rate-limited: Featherless says "<model> is temporarily at capacity" when a model's servers are full,
// Anthropic answers 529 when overloaded.
const BUSY_STATUSES = new Set([429, 502, 503, 529]);

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((done, fail) => {
    if (signal?.aborted) return fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      done();
    }, ms);
    const stop = () => {
      clearTimeout(t);
      fail(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

async function send(url: string, init: RequestInit, hint: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") throw e;
      // fetch only throws a bare TypeError for network failures and blocked CORS requests.
      throw new AiError(`Couldn't reach ${url}. ${hint}`);
    }
    if (res.ok) return res;
    let detail = "";
    try {
      const text = await res.text();
      try {
        const j = JSON.parse(text);
        detail = j?.error?.message ?? j?.error ?? j?.message ?? text;
      } catch {
        detail = text;
      }
    } catch {
      // ignore
    }
    const busy = BUSY_STATUSES.has(res.status) || /at capacity|overloaded/i.test(String(detail));
    if (busy && attempt < BUSY_WAITS_MS.length) {
      const after = Number(res.headers.get("retry-after"));
      const ms = Number.isFinite(after) && after >= 0 && res.headers.has("retry-after") ? Math.min(after * 1000, 60_000) : BUSY_WAITS_MS[attempt];
      await wait(ms, init.signal);
      continue;
    }
    throw new AiError(`${res.status} ${res.statusText}${detail ? `: ${String(detail).slice(0, 300)}` : ""}`);
  }
}

/** Yields the `data:` payloads of a server-sent-events response. */
async function* sseData(res: Response): AsyncGenerator<string> {
  if (!res.body) throw new AiError("The server returned no response body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.search(/\r?\n\r?\n/)) !== -1) {
        const event = buf.slice(0, idx);
        buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
        for (const line of event.split(/\r?\n/)) {
          if (line.startsWith("data:")) yield line.slice(5).trim();
        }
      }
    }
    for (const line of buf.split(/\r?\n/)) {
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  } finally {
    reader.releaseLock();
  }
}

const BRIDGE_HINT = "Is the Claude Code bridge running there (node scripts/claude-bridge.mjs)?";

/**
 * A request to the Claude Code bridge (scripts/claude-bridge.mjs) of a "Claude Code" connection: `check` or `chat`.
 * The server asks the bridge itself. A page asks through StoryTime's server (src/app/api/ai/claude-code), because the
 * bridge usually listens only on the machine StoryTime runs on, where a phone's browser can't reach it.
 */
export async function askBridge(
  conn: { baseUrl: string; apiKey: string },
  what: "check" | "chat",
  body?: unknown,
  signal?: AbortSignal | null,
): Promise<Response> {
  const base = conn.baseUrl.trim().replace(/\/+$/, "");
  const key = conn.apiKey.trim();
  if (typeof window !== "undefined") {
    return send(
      "/api/ai/claude-code",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baseUrl: base, apiKey: key, what, body }), signal },
      "The StoryTime server did not answer.",
    );
  }
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["Authorization"] = `Bearer ${key}`;
  return send(`${base}/${what}`, what === "check" ? { headers, signal } : { method: "POST", headers, body: JSON.stringify(body), signal }, BRIDGE_HINT);
}

/** Yields the values of a response that is one JSON value per line. */
async function* jsonLines(res: Response): AsyncGenerator<unknown> {
  if (!res.body) throw new AiError("The server returned no response body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const parse = function* (lines: string[]) {
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        yield JSON.parse(line) as unknown;
      } catch {
        // Not a whole line of JSON: skipped.
      }
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      yield* parse(lines);
    }
    yield* parse([buf]);
  } finally {
    reader.releaseLock();
  }
}

const CORS_HINT =
  "The server may be down, the URL may be wrong, or it may not allow requests from this site (CORS). For Ollama, set OLLAMA_ORIGINS and restart it.";

/** A random v4 UUID. Browsers only have crypto.randomUUID on https or localhost pages; the NAS is often plain http. */
function newUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Streams the model's reply as text chunks, and reports the call to the recorder (once, when it ends). */
export async function* streamChat(settings: Settings, req: ChatRequest): AsyncGenerator<string> {
  const record: ChatRecord = {
    at: Date.now(),
    ms: 0,
    source: req.source,
    system: req.system,
    messages: req.messages,
    connection: null,
    model: req.model?.model ?? null,
    role: req.role ?? null,
    temperature: null,
    thinkingOff: false,
    reply: "",
    // Still "stopped" if the consumer stops reading early (the generator is returned from inside the loop below).
    status: "stopped",
  };
  // What the call is doing, for this tab's activity line (src/lib/ai/activity.ts); the caller's own hooks still run.
  const activity = startActivity(req.source?.label ?? "AI");
  const tracked: ChatRequest = {
    ...req,
    onStatus: (text) => { activity.status(text); req.onStatus?.(text); },
    onThinking: (piece) => { activity.thinking(piece); req.onThinking?.(piece); },
  };
  if (req.onKeep) {
    record.keep = { id: newUuid(), connectionId: null, kind: null, baseUrl: null, job: req.job ?? null, maxTokens: req.maxTokens ?? null, firstTextMs: null };
    req.onKeep(record.keep.id);
  }
  try {
    const r = resolve(settings, req);
    Object.assign(record, { connection: r.connection, model: r.model, temperature: r.temperature, thinkingOff: r.disableThinking });
    if (record.keep) Object.assign(record.keep, { connectionId: r.connectionId, kind: r.kind, baseUrl: r.baseUrl });
    for await (const piece of streamReply(settings, tracked, r)) {
      activity.text();
      if (record.keep && record.keep.firstTextMs === null) record.keep.firstTextMs = Date.now() - record.at;
      record.reply += piece;
      yield piece;
    }
    record.status = "ok";
  } catch (e) {
    const aborted = (e instanceof DOMException || e instanceof Error) && e.name === "AbortError";
    record.status = aborted ? "stopped" : "failed";
    if (!aborted) record.error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    activity.end();
    record.ms = Date.now() - record.at;
    report(record);
  }
}

async function* streamReply(settings: Settings, req: ChatRequest, r: Resolved): AsyncGenerator<string> {
  // A model sharing the graphics card with ComfyUI gets the memory first, when the connection asks for it.
  if (r.freeComfy && settings.comfy.url.trim()) {
    req.onStatus?.("Freeing ComfyUI’s memory…");
    await freeComfyMemory(settings.comfy.url);
  }
  req.onStatus?.("Waiting for the model…");

  if (r.protocol === "bridge") {
    // (Claude Code takes no temperature and no limit on the reply's length, so neither is passed on.)
    const body = { model: r.model, system: req.system, messages: req.messages, disableThinking: r.disableThinking };
    const res = await askBridge(r, "chat", body, req.signal);
    for await (const piece of jsonLines(res)) {
      const { text, thinking, error } = piece as { text?: string; thinking?: string; error?: string };
      if (error) throw new AiError(error);
      if (thinking) req.onThinking?.(thinking);
      if (text) yield text;
    }
    return;
  }

  // A short call's `maxTokens` is meant for the answer, but a thinking model spends the same allowance on its reasoning
  // and can be stopped before it writes a word (Suggest choices asks for 400). Such a call is asked once more with room
  // to think; if the model still gives no answer, the call fails and says why, rather than answering with nothing.
  for (let attempt = 0; ; attempt++) {
    const turn: Turn = { thought: false, answered: false, cut: false };
    const limit = attempt === 0 ? req.maxTokens : undefined;
    const pieces = r.protocol === "anthropic" ? anthropicReply(req, r, limit, turn) : openAiReply(req, r, limit, turn);
    for await (const piece of pieces) {
      turn.answered = true;
      yield piece;
    }
    if (!turn.cut || !turn.thought || turn.answered) return;
    if (limit === undefined) throw new AiError(THOUGHT_WITHOUT_ANSWER);
    req.onStatus?.("The model ran out of room while thinking. Asking again with more…");
  }
}

const THOUGHT_WITHOUT_ANSWER =
  "The model spent its whole reply thinking and gave no answer. Turn its thinking off for this job (Settings › Models, on its star) or pick another model.";
/** Room for Anthropic's reasoning on the second try (its API needs a limit; the others are asked with none). */
const THINKING_ROOM = 16_000;

/** What one try at a reply did: whether the model thought, wrote any answer, and was stopped by the length limit. */
type Turn = { thought: boolean; answered: boolean; cut: boolean };

async function* anthropicReply(req: ChatRequest, r: Resolved, limit: number | undefined, turn: Turn): AsyncGenerator<string> {
  const body: Record<string, unknown> = {
    model: r.model,
    // Anthropic needs a limit: the call's own, else 4096; the second try (`limit` undefined) adds room to think.
    max_tokens: limit ?? (req.maxTokens === undefined ? 4096 : req.maxTokens + THINKING_ROOM),
    stream: true,
    messages: req.messages,
  };
  if (req.system) body.system = req.system;
  if (r.disableThinking) body.thinking = { type: "disabled" };
  if (r.temperature !== null) body.temperature = r.temperature;
  const res = await send(
    `${r.baseUrl}/messages`,
    { method: "POST", headers: headers(r), body: JSON.stringify(body), signal: req.signal },
    CORS_HINT,
  );
  for await (const data of sseData(res)) {
    let evt: { type?: string; delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string }; error?: { message?: string } };
    try {
      evt = JSON.parse(data);
    } catch {
      continue;
    }
    if (evt.type === "error") throw new AiError(evt.error?.message ?? "The model returned an error");
    if (evt.type === "content_block_delta" && evt.delta?.type === "thinking_delta" && evt.delta.thinking) {
      turn.thought = true;
      req.onThinking?.(evt.delta.thinking);
    }
    if (evt.type === "content_block_delta" && evt.delta?.type === "text_delta" && evt.delta.text) {
      yield evt.delta.text;
    }
    if (evt.type === "message_delta" && evt.delta?.stop_reason === "max_tokens") turn.cut = true;
  }
}

async function* openAiReply(req: ChatRequest, r: Resolved, limit: number | undefined, turn: Turn): AsyncGenerator<string> {
  const messages = req.system ? [{ role: "system", content: req.system }, ...req.messages] : req.messages;
  const body: Record<string, unknown> = { model: r.model, stream: true, messages };
  if (r.temperature !== null) body.temperature = r.temperature;
  if (r.disableThinking) {
    // OpenRouter takes its own reasoning object; OpenAI and most others take reasoning_effort.
    if (r.kind === "openrouter") body.reasoning = { effort: "none" };
    else body.reasoning_effort = "none";
  }
  if (limit !== undefined) body.max_tokens = limit;
  const res = await send(
    `${r.baseUrl}/chat/completions`,
    { method: "POST", headers: headers(r), body: JSON.stringify(body), signal: req.signal },
    CORS_HINT,
  );
  const think = (t: string) => {
    turn.thought = true;
    req.onThinking?.(t);
  };
  // Reasoning comes as its own field (`reasoning_content` from llama.cpp, vLLM, LM Studio and DeepSeek; `reasoning`
  // from OpenRouter and Ollama), or, from a server that does not separate it, as a <think> block opening the reply.
  const split = thinkSplitter(think);
  for await (const data of sseData(res)) {
    if (data === "[DONE]") break;
    let evt: {
      choices?: { delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null }; finish_reason?: string | null }[];
      error?: { message?: string };
    };
    try {
      evt = JSON.parse(data);
    } catch {
      continue;
    }
    if (evt.error) throw new AiError(evt.error.message ?? "The model returned an error");
    if (evt.choices?.[0]?.finish_reason === "length") turn.cut = true;
    const delta = evt.choices?.[0]?.delta;
    const reasoning = delta?.reasoning_content ?? delta?.reasoning;
    if (typeof reasoning === "string" && reasoning) think(reasoning);
    const piece = delta?.content;
    if (piece) {
      const out = split.push(piece);
      if (out) yield out;
    }
  }
  const rest = split.end();
  if (rest) yield rest;
}

const OPEN_THINK = "<think>";
const CLOSE_THINK = "</think>";

/**
 * Takes a <think>…</think> block off the start of a streamed reply and hands it to `onThinking`. `push` answers the
 * reply text that can be given out now; `end` answers what was held back. A reply that does not open with <think> is
 * passed through unchanged (only its first few characters are held until that is clear).
 */
export function thinkSplitter(onThinking: (text: string) => void) {
  let mode: "start" | "think" | "reply" = "start";
  let held = "";
  return {
    push(piece: string): string {
      if (mode === "reply") return piece;
      held += piece;
      if (mode === "start") {
        const lead = held.trimStart();
        if (lead.length < OPEN_THINK.length && OPEN_THINK.startsWith(lead)) return "";
        if (!lead.startsWith(OPEN_THINK)) {
          mode = "reply";
          const out = held;
          held = "";
          return out;
        }
        mode = "think";
        held = lead.slice(OPEN_THINK.length);
      }
      const end = held.indexOf(CLOSE_THINK);
      if (end < 0) {
        // Keep back an ending that could be the start of </think>.
        let keep = 0;
        for (let n = Math.min(CLOSE_THINK.length - 1, held.length); n > 0; n--) {
          if (CLOSE_THINK.startsWith(held.slice(-n))) {
            keep = n;
            break;
          }
        }
        if (held.length > keep) onThinking(held.slice(0, held.length - keep));
        held = held.slice(held.length - keep);
        return "";
      }
      if (end > 0) onThinking(held.slice(0, end));
      mode = "reply";
      const out = held.slice(end + CLOSE_THINK.length).replace(/^\s+/, "");
      held = "";
      return out;
    },
    end(): string {
      const out = held;
      held = "";
      if (mode === "think") {
        if (out) onThinking(out);
        return "";
      }
      return out;
    },
  };
}

/** Convenience: collect a whole reply, optionally reporting progress. */
export async function completeChat(
  settings: Settings,
  req: ChatRequest,
  onText?: (soFar: string) => void,
): Promise<string> {
  let out = "";
  for await (const piece of streamChat(settings, req)) {
    out += piece;
    onText?.(out);
  }
  return out;
}

/** Lists model ids on a connection; doubles as a connection test. */
export async function listModels(conn: Connection): Promise<string[]> {
  const info = providerInfo(conn.kind);
  if (!conn.baseUrl.trim()) throw new AiError("Enter a server URL first");
  if (info.protocol === "bridge") {
    // The bridge asks Claude Code for one word first, so this also says whether it is installed and signed in.
    const res = await askBridge(conn, "check");
    const found = (await res.json()) as { ok?: boolean; models?: string[]; error?: string };
    if (!found.ok) throw new AiError(found.error ?? "The Claude Code bridge did not answer.");
    return [...(found.models ?? [])].sort();
  }
  if (info.needsKey && !conn.apiKey.trim()) throw new AiError("Enter an API key first");
  const base = conn.baseUrl.trim().replace(/\/+$/, "");
  const res = await send(
    info.protocol === "anthropic" ? `${base}/models?limit=1000` : `${base}/models`,
    { headers: headers({ protocol: info.protocol, apiKey: conn.apiKey.trim() }) },
    CORS_HINT,
  );
  const json = (await res.json()) as { data?: { id: string }[]; models?: { name: string }[] };
  const ids = json.data?.map((m) => m.id) ?? json.models?.map((m) => m.name) ?? [];
  return ids.sort();
}
