// Authorization requests, codes and tokens for the connector
// (docs/architecture.md, "The connector"). Nothing here is stored: a code
// carries the connector's own Supabase refresh token, sealed with the client,
// redirect URI and PKCE challenge it was issued for; the token endpoint
// refreshes that session at once, so a replayed code meets Supabase's
// refresh-token reuse detection. Access and refresh tokens carry the session's
// tokens the same way. The session is minted only by verifying the emailed
// code, on a client with no cookies — never the browser's session.

import { detachedClient } from "@/lib/supabase/server";
import { resourceUrl } from "./access";
import { clientOf, clientRef, type Client } from "./clients";
import { same, seal, sha256, unseal } from "./seal";

const CODE_TTL = 5 * 60;
const REFRESH_TTL = 90 * 24 * 3600;
// An access token stops working this long before the Supabase token inside it
// does, so a tool call never reaches Supabase with one about to lapse.
const ACCESS_MARGIN = 120;

export interface AuthRequest {
  clientId: string;
  client: Client;
  redirectUri: string;
  state: string | null;
  challenge: string;
  scope: string | null;
}

type Reply = { status: number; body: Record<string, unknown> };
const oauthError = (error: string, description: string, status = 400): Reply => ({
  status,
  body: { error, error_description: description },
});

export function redirectTo(uri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  return url.toString();
}

const sameResource = (resource: string, origin: string) => resource.replace(/\/+$/, "") === resourceUrl(origin);

/**
 * An authorization request, checked. `fatal` is shown on the page and never
 * sent anywhere: an unknown client or a redirect URI it didn't register must
 * not be redirected to. Anything else wrong goes back to the client as an
 * OAuth error on its own redirect URI.
 */
export async function parseAuthRequest(
  p: URLSearchParams,
  origin: string
): Promise<{ ok: AuthRequest } | { fatal: string } | { redirect: string }> {
  const clientId = p.get("client_id") ?? "";
  const client = await clientOf(clientId);
  if (!client) return { fatal: "This app isn't registered with Notecom, or its registration has expired. Add the connector again." };
  const given = p.get("redirect_uri");
  const redirectUri = given ?? (client.uris.length === 1 ? client.uris[0] : null);
  if (!redirectUri || !client.uris.includes(redirectUri)) {
    return { fatal: "The address this app wants to return to doesn't match its registration." };
  }
  const state = p.get("state");
  const fail = (error: string, description: string) => ({
    redirect: redirectTo(redirectUri, { error, error_description: description, state, iss: origin }),
  });
  if (p.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported");
  const challenge = p.get("code_challenge") ?? "";
  if (p.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
  }
  const resource = p.get("resource");
  if (resource && !sameResource(resource, origin)) return fail("invalid_target", "The only resource here is /api/mcp");
  return { ok: { clientId, client, redirectUri, state, challenge, scope: p.get("scope") } };
}

/** The emailed code verified: a new session for this connector alone, sealed into the authorization code. */
export async function approve(req: AuthRequest, origin: string, email: string, token: string): Promise<{ redirect: string } | null> {
  const { data, error } = await detachedClient().auth.verifyOtp({ email, token, type: "email" });
  if (error || !data.session || !data.user) return null;
  const code = await seal(
    "code",
    {
      cid: await clientRef(req.clientId),
      ruri: req.redirectUri,
      cc: req.challenge,
      sub: data.user.id,
      rt: data.session.refresh_token,
      scope: req.scope,
    },
    CODE_TTL
  );
  return { redirect: redirectTo(req.redirectUri, { code, state: req.state, iss: origin }) };
}

export function denial(req: AuthRequest, origin: string): string {
  return redirectTo(req.redirectUri, { error: "access_denied", error_description: "The user declined", state: req.state, iss: origin });
}

/** The token endpoint's body: form-encoded, as OAuth specifies, or JSON from a lenient client. */
export async function readForm(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return new URLSearchParams(
      Object.entries(body ?? {}).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as [string, string]] : []))
    );
  }
  return new URLSearchParams(await req.text());
}

export async function exchangeCode(form: URLSearchParams, clientId: string, origin: string): Promise<Reply> {
  const code = await unseal<{ cid: string; ruri: string; cc: string; sub: string; rt: string; scope: string | null }>(
    "code",
    form.get("code")
  );
  if (!code || code.cid !== (await clientRef(clientId))) return oauthError("invalid_grant", "The code is invalid, expired or was issued to another client");
  const ruri = form.get("redirect_uri");
  if (ruri && ruri !== code.ruri) return oauthError("invalid_grant", "redirect_uri doesn't match the authorization request");
  const verifier = form.get("code_verifier") ?? "";
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !same(await sha256(verifier), code.cc)) {
    return oauthError("invalid_grant", "PKCE verification failed");
  }
  const resource = form.get("resource");
  if (resource && !sameResource(resource, origin)) return oauthError("invalid_target", "The only resource here is /api/mcp");
  return tokensFor(code.rt, code.sub, clientId, origin, code.scope);
}

export async function refreshTokens(form: URLSearchParams, clientId: string, origin: string): Promise<Reply> {
  const r = await unseal<{ cid: string; sub: string; rt: string; scope: string | null }>("refresh", form.get("refresh_token"));
  if (!r || r.cid !== (await clientRef(clientId))) return oauthError("invalid_grant", "The refresh token is invalid, expired or was issued to another client");
  const resource = form.get("resource");
  if (resource && !sameResource(resource, origin)) return oauthError("invalid_target", "The only resource here is /api/mcp");
  return tokensFor(r.rt, r.sub, clientId, origin, r.scope);
}

async function tokensFor(rt: string, sub: string, clientId: string, origin: string, scope: string | null): Promise<Reply> {
  const { data, error } = await detachedClient().auth.refreshSession({ refresh_token: rt });
  const s = data.session;
  if (error || !s || s.user.id !== sub) return oauthError("invalid_grant", "This sign-in has ended; connect Notecom again");
  const now = Math.floor(Date.now() / 1000);
  const expiresIn = Math.max(30, (s.expires_at ?? now + s.expires_in) - now - ACCESS_MARGIN);
  const cid = await clientRef(clientId);
  const [accessToken, refreshToken] = await Promise.all([
    seal("access", { sub, at: s.access_token, cid, res: resourceUrl(origin) }, expiresIn),
    seal("refresh", { sub, rt: s.refresh_token, cid, scope }, REFRESH_TTL),
  ]);
  return {
    status: 200,
    body: {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: expiresIn,
      refresh_token: refreshToken,
      ...(scope ? { scope } : {}),
    },
  };
}

/** RFC 7009: signs the connector's Supabase session out. Unknown tokens are ignored, as the RFC asks. */
export async function revoke(form: URLSearchParams, clientId: string): Promise<void> {
  const token = form.get("token");
  const cid = await clientRef(clientId);
  const auth = detachedClient().auth;
  const r = await unseal<{ cid: string; rt: string }>("refresh", token);
  if (r?.cid === cid) {
    const { data } = await auth.refreshSession({ refresh_token: r.rt });
    if (data.session) await auth.admin.signOut(data.session.access_token, "local");
    return;
  }
  const a = await unseal<{ cid: string; at: string }>("access", token);
  if (a?.cid === cid) await auth.admin.signOut(a.at, "local");
}
