// AI helper for importing a SillyTavern character card into the character library: the AI splits the card's free-text
// description and personality into codex facts, one per aspect, filed under the character category list (Settings ›
// Codex), and picks out nicknames as keywords. The owner sees them ticked in a preview and saves the ones to keep.
// Runs in the browser; pure apart from `completeChat`.
import { completeChat } from "./client";
import type { PromptParts } from "./prompts";
import { extractJson } from "./codexAi";
import { FACT_LIMITS, isFormAspect, sameAspect } from "../codex";
import { DEFAULT_CATEGORIES, categoryGuide, formFor, resolveAspect, type CategoryLists } from "../codexCategories";
import { cardText, type SillyTavernCard } from "../sillyTavern";
import type { Settings } from "../settings";

export const MAX_CARD_FACTS = 40;
const MAX_KEYWORDS = 10;
/** Card text past this many characters is cut before it is sent (cards can carry pages of prompt text). */
const MAX_CARD_CHARS = 12000;

export type CardFact = { aspect: string; form: string; text: string; newCategory: boolean };
export type CardFacts = { keywords: string[]; facts: CardFact[] };

const asString = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

const SYSTEM_CARD = `You turn a roleplay character card into entries for a story's codex. The codex records the lasting state of a character as small facts, one per aspect, for example "Ears: tall russet fox ears". The card is free text written for a chatbot; pull out what it says about the character.

Rules:
- One fact per aspect. Put every detail the card gives about the character under the listed aspect it fits; join details about the same aspect into one fact.
- Facts are short, in the present tense, and use the character's name, not pronouns or "you". Keep the card's details exactly; never add, guess or soften one.
- Leave out instructions to the chatbot (how to reply, writing style, "never speak for the user"), example dialogue, and anything about "the user" that isn't a lasting fact about the character.
- Use only the aspects listed, spelled as listed. Only when nothing fits, use a short aspect of your own.
- "form" is "" unless the card describes the character in more than one form (a human and a wolf form): then give the form's name on facts that differ by form.
- "keywords" are other names the story might call the character (nicknames, titles, a first name alone), not the full name itself. Give [] when there are none.
Reply with JSON only, in this shape:
{"keywords":["Ro"],"facts":[{"aspect":"Species","form":"","text":"Red fox"}]}`;

export function cardRequest(card: SillyTavernCard, lists: CategoryLists = DEFAULT_CATEGORIES): PromptParts {
  const text = cardText(card);
  const body = text.length > MAX_CARD_CHARS ? `${text.slice(0, MAX_CARD_CHARS)}…` : text;
  const message = [
    `The character: ${card.name}${card.nickname ? ` (also called ${card.nickname})` : ""}`,
    lists.character.length ? `The aspects to use for a character:\n${categoryGuide(lists.character)}` : "",
    `The card:\n${body}`,
    "Turn the card into keywords and facts, as JSON.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system: SYSTEM_CARD, message };
}

/** Reads the model's reply into keywords and facts, one per aspect and form, dropping what can't be used. */
export function parseCardFacts(reply: string, card: SillyTavernCard, lists: CategoryLists = DEFAULT_CATEGORIES): CardFacts {
  const raw = extractJson(reply) as { keywords?: unknown; facts?: unknown } | null;
  const list = lists.character;
  const facts: CardFact[] = [];
  for (const item of Array.isArray(raw?.facts) ? raw.facts : []) {
    if (facts.length >= MAX_CARD_FACTS) break;
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const text = asString(o.text, FACT_LIMITS.text);
    const given = asString(o.aspect, FACT_LIMITS.aspect);
    if (!text || !given || isFormAspect(given)) continue;
    const { aspect, known } = resolveAspect(given, list);
    const form = formFor(aspect, asString(o.form, FACT_LIMITS.form), list);
    const same = facts.find((f) => sameAspect(f.aspect, aspect) && sameAspect(f.form, form));
    if (same) same.text = `${same.text} ${text}`.slice(0, FACT_LIMITS.text);
    else facts.push({ aspect, form, text, newCategory: !known });
  }
  const name = card.name.trim().toLowerCase();
  const keywords: string[] = [];
  for (const k of [card.nickname, ...(Array.isArray(raw?.keywords) ? raw.keywords : [])]) {
    const word = asString(k, 60);
    if (word && word.toLowerCase() !== name && !keywords.some((x) => x.toLowerCase() === word.toLowerCase())) keywords.push(word);
  }
  return { keywords: keywords.slice(0, MAX_KEYWORDS), facts };
}

export async function cardFacts(settings: Settings, card: SillyTavernCard, opts: { signal?: AbortSignal } = {}): Promise<CardFacts> {
  const request = cardRequest(card, settings.codexCategories);
  const reply = await completeChat(settings, {
    system: request.system,
    messages: [{ role: "user", content: request.message }],
    use: "codex",
    role: "cheap",
    signal: opts.signal,
    precise: true,
    source: { label: `Import “${card.name}”` },
  });
  return parseCardFacts(reply, card, settings.codexCategories);
}
