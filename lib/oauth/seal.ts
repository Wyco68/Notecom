// Sealed tokens for the connector's OAuth server (docs/architecture.md, "The
// connector"). Every client id, code, access and refresh token carries its own
// content, encrypted and authenticated with AES-256-GCM under
// MCP_TOKEN_SECRET, so nothing is stored and none can be read, forged or
// altered without the secret. The token's kind is the associated data: a
// refresh token never passes for an access token, nor a client id for a code.
// Web Crypto only — the middleware (Edge) unseals access tokens too.

export type Kind = "client" | "code" | "access" | "refresh";

const PREFIX: Record<Kind, string> = { client: "ncc_", code: "ncd_", access: "nca_", refresh: "ncr_" };
const enc = new TextEncoder();

export function sealingConfigured(): boolean {
  return (process.env.MCP_TOKEN_SECRET ?? "").length >= 32;
}

let keys: Promise<{ aes: CryptoKey; mac: CryptoKey }> | null = null;

function derive(): Promise<{ aes: CryptoKey; mac: CryptoKey }> {
  keys ??= (async () => {
    const secret = process.env.MCP_TOKEN_SECRET ?? "";
    if (secret.length < 32) throw new Error("MCP_TOKEN_SECRET is not set (32 or more characters)");
    const raw = async (label: string) => crypto.subtle.digest("SHA-256", enc.encode(`notecom-mcp/${label}\0${secret}`));
    return {
      aes: await crypto.subtle.importKey("raw", await raw("seal"), "AES-GCM", false, ["encrypt", "decrypt"]),
      mac: await crypto.subtle.importKey("raw", await raw("mac"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
    };
  })();
  return keys;
}

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256(s: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

/** A keyed hash of `s`: the derived client secret. */
export async function mac(s: string): Promise<string> {
  const { mac } = await derive();
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", mac, enc.encode(s))));
}

/** Compares two strings in time that doesn't depend on where they differ. */
export function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function seal(kind: Kind, payload: Record<string, unknown>, ttlSeconds?: number): Promise<string> {
  const { aes } = await derive();
  const body = ttlSeconds ? { ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds } : payload;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(kind) }, aes, enc.encode(JSON.stringify(body)))
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return PREFIX[kind] + b64url(out);
}

/** The payload, or null for anything not a live token of this kind. */
export async function unseal<T extends object>(kind: Kind, token: string | null | undefined): Promise<(T & { exp?: number }) | null> {
  if (!token?.startsWith(PREFIX[kind]) || !sealingConfigured()) return null;
  try {
    const bytes = fromB64url(token.slice(PREFIX[kind].length));
    if (!bytes || bytes.length < 12 + 16) return null;
    const { aes } = await derive();
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: enc.encode(kind) },
      aes,
      bytes.slice(12)
    );
    const data = JSON.parse(new TextDecoder().decode(plain)) as T & { exp?: number };
    if (typeof data.exp === "number" && data.exp <= Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}
