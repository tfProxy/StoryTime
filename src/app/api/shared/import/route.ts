import { handlePost } from "@/lib/api";
import { ImportSharedSchema, importSharedEntries } from "@/lib/sharedCodex";

// Import into the character library: { entries: [{ name, type, aliases, content, facts }] }, saved together. { ids }.
export async function POST(request: Request) {
  return handlePost(request, ImportSharedSchema, importSharedEntries);
}
