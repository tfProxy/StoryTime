"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { cardFacts, type CardFact } from "@/lib/ai/cardAi";
import { ENTRY_TYPES, FACT_LIMITS, type EntryType } from "@/lib/codex";
import { useSettings } from "@/lib/settings";
import { cardText, fillPlaceholders, readCard, type SillyTavernCard } from "@/lib/sillyTavern";
import { squareIcon } from "@/lib/squareIcon";

const SHARED_CONTENT_MAX = 8000;
const keywordsOf = (text: string) => text.split(",").map((a) => a.trim()).filter(Boolean);

type Fact = CardFact & { keep: boolean };
type Lore = { name: string; keys: string[]; content: string; type: EntryType; keep: boolean };

/**
 * "Import a SillyTavern card…" on the character library: pick a card (PNG or .json), and the AI splits its description
 * and personality into facts. Everything shows ticked in a preview to change before saving; the card's picture becomes
 * the portrait, its lorebook entries can come in as entries of their own, and its original text is kept on the entry.
 */
export default function CardImport({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const settings = useSettings();
  const [card, setCard] = useState<SillyTavernCard | null>(null);
  const [picture, setPicture] = useState<{ blob: Blob; url: string } | null>(null);
  const [name, setName] = useState("");
  const [keywords, setKeywords] = useState("");
  const [facts, setFacts] = useState<Fact[] | null>(null);
  const [lore, setLore] = useState<Lore[]>([]);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => () => (picture ? URL.revokeObjectURL(picture.url) : undefined), [picture]);

  async function readFacts(c: SillyTavernCard) {
    abort.current?.abort();
    abort.current = new AbortController();
    setReading(true);
    setError(null);
    try {
      const found = await cardFacts(settings, c, { signal: abort.current.signal });
      setFacts(found.facts.map((f) => ({ ...f, keep: true })));
      setKeywords(found.keywords.join(", "));
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      setFacts([]);
      setError(`The AI couldn't read the card: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setReading(false);
    }
  }

  async function pick(file: File) {
    setError(null);
    setCard(null);
    setFacts(null);
    setPicture(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const c = readCard(bytes);
      setCard(c);
      setName(c.name);
      setKeywords(c.nickname);
      setLore(c.lore.map((l) => ({ ...l, content: fillPlaceholders(l.content, c.name), type: "lore", keep: true })));
      if (file.type === "image/png" || /\.png$/i.test(file.name)) {
        const blob = await squareIcon(new Blob([bytes], { type: "image/png" }), { top: true }).catch(() => null);
        if (blob) setPicture({ blob, url: URL.createObjectURL(blob) });
      }
      if (cardText(c).trim()) void readFacts(c);
      else setFacts([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function save() {
    if (!card) return;
    setSaving(true);
    setError(null);
    try {
      const entries = [
        {
          name: name.trim(),
          type: "character",
          aliases: keywordsOf(keywords).slice(0, 10).map((k) => k.slice(0, 60)),
          content: cardText(card).slice(0, SHARED_CONTENT_MAX),
          facts: (facts ?? []).filter((f) => f.keep && f.text.trim()).map(({ aspect, form, text }) => ({ aspect, form, text: text.trim() })),
        },
        ...lore
          .filter((l) => l.keep && l.name.trim())
          .map((l) => ({
            name: l.name.trim().slice(0, 100),
            type: l.type,
            aliases: l.keys.slice(0, 10).map((k) => k.slice(0, 60)),
            content: l.content.slice(0, SHARED_CONTENT_MAX),
            facts: [{ aspect: "", form: "", text: l.content.slice(0, FACT_LIMITS.text) }],
          })),
      ];
      const res = await fetch("/api/shared/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entries }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setError(data.error ?? `Request failed (${res.status})`);
      const id = (data.ids as string[])[0];
      if (picture) {
        const put = await fetch(`/api/shared/${id}/icon`, { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: picture.blob });
        if (!put.ok) setError("The character was saved, but its picture wasn't.");
      }
      router.push(`/shared/${id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const setFact = (i: number, patch: Partial<Fact>) => setFacts((fs) => fs && fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const setLoreAt = (i: number, patch: Partial<Lore>) => setLore((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <section className="card-import fact-form" aria-label="Import a SillyTavern card">
      <h2>Import a SillyTavern card</h2>
      <label>
        Card file
        <input
          type="file"
          accept=".png,.json,image/png,application/json"
          aria-label="Card file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void pick(file);
          }}
        />
        <small>the card&apos;s PNG, or its .json (V1, V2 or V3)</small>
      </label>
      {error && <p className="error">{error}</p>}

      {card && (
        <>
          <div className="card-import-head">
            {picture ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local preview
              <img className="codex-icon large" src={picture.url} alt="" />
            ) : (
              <span className="codex-icon large codex-icon-empty" aria-hidden="true">
                {name.trim().charAt(0).toUpperCase()}
              </span>
            )}
            <div className="card-import-fields">
              <label>
                Name
                <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                Keywords
                <input value={keywords} onChange={(e) => setKeywords(e.target.value)} />
                <small>comma-separated; other names the story uses for the character</small>
              </label>
            </div>
          </div>

          <div>
            <h3>Facts</h3>
            {reading ? (
              <p className="meta" role="status">
                The AI is reading the card…
              </p>
            ) : facts && facts.length > 0 ? (
              <ul className="card-import-facts">
                {facts.map((f, i) => (
                  <li key={i}>
                    <label className="card-import-fact">
                      <input type="checkbox" checked={f.keep} onChange={(e) => setFact(i, { keep: e.target.checked })} aria-label={`Keep ${f.aspect}`} />
                      <span className="card-import-aspect">
                        {f.aspect}
                        {f.form ? ` (${f.form})` : ""}
                        {f.newCategory && <small className="meta"> new category</small>}
                      </span>
                    </label>
                    <textarea rows={2} value={f.text} maxLength={FACT_LIMITS.text} disabled={!f.keep} onChange={(e) => setFact(i, { text: e.target.value })} aria-label={`${f.aspect} text`} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="meta">No facts. You can add them on the character&apos;s page after saving.</p>
            )}
            {!reading && cardText(card).trim() && (
              <button type="button" className="secondary" onClick={() => void readFacts(card)}>
                Read the card again
              </button>
            )}
          </div>

          {lore.length > 0 && (
            <div>
              <h3>Lorebook entries</h3>
              <p className="meta">Each ticked one becomes a library entry of its own, with its text as one fact. Tidy it on its page later.</p>
              <ul className="card-import-facts">
                {lore.map((l, i) => (
                  <li key={i}>
                    <label className="card-import-fact">
                      <input type="checkbox" checked={l.keep} onChange={(e) => setLoreAt(i, { keep: e.target.checked })} aria-label={`Import ${l.name}`} />
                      <strong>{l.name}</strong>
                    </label>
                    <select value={l.type} disabled={!l.keep} onChange={(e) => setLoreAt(i, { type: e.target.value as EntryType })} aria-label={`Type of ${l.name}`}>
                      {ENTRY_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                    <span className="meta card-import-lore">{l.content}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(card.scenario || card.firstMessage) && (
            <details>
              <summary className="meta">Not imported: the card&apos;s scenario and first message</summary>
              <p className="meta">These set up a chat rather than describe the character. Copy them into a story&apos;s premise or first prompt if you want them.</p>
              {card.scenario && <pre className="card-import-text">{fillPlaceholders(card.scenario, card.name)}</pre>}
              {card.firstMessage && <pre className="card-import-text">{fillPlaceholders(card.firstMessage, card.name)}</pre>}
            </details>
          )}
        </>
      )}

      <div className="row">
        {card && (
          <button type="button" disabled={saving || reading || !name.trim()} onClick={() => void save()}>
            {saving ? "Saving…" : "Save to the library"}
          </button>
        )}
        <button type="button" className="secondary" disabled={saving} onClick={onClose}>
          Cancel
        </button>
      </div>
    </section>
  );
}
