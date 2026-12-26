import { NextRequest, NextResponse } from "next/server";
import { handleMcpRequest } from "@/tools/notecom-mcp/src/http";
import { rateLimit } from "@/lib/http/rate-limit";
import { challenge, OPEN_CORS, readAccessToken } from "@/lib/oauth/access";
import { withAccessToken } from "@/lib/supabase/server";

// The Notecom connector: the MCP tools (tools/notecom-mcp/src/tools.ts) over
// Streamable HTTP, for claude.ai and the phone app. The middleware already
// refused a missing or bad token and rate-limited by reader; this reads the
// token again for the Supabase session inside it and runs the request as that
// reader (withAccessToken), so RLS decides everything the tools do.
//
// On top of the request budget, the changes an agent can make are limited per
// reader per hour, so a runaway or misled agent can't empty a library: the
// answer is a tool error the agent reads, not a broken connection.

export const maxDuration = 60;

const HOUR = 60 * 60_000;
const TOOL_LIMITS: Record<string, [bucket: string, limit: number]> = {
  notecom_save_lesson: ["save", 60],
  notecom_create_folder: ["write", 60],
  notecom_rename_folder: ["write", 60],
  notecom_rename_document: ["write", 60],
  notecom_delete_folder: ["risky", 20],
  notecom_delete_document: ["risky", 20],
  notecom_share_folder: ["risky", 20],
  notecom_folder_settings: ["risky", 20],
};

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: { name?: string } };

/** A JSON-RPC reply for the first tool call over its limit, or null. */
function overLimit(body: unknown, sub: string): Response | null {
  const messages = (Array.isArray(body) ? body : [body]) as Message[];
  for (const m of messages) {
    if (m?.method !== "tools/call") continue;
    const rule = TOOL_LIMITS[m.params?.name ?? ""];
    if (!rule) continue;
    const retryAfter = rateLimit(`mcp-${rule[0]}:${sub}`, rule[1], HOUR);
    if (retryAfter === null) continue;
    const minutes = Math.ceil(retryAfter / 60);
    const result = {
      content: [{ type: "text", text: `Rate limit: too many of these changes in the last hour. Try again in about ${minutes} minute(s), and tell the user.` }],
      isError: true,
    };
    return NextResponse.json({ jsonrpc: "2.0", id: m.id ?? null, result }, { headers: OPEN_CORS });
  }
  return null;
}

export async function POST(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const access = await readAccessToken(req.headers.get("authorization"), origin);
  if (!access) {
    return NextResponse.json(
      { error: "invalid_token" },
      { status: 401, headers: { ...OPEN_CORS, "WWW-Authenticate": challenge(origin, req.headers.has("authorization")) } }
    );
  }
  const body = await req.json().catch(() => undefined);
  if (body === undefined) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers: OPEN_CORS });
  }
  const limited = overLimit(body, access.sub);
  if (limited) return limited;

  const res = await withAccessToken(access.at, () => handleMcpRequest(req, { appUrl: origin, parsedBody: body }));
  for (const [k, v] of Object.entries(OPEN_CORS)) res.headers.set(k, v);
  return res;
}

// Stateless: no server-to-client stream to open and no session to end.
export function GET() {
  return new NextResponse(null, { status: 405, headers: { ...OPEN_CORS, Allow: "POST, OPTIONS" } });
}

export function DELETE() {
  return new NextResponse(null, { status: 405, headers: { ...OPEN_CORS, Allow: "POST, OPTIONS" } });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: OPEN_CORS });
}
