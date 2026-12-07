// Settings: a "Claude Code" connection is added, tested against the bridge (scripts/claude-bridge.mjs, started here
// with the stand-in command tests/fakeClaude.mjs) and its models put in use. The page asks through StoryTime's server.
import path from "node:path";
import { launch } from "./browser.mjs";
import { startBridge } from "../../scripts/claude-bridge.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3111";
let failed = false;
const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) failed = true; };
const json = async (method, url, body) =>
  (await fetch(BASE + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
const settingsNow = async () => (await json("GET", "/api/settings")).settings;
const until = async (fn, what) => {
  for (let i = 0; i < 100; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); }
  ok(false, `timed out waiting for ${what}`);
  return false;
};

const bridge = await startBridge({ port: 3590, token: "pw", command: JSON.stringify([process.execPath, path.join(import.meta.dirname, "..", "fakeClaude.mjs")]) });
const settingsBefore = await settingsNow();
await json("PUT", "/api/settings", {});
const browser = await launch();
try {
  const page = await (await browser.newContext()).newPage();
  page.on("pageerror", (e) => { console.log("PAGEERROR", e.message); failed = true; });
  page.on("dialog", (d) => d.accept());

  await page.goto(`${BASE}/settings`);
  await page.getByLabel("Kind of connection").selectOption({ label: "Claude Code (your subscription)" });
  await page.getByRole("button", { name: "Add connection" }).click();
  const card = page.locator("fieldset.connection").nth(0);
  ok((await card.getByLabel("Server URL").inputValue()) === "http://localhost:3789", "a Claude Code connection starts with the bridge's usual address");
  ok(await card.getByText(/Claude Code bridge, a small program you run/).isVisible(), "…and says what the bridge is");

  await card.getByLabel("Server URL").fill("http://localhost:1");
  await card.getByRole("button", { name: "Test connection" }).click();
  await card.getByText(/Couldn't reach http:\/\/localhost:1\/check\. Is the Claude Code bridge running there/).waitFor();
  ok(true, "Test connection says when no bridge is running at the address");

  await card.getByLabel("Server URL").fill(bridge.url);
  await card.getByRole("button", { name: "Test connection" }).click();
  await card.getByText(/The bridge wants its password/).waitFor();
  ok(true, "…and when the bridge wants a password");

  await card.getByLabel("API key").fill("pw");
  await card.getByRole("button", { name: "Test connection" }).click();
  await card.getByText("Connected. 4 models available").waitFor();
  ok(true, "with the password, Test connection reaches Claude Code through the bridge and lists its models");
  await card.getByRole("button", { name: "Test from server" }).click();
  await card.getByText(/The server reached it\. 4 models available/).waitFor();
  ok(true, "Test from server does too");

  await card.getByRole("button", { name: "Use sonnet" }).click();
  await until(async () => (await settingsNow())?.defaults.main?.model === "sonnet", "sonnet to become the default model");
  const s = await settingsNow();
  ok(s.connections[0].kind === "claudecode" && s.connections[0].baseUrl === bridge.url && s.defaults.main.connectionId === s.connections[0].id, "a model put in use is saved on the Claude Code connection");
} finally {
  await browser.close();
  await json("PUT", "/api/settings", settingsBefore ?? {});
  await bridge.close();
}
process.exit(failed ? 1 : 0);
