import { NextRequest, NextResponse } from "next/server";
import { OPEN_CORS } from "@/lib/oauth/access";
import { register } from "@/lib/oauth/clients";
import { sealingConfigured } from "@/lib/oauth/seal";

// Dynamic client registration (RFC 7591) for the connector. Stores nothing:
// see lib/oauth/clients.ts. Rate-limited by address in the middleware.
export async function POST(req: NextRequest) {
  if (!sealingConfigured()) {
    return NextResponse.json({ error: "temporarily_unavailable", error_description: "the Notecom connector isn't configured here" }, { status: 501, headers: OPEN_CORS });
  }
  const body = await req.json().catch(() => null);
  const reply = await register(body);
  return NextResponse.json(reply.body, { status: reply.status, headers: { ...OPEN_CORS, "Cache-Control": "no-store" } });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: OPEN_CORS });
}
