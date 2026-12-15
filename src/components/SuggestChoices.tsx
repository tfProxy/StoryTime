"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { completeChat } from "@/lib/ai/client";
import { choicesPrompt, parseChoices, SYSTEM_CHOICES } from "@/lib/ai/prompts";
import { getContext } from "@/lib/aiRuns/api";
import { storyContextOf, withPathSummaries } from "@/lib/aiRuns/writeChapter";
import { markDeskMove } from "@/lib/deskMove";
import { LIMITS } from "@/lib/limits";
import { contextFor, useSettings } from "@/lib/settings";
import SplitActionButton, { type SplitMode } from "./SplitActionButton";
import { AiCallProgress } from "./GenerateProgress";

const MODES: SplitMode[] = [
  { id: "suggest", label: "Suggest choices", hint: "The AI offers a few choices to add to this chapter." },
  { id: "draft", label: "Draft a different idea", hint: "Opens the writing desk, to draft a new chapter from this one with an idea of your own." },
];

/**
 * "Suggest choices" and "Draft a different idea" on the chapter reading page, as one combo button. Suggest choices is
 * the same request as the writing page's, for a chapter already posted: each suggestion picked is added to the chapter
 * as an unwritten choice.
 */
export default function SuggestChoices({
  storyId,
  chapterId,
  incoming,
  choices,
  draftHref,
  autoSuggest = false,
}: {
  storyId: string;
  chapterId: string;
  /** The choice the reader took to reach this chapter, if any. */
  incoming: string | null;
  choices: string[];
  /** Where "Draft a different idea" goes on the writing desk (a new choice's chapter, staying on the desk). Without it
   * (the reading page) it opens the desk at `/c/<chapter>/desk?new=`. */
  draftHref?: string;
  /** The chapter was just posted on the desk: with "Suggest choices after posting" on, suggest at once (once). */
  autoSuggest?: boolean;
}) {
  const router = useRouter();
  const settings = useSettings();
  const [mode, setMode] = useState<"suggest" | "draft">("suggest");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [busy, setBusy] = useState<"suggest" | "add" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const full = choices.length >= LIMITS.choices;
  const autoDone = useRef(false);

  // The settings arrive from the server after the first render, so this waits for the switch rather than reading it once.
  const auto = autoSuggest && settings.suggestAfterPost && !full;
  useEffect(() => {
    if (!auto || autoDone.current) return;
    autoDone.current = true;
    void suggest();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the switch is known to be on
  }, [auto]);

  async function suggest() {
    setBusy("suggest");
    setError(null);
    try {
      const context = await getContext(fetch, chapterId);
      const chapter = context.path.at(-1)!;
      // The story before this chapter; the chapter itself goes into the prompt separately.
      const ctx = await withPathSummaries(settings, storyContextOf({ ...context, path: context.path.slice(0, -1) }, incoming, []));
      const have = context.choices.map((c) => c.label);
      const text = await completeChat(settings, {
        system: SYSTEM_CHOICES,
        messages: [{ role: "user", content: choicesPrompt(ctx, chapter, have, contextFor(settings, "choices"), suggestions) }],
        use: "choices",
        role: "cheap",
        maxTokens: 400,
        source: { label: "Suggest choices", storyId, chapterId },
      });
      // A model sometimes hands back a choice it was told the chapter already has.
      const taken = new Set(have.map((c) => c.trim().toLowerCase()));
      const fresh = parseChoices(text).filter((c) => !taken.has(c.toLowerCase()));
      // Say so rather than show nothing, which looks as if the call never ended.
      if (!fresh.length) setError(text.trim() ? "The model suggested no new choices. Try again." : "The model gave an empty reply. Try again.");
      setSuggestions(fresh);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  function draftIdea() {
    // From the reading page: the desk opens as from outside (no move marked).
    if (!draftHref) return router.push(`/c/${chapterId}/desk?new=`);
    markDeskMove(draftHref);
    router.push(draftHref, { scroll: false });
  }

  async function add(label: string) {
    setBusy("add");
    setError(null);
    try {
      const res = await fetch(`/api/chapters/${chapterId}/choices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: label.slice(0, LIMITS.label) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      setSuggestions((s) => s.filter((x) => x !== label));
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: "0.5rem" }}>
      <div className="row">
        <SplitActionButton
          secondary
          verb="continue"
          modes={MODES}
          mode={mode}
          onMode={(m) => setMode(m as "suggest" | "draft")}
          busyLabel={busy === "suggest" ? "Thinking…" : null}
          disabled={busy !== null}
          onMain={() => (mode === "draft" ? draftIdea() : void suggest())}
        />
      </div>
      {busy === "suggest" && <AiCallProgress labels={["Suggest choices"]} />}
      {suggestions.length > 0 && (
        <div style={{ display: "grid", justifyItems: "start", gap: "0.4rem" }}>
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              className="chip"
              style={{ textAlign: "left", borderRadius: "0.9rem" }}
              disabled={busy !== null || full}
              onClick={() => add(s)}
            >
              + {s}
            </button>
          ))}
        </div>
      )}
      {full && suggestions.length > 0 && <p className="meta">This chapter has the most choices it can have ({LIMITS.choices}).</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
