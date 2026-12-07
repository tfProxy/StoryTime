#!/usr/bin/env node
// The Claude Code bridge: a small web server, run apart from StoryTime, that answers StoryTime's AI calls by running
// the `claude` command (Claude Code's non-interactive mode, `claude -p`). Claude Code is signed in to the owner's
// Claude subscription, so the calls use the subscription instead of an API key. For the owner's own use only.
//
//   node scripts/claude-bridge.mjs [--port 3789] [--host 127.0.0.1]
//
// It needs Node 22 or newer and Claude Code installed and signed in for the user who runs it (or the token from
// `claude setup-token` in CLAUDE_CODE_OAUTH_TOKEN). In StoryTime: Settings › add a "Claude Code" connection with
// this server's address. It has no dependencies, so the file can be copied and run on its own.
//
// Environment:
//   CLAUDE_BRIDGE_PORT, CLAUDE_BRIDGE_HOST   the same as --port and --host
//   CLAUDE_BRIDGE_TOKEN     a password StoryTime must send (the connection's "API key"). Set one whenever the host
//                           is not 127.0.0.1: anyone who can reach the port can use the subscription.
//   CLAUDE_BRIDGE_COMMAND   the command to run instead of `claude`: a path, or a JSON list of the command and its
//                           first arguments (the tests use that for a stand-in)
//
// What it serves (StoryTime's side is src/app/api/ai/claude-code):
//   GET  /check   { ok: true, version, models } once Claude Code has answered a one-word test, else { ok: false, error }
//   POST /chat    { model?, system?, messages: [{ role, content }], disableThinking? } -> lines of JSON:
//                 {"text": "..."} and {"thinking": "..."} as they are written, {"error": "..."} if it fails
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

export const DEFAULT_PORT = 3789;

/** The names Claude Code takes for the newest model of each family. A full model name can be typed in Settings too. */
export const MODELS = ["fable", "haiku", "opus", "sonnet"];

export class BridgeError extends Error {}

// The model name is the only part of the command line that comes from a request; on Windows the command goes through
// the shell (see `start`), so it is held to the characters model names use.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\-\[\]]*$/;

// With no system prompt of the caller's, Claude Code would use its own (a coding agent's), which is wrong here.
const PLAIN_SYSTEM = "You are a helpful assistant.";

const NOT_INSTALLED =
  "Claude Code isn't installed where the bridge runs (the `claude` command was not found). Install it there, or set CLAUDE_BRIDGE_COMMAND to its path.";

/** `claude` from the PATH, or what `set` says: a path, or a JSON list of the command and its first arguments. */
function commandFrom(set) {
  const value = set?.trim();
  if (!value) return { cmd: "claude", first: [] };
  if (value.startsWith("[")) {
    try {
      const list = JSON.parse(value);
      if (Array.isArray(list) && list.length && list.every((x) => typeof x === "string")) return { cmd: list[0], first: list.slice(1) };
    } catch {
      // Not a list after all: a path.
    }
  }
  return { cmd: value, first: [] };
}

/** An empty folder to run in, so Claude Code finds no project files (CLAUDE.md, settings) to read. */
function workDir() {
  const dir = path.join(os.tmpdir(), "storytime-claude-bridge");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function start(command, args, cwd, extraEnv = {}) {
  const { cmd, first } = commandFrom(command ?? process.env.CLAUDE_BRIDGE_COMMAND);
  const env = { ...process.env, ...extraEnv };
  // With an API key in the environment Claude Code bills the key instead of using the subscription.
  delete env.ANTHROPIC_API_KEY;
  // On Windows an npm-installed `claude` is a .cmd file, which only starts through the shell. Every argument is a
  // fixed word, a checked model name or a file name made here, so none needs quoting.
  const shell = process.platform === "win32" && !/\.exe$/i.test(cmd);
  return spawn(cmd, [...first, ...args], { cwd, env, shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
}

function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    // Through the shell, `kill` would stop cmd.exe and leave Claude Code running.
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
  } else {
    child.kill();
  }
}

/** One prompt for `claude -p`, which takes a single message: the message itself, or the conversation written out. */
export function promptFor(messages) {
  if (messages.length === 1 && messages[0].role === "user") {
    const only = messages[0].content;
    // Claude Code reads a prompt that starts with "/" as one of its own commands ("/help"), not as text for the model.
    return only.trimStart().startsWith("/") ? `The message:\n${only}` : only;
  }
  const turns = messages.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join("\n\n");
  return `The conversation so far, in order. Write the assistant's next reply, and only that.\n\n${turns}`;
}

const tail = (s) => s.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 400);

