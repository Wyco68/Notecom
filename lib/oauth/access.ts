// The connector's protected resource, /api/mcp: its address, the challenge a
// client without a valid token gets, and reading the bearer token. Edge-safe:
// the middleware reads the token to rate-limit by reader before the route runs.

import { unseal } from "./seal";

/** What an access token carries: the reader, their Supabase access token, the client and the resource. */
export interface Access {
  sub: string;
  at: string;
  cid: string;
  res: string;
}

export const MCP_PATH = "/api/mcp";
export const resourceUrl = (origin: string) => `${origin}${MCP_PATH}`;
export const resourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;

/** For endpoints that read no cookie, where a token in a header is the whole of their trust. */
export const OPEN_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

/** The WWW-Authenticate value that sends an MCP client to sign in. */
export function challenge(origin: string, invalid: boolean): string {
  const base = `Bearer resource_metadata="${resourceMetadataUrl(origin)}"`;
  return invalid ? `${base}, error="invalid_token", error_description="The access token is invalid or expired"` : base;
}

/** The request's access token, if it is live and was issued for this server's /api/mcp. */
export async function readAccessToken(authorization: string | null, origin: string): Promise<Access | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? "");
  if (!m) return null;
  const access = await unseal<Access>("access", m[1]);
  return access && access.res === resourceUrl(origin) ? access : null;
}
