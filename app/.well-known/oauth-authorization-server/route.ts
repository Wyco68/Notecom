import { NextRequest, NextResponse } from "next/server";
import { OPEN_CORS } from "@/lib/oauth/access";
import { AUTH_METHODS } from "@/lib/oauth/clients";
import { sealingConfigured } from "@/lib/oauth/seal";

// RFC 8414 metadata for the connector's authorization server: this app
// (lib/oauth/*). Its consent step is the app's own sign-in.
export function GET(req: NextRequest) {
  if (!sealingConfigured()) return NextResponse.json({ error: "the Notecom connector isn't configured here" }, { status: 404, headers: OPEN_CORS });
  const origin = req.nextUrl.origin;
  return NextResponse.json(
    {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      revocation_endpoint: `${origin}/api/oauth/revoke`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: AUTH_METHODS,
      revocation_endpoint_auth_methods_supported: AUTH_METHODS,
      authorization_response_iss_parameter_supported: true,
    },
    { headers: { ...OPEN_CORS, "Cache-Control": "public, max-age=3600" } }
  );
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: OPEN_CORS });
}
