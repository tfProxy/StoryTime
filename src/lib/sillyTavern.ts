// Pure code, for the browser and the server: reads a SillyTavern character card (the "Import" button on the character
// library). A card is JSON (spec V1, "chara_card_v2" or "chara_card_v3"), either as a .json file or inside a PNG as a
// tEXt (or uncompressed iTXt) chunk: keyword "chara" holds V1/V2 JSON and "ccv3" V3 JSON, each base64 of UTF-8 text.
// A PNG with both is read from "ccv3". Fields this app has no use for (example dialogue, system prompt, extensions)
// are left out.

export type CardLoreEntry = { name: string; keys: string[]; content: string };

export type SillyTavernCard = {
  spec: "v1" | "v2" | "v3";
  name: string;
  nickname: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  creatorNotes: string;
  tags: string[];
  /** The card's lorebook ("character_book"), its enabled entries with any text. */
  lore: CardLoreEntry[];
};

const str = (v: unknown) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim() : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** The card in a parsed JSON value, or null when it isn't one (no name). */
export function cardFromJson(raw: unknown): SillyTavernCard | null {
  if (!raw || typeof raw !== "object") return null;
  const top = raw as Record<string, unknown>;
  const spec = top.spec === "chara_card_v3" ? "v3" : top.spec === "chara_card_v2" ? "v2" : "v1";
  // V2 and V3 keep everything under `data`; V1 has it at the top.
  const d = (spec !== "v1" && top.data && typeof top.data === "object" ? top.data : top) as Record<string, unknown>;
  const name = str(d.name) || str(top.name);
  if (!name) return null;
  const book = d.character_book && typeof d.character_book === "object" ? (d.character_book as { entries?: unknown }) : null;
  const lore: CardLoreEntry[] = [];
  for (const e of Array.isArray(book?.entries) ? book.entries : []) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    if (o.enabled === false) continue;
    const content = str(o.content);
    if (!content) continue;
    const keys = strs(o.keys);
    lore.push({ name: str(o.name) || str(o.comment) || keys[0] || "Lore entry", keys, content });
  }
  return {
    spec,
    name,
    nickname: str(d.nickname),
    description: str(d.description),
    personality: str(d.personality),
    scenario: str(d.scenario),
    firstMessage: str(d.first_mes),
    creatorNotes: str(d.creator_notes) || str(d.creatorcomment),
    tags: strs(d.tags),
    lore,
  };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const isPng = (bytes: Uint8Array) => bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);

/** The text chunks of a PNG (tEXt, and iTXt that isn't compressed), keyword to text, as Latin-1/UTF-8 strings. */
export function pngTextChunks(bytes: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
  if (!isPng(bytes)) return out;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const latin1 = new TextDecoder("latin1");
  const utf8 = new TextDecoder("utf-8");
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at);
    const type = latin1.decode(bytes.subarray(at + 4, at + 8));
    const data = bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + length));
    if (type === "tEXt" || type === "iTXt") {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const keyword = latin1.decode(data.subarray(0, nul));
        if (type === "tEXt") out.set(keyword, latin1.decode(data.subarray(nul + 1)));
        else if (data[nul + 1] === 0) {
          // iTXt: keyword, 0, compression flag, method, language tag, 0, translated keyword, 0, text.
          const lang = data.indexOf(0, nul + 3);
          const translated = lang === -1 ? -1 : data.indexOf(0, lang + 1);
          if (translated !== -1) out.set(keyword, utf8.decode(data.subarray(translated + 1)));
        }
      }
    }
    if (type === "IEND") break;
    at += 12 + length;
  }
  return out;
}

/** Base64 of UTF-8 text, decoded (whitespace ignored). Throws on bad base64. */
function fromBase64Utf8(text: string): string {
  const bin = atob(text.replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Reads a card from a file's bytes: a PNG with a card in it, or a JSON file. Throws an Error with a message for the
 * owner when there is no card.
 */
export function readCard(bytes: Uint8Array): SillyTavernCard {
  if (isPng(bytes)) {
    const chunks = pngTextChunks(bytes);
    for (const key of ["ccv3", "chara"]) {
      const value = chunks.get(key);
      if (!value) continue;
      let decoded: unknown = null;
      try {
        decoded = parseJsonText(fromBase64Utf8(value));
      } catch {
        decoded = parseJsonText(value);
      }
      const card = cardFromJson(decoded);
      if (card) return card;
    }
    throw new Error("That picture has no SillyTavern character card in it.");
  }
  const card = cardFromJson(parseJsonText(new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "")));
  if (!card) throw new Error("That file isn't a SillyTavern character card (a card PNG or its .json).");
  return card;
}

/** Card text with SillyTavern's placeholders filled in: {{char}} is the character's name, {{user}} "the user". */
export function fillPlaceholders(text: string, name: string): string {
  return text.replace(/\{\{\s*char\s*\}\}|<BOT>/gi, name).replace(/\{\{\s*user\s*\}\}|<USER>/gi, "the user");
}

/** What the card says about the character, as one text for the AI and the entry's kept original. */
export function cardText(card: SillyTavernCard): string {
  const parts = [
    card.description && `Description:\n${card.description}`,
    card.personality && `Personality:\n${card.personality}`,
  ].filter(Boolean);
  return fillPlaceholders(parts.join("\n\n"), card.name);
}