function failure(code, stderr) {
  if (code === 127 || /is not recognized|command not found|not found/i.test(stderr)) return new BridgeError(NOT_INSTALLED);
  const said = tail(stderr);
  return new BridgeError(`Claude Code stopped with an error${said ? `: ${said}` : ` (exit code ${code}).`}`);
}

/** Sign-in failures get the two ways to sign in added, since Claude Code's own advice (/login) is for a terminal. */
function explain(message) {
  if (!/log ?in|api key|authenticat|oauth|credential/i.test(message)) return message;
  return `${message} (Claude Code is not signed in where the bridge runs: run \`claude\` there once and sign in, or run \`claude setup-token\` and give the token to the bridge as CLAUDE_CODE_OAUTH_TOKEN.)`;
}

const aborted = () => Object.assign(new Error("Aborted"), { name: "AbortError" });

/**
 * Asks Claude Code and yields the reply as it is written: `{ text }` pieces, and `{ thinking }` for the model's
 * reasoning. `req` is { model?, system?, messages, disableThinking?, signal?, command? }. Throws a BridgeError with a
 * sentence for the owner, or an AbortError when `signal` stopped it.
 */
export async function* runClaude(req) {
  const model = req.model?.trim();
  if (model && !MODEL_NAME.test(model)) throw new BridgeError(`“${model}” is not a model name Claude Code takes.`);
  if (req.signal?.aborted) throw aborted();

  const cwd = workDir();
  // The system prompt goes in a file and the prompt through stdin: both can be far longer than a command line allows.
  const systemFile = `system-${crypto.randomUUID()}.txt`;
  fs.writeFileSync(path.join(cwd, systemFile), req.system?.trim() ? req.system : PLAIN_SYSTEM);
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--system-prompt-file", systemFile,
    // No tools, no saved session, and none of the owner's own Claude Code setup: it only writes text here.
    "--tools", "",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--setting-sources", "",
    "--disable-slash-commands",
    ...(model ? ["--model", model] : []),
  ];
  const child = start(req.command, args, cwd, req.disableThinking ? { MAX_THINKING_TOKENS: "0" } : {});
  let stderr = "";
  let startError = null;
  const ended = new Promise((done) => {
    child.on("error", (e) => { startError = e; done(null); });
    child.on("close", (code) => done(code));
  });
  child.stderr.on("data", (d) => { stderr = (stderr + String(d)).slice(-4000); });
  // A command that never started has no stdin to take the prompt; the "error" event above says why.
  child.stdin.on("error", () => {});
  child.stdin.end(promptFor(req.messages));
  const onAbort = () => stop(child);
  req.signal?.addEventListener("abort", onAbort, { once: true });

  let result = null;
  let wrote = false;
  try {
    for await (const line of readline.createInterface({ input: child.stdout })) {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg?.type === "result") result = msg;
      const delta = msg?.type === "stream_event" && msg.event?.type === "content_block_delta" ? msg.event.delta : undefined;
      if (delta?.type === "text_delta" && delta.text) {
        wrote = true;
        yield { text: delta.text };
      } else if (delta?.type === "thinking_delta" && delta.thinking) yield { thinking: delta.thinking };
    }
    const code = await ended;
    if (req.signal?.aborted) throw aborted();
    if (startError) throw new BridgeError(startError.code === "ENOENT" ? NOT_INSTALLED : `Claude Code could not be started: ${startError.message}`);
    // Claude Code reports a refused model, a missing sign-in or a used-up limit as the result's text.
    if (result?.is_error) throw new BridgeError(explain(typeof result.result === "string" && result.result ? result.result : "Claude Code reported an error."));
    if (code !== 0 || !result) throw failure(code, stderr);
    // A reply that did not come in pieces is in the result, whole.
    if (!wrote && typeof result.result === "string" && result.result) yield { text: result.result };
  } finally {
    req.signal?.removeEventListener("abort", onAbort);
    // Also when the reader stopped early.
    stop(child);
    fs.rm(path.join(cwd, systemFile), { force: true }, () => {});
  }
}

/** Claude Code's version where the bridge runs ("2.1.3 (Claude Code)"), or a BridgeError saying it isn't there. */
export async function claudeVersion(command) {
  const child = start(command, ["--version"], workDir());
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => { out += String(d); });
  child.stderr.on("data", (d) => { err += String(d); });
  const timer = setTimeout(() => stop(child), 20_000);
  try {
    const code = await new Promise((done, fail) => {
      child.on("error", (e) => fail(new BridgeError(e.code === "ENOENT" ? NOT_INSTALLED : `Claude Code could not be started: ${e.message}`)));
      child.on("close", done);
    });
    if (code !== 0 || !out.trim()) throw failure(code, err);
    return out.trim().split(/\r?\n/)[0];
  } finally {
    clearTimeout(timer);
  }
}

