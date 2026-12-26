import { NextRequest, NextResponse } from "next/server";
import { OPEN_CORS } from "@/lib/oauth/access";
import { authenticate } from "@/lib/oauth/clients";
import { readForm, revoke } from "@/lib/oauth/grants";
import { sealingConfigured } from "@/lib/oauth/seal";

// RFC 7009 token revocation: disconnecting signs the connector's own Supabase
// session out (never the browser's). Answers 200 for any token, as the RFC asks.
export async function POST(req: NextRequest) {
  if (!sealingConfigured()) return new NextResponse(null, { status: 501, headers: OPEN_CORS });
  const form = await readForm(req);
  const caller = await authenticate(form, req.headers.get("authorization"));
  if (!caller) return NextResponse.json({ error: "invalid_client" }, { status: 401, headers: OPEN_CORS });
  await revoke(form, caller.id).catch((err) => console.error("[oauth] revoke failed:", err));
  return new NextResponse(null, { status: 200, headers: { ...OPEN_CORS, "Cache-Control": "no-store" } });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: OPEN_CORS });
}
