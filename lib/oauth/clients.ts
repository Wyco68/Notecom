// Dynamic client registration (RFC 7591) that stores nothing: the client id
// is the sealed registration itself — name, redirect URIs, auth method — so
// claude.ai, the MCP Inspector or any other client can register with no table
// behind it. A client that asks for a secret gets one derived from its id.

import { mac, same, seal, sha256, unseal } from "./seal";

export type AuthMethod = "none" | "client_secret_post" | "client_secret_basic";
export const AUTH_METHODS: AuthMethod[] = ["none", "client_secret_post", "client_secret_basic"];

export interface Client {
  name: string;
  uris: string[];
  auth: AuthMethod;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https, http on this computer, or an app's own reverse-domain scheme (RFC 8252); never a fragment or credentials. */
export function redirectAllowed(raw: string): boolean {
  if (raw.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return LOOPBACK.has(url.hostname);
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol);
}

type Reply = { status: number; body: Record<string, unknown> };
const invalid = (error: string, description: string): Reply => ({ status: 400, body: { error, error_description: description } });

export async function register(input: unknown): Promise<Reply> {
  if (!input || typeof input !== "object") return invalid("invalid_client_metadata", "The body must be a JSON object");
  const meta = input as Record<string, unknown>;

  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === "string" && redirectAllowed(u))) {
    return invalid("invalid_redirect_uri", "redirect_uris must list 1–10 https URLs, http URLs on a loopback address, or an app's reverse-domain scheme");
  }
  const grants = meta.grant_types ?? ["authorization_code"];
  if (!Array.isArray(grants) || !grants.every((g) => g === "authorization_code" || g === "refresh_token")) {
    return invalid("invalid_client_metadata", "Only the authorization_code and refresh_token grants are supported");
  }
  const responses = meta.response_types ?? ["code"];
  if (!Array.isArray(responses) || !responses.every((r) => r === "code")) {
    return invalid("invalid_client_metadata", "Only response_type code is supported");
  }
  const auth = (meta.token_endpoint_auth_method ?? "none") as AuthMethod;
  if (!AUTH_METHODS.includes(auth)) return invalid("invalid_client_metadata", `token_endpoint_auth_method must be one of ${AUTH_METHODS.join(", ")}`);

  const name =
    typeof meta.client_name === "string"
      ? meta.client_name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80)
      : "";
  const client: Client = { name: name || "An MCP client", uris: uris as string[], auth };
  const clientId = await seal("client", { n: client.name, u: client.uris, a: client.auth });

  return {
    status: 201,
    body: {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.name,
      redirect_uris: client.uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: auth,
      ...(auth === "none" ? {} : { client_secret: await mac(clientId), client_secret_expires_at: 0 }),
    },
  };
}

export async function clientOf(id: string | null | undefined): Promise<Client | null> {
  const c = await unseal<{ n: string; u: string[]; a: AuthMethod }>("client", id);
  return c ? { name: c.n, uris: c.u, auth: c.a } : null;
}

/** A short, stable reference to a client id, binding codes and tokens to the client they were issued to. */
export async function clientRef(id: string): Promise<string> {
  return (await sha256(id)).slice(0, 22);
}

/** The calling client at the token and revoke endpoints, or null if it can't prove who it is. */
export async function authenticate(form: URLSearchParams, authorization: string | null): Promise<{ id: string; client: Client } | null> {
  let id = form.get("client_id");
  let secret = form.get("client_secret");
  const basic = /^Basic\s+(\S+)$/i.exec(authorization ?? "");
  if (basic) {
    try {
      const [user, pass = ""] = atob(basic[1]).split(":");
      id = decodeURIComponent(user);
      secret = decodeURIComponent(pass);
    } catch {
      return null;
    }
  }
  const client = await clientOf(id);
  if (!id || !client) return null;
  if (client.auth !== "none" && !(secret && same(secret, await mac(id)))) return null;
  return { id, client };
}
