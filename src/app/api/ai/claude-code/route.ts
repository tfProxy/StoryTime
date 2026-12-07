// A page's way to the Claude Code bridge of a "Claude Code" connection (scripts/claude-bridge.mjs). The bridge usually
// listens only on the machine StoryTime runs on, so the browser asks here and this server passes the request on and
// the answer back as it comes (askBridge in src/lib/ai/client.ts; the work queue asks the bridge itself).
import { z } from "zod";
import { askBridge } from "@/lib/ai/client";

export const dynamic = "force-dynamic";

const Body = z.object({
  baseUrl: z.string().trim().regex(/^https?:\/\//i).max(500),
  apiKey: z.string().max(500).default(""),
  what: z.enum(["check", "chat"]),
  /** For `chat`: what the bridge's POST /chat takes. It checks it. */
  body: z.unknown().optional(),
});

// Always 200 unless the request itself is wrong: a bridge that can't be reached or refuses is told the way the bridge
// tells its own failures ({ ok: false, error } for a check, an {"error"} line for a chat), so the page shows the
// sentence. (Passing a 502 on would also make the page wait and retry, as for a busy provider.)
export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Give { baseUrl: 'http://...', apiKey?, what: 'check' | 'chat', body? }" }, { status: 400 });
  const { baseUrl, apiKey, what, body } = parsed.data;
  try {
    // Closing the request stops the bridge's call, and with it Claude Code.
    const res = await askBridge({ baseUrl, apiKey }, what, body, request.signal);
    return new Response(res.body, {
      headers: {
        "Content-Type": res.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (what === "check") return Response.json({ ok: false, error });
    return new Response(`${JSON.stringify({ error })}\n`, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8" } });
  }
}