const message = (e) => (e instanceof Error ? e.message : String(e));

function validChat(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.messages) || body.messages.length === 0) return false;
  if (!body.messages.every((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")) return false;
  return (body.model === undefined || typeof body.model === "string") && (body.system === undefined || typeof body.system === "string");
}

async function readBody(req) {
  let data = "";
  for await (const chunk of req) data += chunk;
  return JSON.parse(data);
}

/**
 * Starts the bridge and answers `{ url, port, close }`. `token`: the password requests must carry
 * (`Authorization: Bearer <token>`), or none. `command`: see CLAUDE_BRIDGE_COMMAND.
 */
export async function startBridge({ port = DEFAULT_PORT, host = "127.0.0.1", token = "", command } = {}) {
  const json = (res, status, data) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
  };
  const allowed = (req) => {
    if (!token) return true;
    const given = Buffer.from(req.headers.authorization ?? "");
    const wanted = Buffer.from(`Bearer ${token}`);
    return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
  };
  const server = http.createServer(async (req, res) => {
    const route = `${req.method} ${(req.url ?? "").split("?")[0].replace(/\/+$/, "")}`;
    if (route !== "GET /check" && route !== "POST /chat") return json(res, 404, { error: "This is StoryTime's Claude Code bridge: GET /check or POST /chat." });
    if (!allowed(req)) return json(res, 401, { error: "The bridge wants its password: put the bridge's CLAUDE_BRIDGE_TOKEN in the connection's API key." });
    // Stops Claude Code when the caller goes away (Stop in StoryTime).
    const gone = new AbortController();
    res.on("close", () => { if (!res.writableEnded) gone.abort(); });

    if (route === "GET /check") {
      try {
        const version = await claudeVersion(command);
        let reply = "";
        for await (const piece of runClaude({ messages: [{ role: "user", content: "Reply with the word OK." }], signal: gone.signal, command })) {
          if (piece.text) reply += piece.text;
        }
        if (!reply.trim()) throw new BridgeError("Claude Code started but gave no reply.");
        return json(res, 200, { ok: true, version, models: MODELS });
      } catch (e) {
        return json(res, 200, { ok: false, error: message(e) });
      }
    }

    let body;
    try {
      body = await readBody(req);
    } catch {
      body = null;
    }
    if (!validChat(body)) return json(res, 400, { error: "Give { messages: [{ role, content }], model?, system?, disableThinking? }" });
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
    try {
      for await (const piece of runClaude({ model: body.model, system: body.system, messages: body.messages, disableThinking: body.disableThinking === true, signal: gone.signal, command })) {
        res.write(`${JSON.stringify(piece)}\n`);
      }
    } catch (e) {
      if (!gone.signal.aborted) res.write(`${JSON.stringify({ error: message(e) })}\n`);
    }
    res.end();
  });
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, host, done);
  });
  const at = server.address();
  const listening = typeof at === "object" && at ? at.port : port;
  return {
    port: listening,
    url: `http://${host.includes(":") ? `[${host}]` : host}:${listening}`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}

// Run as a command (not imported by a test).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  const port = Number(arg("--port") ?? process.env.CLAUDE_BRIDGE_PORT ?? DEFAULT_PORT);
  const host = arg("--host") ?? process.env.CLAUDE_BRIDGE_HOST ?? "127.0.0.1";
  const token = process.env.CLAUDE_BRIDGE_TOKEN ?? "";
  const local = host === "127.0.0.1" || host === "localhost" || host === "::1";
  try {
    const bridge = await startBridge({ port, host, token });
    console.log(`Claude Code bridge listening on ${bridge.url}${token ? " (password set)" : ""}`);
    if (!local && !token) console.log("Warning: no CLAUDE_BRIDGE_TOKEN is set, so anyone who can reach this port can use your Claude subscription.");
    claudeVersion().then(
      (v) => console.log(`Found Claude Code ${v}. In StoryTime's Settings, add a "Claude Code" connection with this address and press Test connection.`),
      (e) => console.log(message(e)),
    );
  } catch (e) {
    console.error(`The bridge could not start: ${message(e)}`);
    process.exit(1);
  }
}
