import Link from "next/link";
import { notFound } from "next/navigation";
import SharedEntryEditor from "@/components/SharedEntryEditor";
import { TYPE_LABELS } from "@/lib/codex";
import { getSharedEntry, sharedEntryUsage } from "@/lib/sharedCodex";
import { sharedIconVersion } from "@/lib/sharedIcons";
import { listStories } from "@/lib/stories";

export const dynamic = "force-dynamic";

export default async function SharedEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const entry = getSharedEntry(id);
  if (!entry) notFound();
  const stories = listStories().map((s) => ({ id: s.id, title: s.title, hasChapters: s.root_chapter_id !== null }));
  return (
    <>
      <p className="crumbs">
        <Link href="/shared">← Character library</Link>
      </p>
      <h1 style={{ marginBottom: 0 }}>{entry.name}</h1>
      <p className="meta">Library {TYPE_LABELS[entry.type].toLowerCase()}</p>
      <SharedEntryEditor key={entry.id} entry={entry} usedIn={sharedEntryUsage(id)} icon={sharedIconVersion(id)} stories={stories} />
    </>
  );
}
