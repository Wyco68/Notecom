import { NextRequest, NextResponse } from "next/server";
import { OPEN_CORS, resourceUrl } from "@/lib/oauth/access";
import { sealingConfigured } from "@/lib/oauth/seal";

// RFC 9728 protected resource metadata for the connector, at the root and
// with /api/mcp appended (clients try the path-specific one first). It names
// this app as the authorization server — see lib/oauth/*.
export function GET(req: NextRequest) {
  if (!sealingConfigured()) return NextResponse.json({ error: "the Notecom connector isn't configured here" }, { status: 404, headers: OPEN_CORS });
  const origin = req.nextUrl.origin;
  return NextResponse.json(
    {
      resource: resourceUrl(origin),
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      resource_name: "Notecom",
    },
    { headers: { ...OPEN_CORS, "Cache-Control": "public, max-age=3600" } }
  );
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: OPEN_CORS });
}
