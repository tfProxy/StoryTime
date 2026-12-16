// The character library: the Stories | Characters tabs, a character card with "Add to a story…" (Link), and importing a
// SillyTavern card (a PNG with a V2 card in it; the AI, fake and scripted, splits its text into facts).
import { launch, useMockAi } from "./browser.mjs";
import { startFakeAi } from "../fakeAi.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3111";
const SHOT_DIR = process.env.SHOT_DIR;
let failed = false;
const ok = (c, m) => { console.log(c ? "ok  " : "FAIL", m); if (!c) failed = true; };
const send = async (method, url, body) => (await fetch(BASE + url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined })).json().catch(() => ({}));

// A 1×1 PNG with a "chara" tEXt chunk holding a V2 card (the CRC isn't checked by the reader).
const tiny = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const card = {
  spec: "chara_card_v2",
  data: {
    name: "Juniper Vale",
    description: "{{char}} is a grey wolf with silver eyes who works as a lighthouse keeper.",
    personality: "Quiet and stubborn.",
    scenario: "{{user}} is shipwrecked.",
    first_mes: "*{{char}} holds up a lantern.*",
    character_book: { entries: [{ keys: ["Gull Point"], content: "A rocky headland with a lighthouse.", enabled: true, name: "Gull Point" }] },
  },
};
const text = Buffer.concat([Buffer.from("chara\0", "latin1"), Buffer.from(Buffer.from(JSON.stringify(card)).toString("base64"), "latin1")]);
const len = Buffer.alloc(4);
len.writeUInt32BE(text.length);
const iend = tiny.length - 12;
const cardPng = Buffer.concat([tiny.subarray(0, iend), len, Buffer.from("tEXt"), text, Buffer.alloc(4), tiny.subarray(iend)]);

