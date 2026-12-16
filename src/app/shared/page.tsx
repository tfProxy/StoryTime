import LibraryTabs from "@/components/LibraryTabs";
import SharedCodexList from "@/components/SharedCodexList";
import { libraryBlurb, listSharedEntries, sharedUsageCounts } from "@/lib/sharedCodex";
import { sharedIconVersions } from "@/lib/sharedIcons";
import { listStories } from "@/lib/stories";

export const dynamic = "force-dynamic";
export const metadata = { title: "Characters" };

// The character library (the shared codex): characters, places and things that belong to no story, which stories link
// to or copy. The second tab of the home page.
export default function SharedCodexPage() {
  const icons = sharedIconVersions();
  const used = sharedUsageCounts();
  const entries = listSharedEntries().map((e) => ({ ...e, icon: icons[e.id] ?? null, stories: used[e.id] ?? 0, blurb: libraryBlurb(e) }));
  const stories = listStories().map((s) => ({ id: s.id, title: s.title, hasChapters: s.root_chapter_id !== null }));
  return (
    <div className="library">
      <LibraryTabs current="characters" />
      <h1>Character library</h1>
      <p className="meta">
        Characters you can add to any story without writing them again. A linked character follows the changes you make here; each story can still
        change a fact for itself.
      </p>
      <SharedCodexList entries={entries} stories={stories} />
    </div>
  );
}
