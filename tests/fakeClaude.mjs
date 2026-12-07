#!/usr/bin/env node
// A stand-in for the `claude` command (Claude Code) in tests: STORYTIME_CLAUDE='["node","tests/fakeClaude.mjs"]'.
// It takes the arguments StoryTime passes (src/lib/ai/claudeCode.ts) and writes what `claude -p --output-format
// stream-json --include-partial-messages` writes: lines of JSON, the reply in pieces, then a result.
//   --version            prints a version
//   --model bad-model    fails the way Claude Code does for a model it does not know (an error result, exit 1)
//   --model signed-out   fails the way it does when not signed in
//   --model slow         starts the reply, then waits a minute (for stopping it)
//   --model whole        gives the reply only in the result, not in pieces
// Otherwise the reply is `[<model>] <system prompt> | <prompt>`, after a piece of thinking.
import fs from "node:fs";

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const delta = (d) => say({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: d } });

if (args.includes("--version")) {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
if (!args.includes("-p") || arg("--output-format") !== "stream-json") {
  console.error("fakeClaude: expected -p --output-format stream-json");
  process.exit(2);
}

let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
const model = arg("--model") ?? "default";
const system = fs.readFileSync(arg("--system-prompt-file"), "utf8");

say({ type: "system", subtype: "init", model, tools: [] });
console.log("a line that is not JSON");
if (model === "bad-model" || model === "signed-out") {
  const result = model === "bad-model" ? `There's an issue with the selected model (${model}). It may not exist or you may not have access to it.` : "Not logged in · Please run /login";
  say({ type: "assistant", message: { content: [{ type: "text", text: result }] } });
  say({ type: "result", subtype: "success", is_error: true, result });
  process.exit(1);
}
const reply = `[${model}${process.env.MAX_THINKING_TOKENS === "0" ? ", no thinking" : ""}] ${system} | ${prompt}`;
if (model === "whole") {
  say({ type: "result", subtype: "success", is_error: false, result: reply });
  process.exit(0);
}
delta({ type: "thinking_delta", thinking: "Thinking it over." });
const half = Math.ceil(reply.length / 2);
delta({ type: "text_delta", text: reply.slice(0, half) });
if (model === "slow") await new Promise((r) => setTimeout(r, 60_000));
delta({ type: "text_delta", text: reply.slice(half) });
say({ type: "assistant", message: { content: [{ type: "text", text: reply }] } });
say({ type: "result", subtype: "success", is_error: false, result: reply });
