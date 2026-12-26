import { NextRequest, NextResponse } from "next/server";
import { approve, parseAuthRequest } from "@/lib/oauth/grants";
import { sealingConfigured } from "@/lib/oauth/seal";

// The consent page's last step (app/oauth/authorize): the emailed code, sent
// after the password step on /api/auth/collab. Verifying it mints a session
// for the connector alone — on a client with no cookies, so the browser's own
// session is neither needed nor touched — and answers with the client's
// redirect, carrying the sealed authorization code. Shares the sign-in's rate
// limit in the middleware, and same-origin like every other write.
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  if (!sealingConfigured()) return bad("the Notecom connector isn't configured on this server", 501);
  const body = await req.json().catch(() => null);
  const email = String(body?.email ?? "").trim().toLowerCase();
  const token = String(body?.token ?? "").trim();
  if (!email || !/^\d{4,10}$/.test(token)) return bad("email and the emailed code are required");

  const origin = req.nextUrl.origin;
  const parsed = await parseAuthRequest(new URLSearchParams(String(body?.request ?? "")), origin);
  if (!("ok" in parsed)) return bad("fatal" in parsed ? parsed.fatal : "this connection request is no longer valid; start again from the app");

  const done = await approve(parsed.ok, origin, email, token);
  if (!done) return bad("invalid or expired code", 401);
  return NextResponse.json(done);
}
