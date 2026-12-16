import { getSharedIcon, removeSharedIcon, setSharedIcon } from "@/lib/sharedIcons";
import { PostError } from "@/lib/stories";

type Ctx = { params: Promise<{ id: string }> };

const fail = (e: unknown) => {
  if (e instanceof PostError) return Response.json({ error: e.message }, { status: e.status });
  throw e;
};

// A library entry's portrait, as the bytes that were saved. Asked for with ?v=<version>, and checked again each time.
export async function GET(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const icon = getSharedIcon(id);
  if (!icon) return Response.json({ error: "Not found" }, { status: 404 });
  const etag = `"${icon.version}"`;
  const headers = { ETag: etag, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(icon.bytes), { headers: { ...headers, "Content-Type": icon.type } });
}

// Sets the portrait: the body is the image (PNG, JPEG, GIF or WebP). Answers { version }.
export async function PUT(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  try {
    return Response.json(setSharedIcon(id, Buffer.from(await request.arrayBuffer())));
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  try {
    return Response.json(removeSharedIcon(id));
  } catch (e) {
    return fail(e);
  }
}