const fake = await startFakeAi({
  port: 3222,
  delay: 1,
  reply: (body) => {
    const system = body.messages?.find((m) => m.role === "system")?.content ?? "";
    if (system.startsWith("You turn a roleplay character card")) {
      return JSON.stringify({
        keywords: ["June"],
        facts: [
          { aspect: "Species", form: "", text: "Grey wolf" },
          { aspect: "Eyes", form: "", text: "Silver eyes" },
          { aspect: "Occupation", form: "", text: "Lighthouse keeper" },
          { aspect: "Personality", form: "", text: "Quiet and stubborn" },
        ],
      });
    }
    return "?";
  },
});
const mock = await useMockAi(BASE);
const browser = await launch();
const made = [];
try {
  const story = await send("POST", "/api/stories", { title: "Library Tale", premise: "p", chapter: { title: "Root", body: "It began.", choices: [] } });
  const sid = (await send("POST", "/api/shared", { name: "Rowan Ashby", type: "character", aliases: ["Ro"] })).id;
  made.push(sid);
  await send("POST", `/api/shared/${sid}/facts`, { aspect: "Species", text: "Red fox" });
  await send("POST", `/api/shared/${sid}/facts`, { aspect: "Occupation", text: "Ferryman" });

  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => { console.log("PAGEERROR", e.message); failed = true; });
  page.on("dialog", (d) => d.accept());

  // ---- the home page's tabs ----
  await page.goto(`${BASE}/`);
  await page.getByRole("navigation", { name: "Library" }).getByRole("link", { name: "Characters" }).click();
  await page.getByRole("heading", { name: "Character library", level: 1 }).waitFor();
  ok(page.url() === `${BASE}/shared`, "the Characters tab opens the library");
  const rowan = page.locator(".library-card", { hasText: "Rowan Ashby" });
  ok((await rowan.locator(".library-card-blurb").innerText()) === "Red fox · Ferryman", "the card's line is made from its facts");
  ok((await rowan.locator(".library-card-used").innerText()) === "Not in a story yet", "…and says it is in no story");

  // ---- Add to a story… (Link) ----
  await rowan.getByRole("button", { name: "Add to a story…" }).click();
  const form = rowan.getByRole("form", { name: "Add Rowan Ashby to a story" });
  await form.getByLabel("Story", { exact: true }).selectOption({ label: "Library Tale" });
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await rowan.getByRole("status").filter({ hasText: "is in “Library Tale”" }).waitFor();
  const codex = (await send("GET", `/api/chapters/${story.chapter_id}/codex`)).entries;
  ok(codex.some((e) => e.name === "Rowan Ashby" && e.shared_entry_id === sid), "Add links the character into the story's first chapter");
  await page.reload();
  ok((await page.locator(".library-card", { hasText: "Rowan Ashby" }).locator(".library-card-used").innerText()) === "In 1 story", "the card now says it is in one story");
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/library-desktop.png`, fullPage: true });

  // ---- Import a SillyTavern card ----
  await page.getByRole("button", { name: "Import a SillyTavern card…" }).click();
  const panel = page.getByRole("region", { name: "Import a SillyTavern card" });
  await panel.getByLabel("Card file").setInputFiles({ name: "juniper.png", mimeType: "image/png", buffer: cardPng });
  await panel.getByLabel("Species text").waitFor();
  ok((await panel.getByRole("textbox", { name: "Name", exact: true }).inputValue()) === "Juniper Vale", "the card's name fills in");
  ok((await panel.getByRole("textbox", { name: /^Keywords/ }).inputValue()) === "June", "…and the AI's keywords");
  ok((await panel.getByLabel("Occupation text").inputValue()) === "Lighthouse keeper", "the facts the AI read show, ticked");
  await panel.getByLabel("Keep Eyes").uncheck();
  ok(await panel.getByLabel("Import Gull Point").isChecked(), "the lorebook entry is offered, ticked");
  await panel.getByLabel("Type of Gull Point").selectOption("place");
  ok((await panel.getByText("Not imported: the card's scenario and first message").count()) === 1, "the scenario and first message are not imported, and it says so");
  const prompt = fake.requests.find((r) => (r.body.messages ?? []).some((m) => m.role === "system" && m.content.startsWith("You turn a roleplay")));
  ok(prompt && JSON.stringify(prompt.body).includes("Juniper Vale is a grey wolf") && !JSON.stringify(prompt.body).includes("{{char}}"), "the AI is sent the card's text with the placeholders filled in");
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/import-desktop.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "the import panel fits a phone screen");
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/import-phone.png`, fullPage: true });
  await page.setViewportSize({ width: 1200, height: 900 });
  await panel.getByRole("button", { name: "Save to the library" }).click();
  await page.getByRole("heading", { name: "Juniper Vale", level: 1 }).waitFor();
  const juniperId = page.url().split("/").pop();
  made.push(juniperId);
  const juniper = (await send("GET", `/api/shared/${juniperId}`)).entry;
  ok(juniper.facts.map((f) => f.aspect).join() === "Species,Occupation,Personality" && juniper.aliases.join() === "June", "the character is saved with the ticked facts and keywords");
  ok(juniper.content.includes("Juniper Vale is a grey wolf"), "…and the card's original text");
  ok((await page.locator(".library-portrait img.codex-icon").count()) === 1, "the card's picture is its portrait");
  ok((await page.getByText("Original card text").count()) === 1, "the page offers the original card text");
  const all = (await send("GET", "/api/shared")).entries;
  const gull = all.find((e) => e.name === "Gull Point");
  if (gull) made.push(gull.id);
  ok(gull?.type === "place" && gull.aliases.join() === "Gull Point" && gull.facts[0]?.text === "A rocky headland with a lighthouse.", "the lorebook entry is saved as a place");
  await context.close();
} catch (e) {
  console.log("ERROR", e);
  failed = true;
}

await browser.close();
await mock.restore();
await fake.close();
// The ones no story uses (Rowan stays: Library Tale links it).
for (const id of made) await send("DELETE", `/api/shared/${id}`);
if (failed) process.exitCode = 1;
