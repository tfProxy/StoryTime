import { handlePost } from "@/lib/api";
import { AddToStorySchema, addSharedToStory } from "@/lib/codexDb";

// "Add to a story…" on the character library: link or copy the entry into a story from its first chapter.
// { added: true, entry_ids, chapter_id }, or { added: false, same_name } when the story has its own entry of that name.
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handlePost(request, AddToStorySchema, (input) => addSharedToStory(id, input), 200);
}
