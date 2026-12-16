import { deflateSync } from "node:zlib";
import { cardText, fillPlaceholders, pngTextChunks, readCard } from "../../src/lib/sillyTavern.ts";
import { cardRequest, parseCardFacts } from "../../src/lib/ai/cardAi.ts";

const ok = (c: boolean, m: string) => { console.log(c ? "ok  " : "FAIL", m); if (!c) process.exitCode = 1; };

// A minimal PNG (1×1, grey) with text chunks, as SillyTavern writes them.
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]); // the CRC isn't checked
}
function png(texts: [string, string][], itxt: [string, string][] = []): Uint8Array {
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  const idat = deflateSync(Buffer.from([0, 128]));
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      ...texts.map(([k, v]) => chunk("tEXt", Buffer.concat([Buffer.from(k, "latin1"), Buffer.from([0]), Buffer.from(v, "latin1")]))),
      ...itxt.map(([k, v]) => chunk("iTXt", Buffer.concat([Buffer.from(k, "latin1"), Buffer.from([0, 0, 0, 0, 0]), Buffer.from(v, "utf8")]))),
      chunk("IDAT", idat),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), "utf8").toString("base64");

const v2 = {
  spec: "chara_card_v2",
  spec_version: "2.0",
  data: {
    name: "Rowan Ashby",
    description: "{{char}} is a red fox with amber eyes. {{char}} works as a ferryman.",
    personality: "Wry, patient, a little sad.",
    scenario: "{{user}} needs to cross the river.",
    first_mes: "*{{char}} looks up.* Fare's two coins.",
    mes_example: "<START>",
    tags: ["fox", "fantasy"],
    character_book: {
      entries: [
        { keys: ["Grey River", "the river"], content: "A wide, slow river under fog.", enabled: true, name: "The Grey River" },
        { keys: ["Hidden"], content: "Not shown.", enabled: false },
        { keys: ["Toll"], content: "", enabled: true },
        { keys: ["Ferry"], content: "{{char}}'s flat ferry.", enabled: true, comment: "The ferry" },
      ],
    },
  },
};

// PNG with a V2 card
let card = readCard(png([["chara", b64(v2)]]));
ok(card.spec === "v2" && card.name === "Rowan Ashby" && card.tags.join() === "fox,fantasy", "a V2 card is read from a PNG's chara chunk");
ok(card.lore.length === 2 && card.lore[0].name === "The Grey River" && card.lore[0].keys.join("|") === "Grey River|the river" && card.lore[1].name === "The ferry", "lorebook: enabled entries with text, named by name, then comment");
ok(card.firstMessage.startsWith("*{{char}}") && card.scenario.includes("{{user}}"), "the scenario and first message are kept as written");

// V3 wins over V2 in the same PNG
const v3 = { spec: "chara_card_v3", spec_version: "3.0", data: { ...v2.data, name: "Rowan (v3)", nickname: "Ro" } };
card = readCard(png([["chara", b64(v2)], ["ccv3", b64(v3)]]));
ok(card.spec === "v3" && card.name === "Rowan (v3)" && card.nickname === "Ro", "a PNG with both is read from ccv3");

// iTXt (UTF-8) and non-ASCII text
card = readCard(png([], [["chara", b64({ ...v2, data: { ...v2.data, name: "Zoë “Fox”" } })]]));
ok(card.name === "Zoë “Fox”", "an uncompressed iTXt chunk and UTF-8 text are read");
ok(pngTextChunks(png([["Software", "x"]])).get("Software") === "x", "other text chunks are listed too");

// JSON files: V2 and V1
card = readCard(new TextEncoder().encode(JSON.stringify(v2)));
ok(card.name === "Rowan Ashby" && card.lore.length === 2, "a V2 .json is read");
card = readCard(new TextEncoder().encode("﻿" + JSON.stringify({ name: "Old One", description: "Ancient.", personality: "Grim", first_mes: "Hm." })));
ok(card.spec === "v1" && card.name === "Old One" && card.description === "Ancient.", "a V1 .json (with a BOM) is read");

// Not a card
let thrown = "";
try { readCard(png([["Software", "x"]])); } catch (e) { thrown = (e as Error).message; }
ok(/no SillyTavern character card/.test(thrown), "a PNG without a card says so");
try { readCard(new TextEncoder().encode('{"foo":1}')); } catch (e) { thrown = (e as Error).message; }
ok(/isn't a SillyTavern character card/.test(thrown), "JSON without a name says so");

// Placeholders and the card text
ok(fillPlaceholders("{{char}} and {{ user }} and <BOT>", "Ro") === "Ro and the user and Ro", "placeholders are filled in");
card = readCard(png([["chara", b64(v2)]]));
const text = cardText(card);
ok(text.startsWith("Description:\nRowan Ashby is a red fox") && text.includes("Personality:\nWry") && !text.includes("cross the river"), "the card text is the description and personality, without the scenario");

// The AI request and its reply
const req = cardRequest(card);
ok(req.message.includes("The character: Rowan Ashby") && req.message.includes("- Species") && req.message.includes("amber eyes"), "the request names the character, the aspects and the card");
const parsed = parseCardFacts(
  JSON.stringify({
    keywords: ["Ro", "Rowan Ashby", "the ferryman", "ro"],
    facts: [
      { aspect: "Race", form: "", text: "Red fox" },
      { aspect: "eye colour", form: "Fox", text: "Amber" },
      { aspect: "Job", form: "", text: "Ferryman" },
      { aspect: "Personality", form: "Fox", text: "Wry and patient." },
      { aspect: "Personality", form: "", text: "A little sad." },
      { aspect: "Boat skill", form: "", text: "Poles a ferry well" },
      { aspect: "Eyes", form: "", text: "" },
      { aspect: "form", form: "Fox", text: "" },
    ],
  }),
  card,
);
const by = (a: string) => parsed.facts.find((f) => f.aspect === a);
ok(by("Species")?.text === "Red fox" && by("Occupation")?.text === "Ferryman", "aspects are filed under the category list");
ok(by("Eyes")?.form === "Fox", "a per-form aspect keeps its form");
ok(by("Personality")?.form === "" && by("Personality")?.text === "Wry and patient. A little sad.", "an every-form aspect loses its form, and the same aspect is joined");
ok(by("Boat skill")?.newCategory === true && by("Species")?.newCategory === false, "an aspect off the list is marked new");
ok(parsed.facts.length === 5, "empty facts and the form fact are dropped");
ok(parsed.keywords.join("|") === "Ro|the ferryman", "keywords: no full name, no repeats");
