import { NextRequest, NextResponse } from "next/server";
import { OPEN_CORS } from "@/lib/oauth/access";
import { authenticate } from "@/lib/oauth/clients";
import { exchangeCode, readForm, refreshTokens } from "@/lib/oauth/grants";
import { sealingConfigured } from "@/lib/oauth/seal";

// The connector's token endpoint: an authorization code (with its PKCE
// verifier) or a refresh token in, a sealed access and refresh token out.
// See lib/oauth/grants.ts.
const HEADERS = { ...OPEN_CORS, "Cache-Control": "no-store", Pragma: "no-cache" };

export async function POST(req: NextRequest) {
  if (!sealingConfigured()) {
    return NextResponse.json({ error: "temporarily_unavailable", error_description: "the Notecom connector isn't configured here" }, { status: 501, headers: HEADERS });
  }
  const form = await readForm(req);
  const caller = await authenticate(form, req.headers.get("authorization"));
  if (!caller) return NextResponse.json({ error: "invalid_client", error_description: "Unknown client, or a wrong client secret" }, { status: 401, headers: HEADERS });

  const origin = req.nextUrl.origin;
  const grant = form.get("grant_type");
  const reply =
    grant === "authorization_code"
      ? await exchangeCode(form, caller.id, origin)
      : grant === "refresh_token"
        ? await refreshTokens(form, caller.id, origin)
        : { status: 400, body: { error: "unsupported_grant_type", error_description: "Use authorization_code or refresh_token" } };
  return NextResponse.json(reply.body, { status: reply.status, headers: HEADERS });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: OPEN_CORS });
}
