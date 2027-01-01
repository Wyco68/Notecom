import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { rateLimit } from "@/lib/http/rate-limit";
import { challenge, OPEN_CORS, readAccessToken } from "@/lib/oauth/access";

// Single choke point for one rule: notes are for signed-in people. Every page
// and API route matched below needs a Supabase session; without one a page
// redirects to sign-in and an API answers 401. `/api/auth/collab` is the one
// exception — sign-up/sign-in/reset, which is how a session is obtained in
// the first place — together with the connector's endpoints (`/api/mcp`,
// `/api/oauth/*`), whose credential is a bearer token they check themselves
// (lib/oauth). `/api/auth` and `/api/auth/stream` are a different thing
// entirely (the local Claude Code CLI's own login, lib/auth/cli.ts) and are
// gated like everything else: nothing about starting, cancelling or reading
// that flow needs to be reachable by someone with no Notecom account at all,
// and every real caller (components/modals/SignInModal.tsx) already only
// renders inside the signed-in app shell.
//
// An install with no Supabase configured used to skip the gate, because the
// vault was on disk and there were no accounts to demand. Supabase is the store
// now, so an unconfigured install has nothing to show either way — the gate
// stays on and the sign-in page says what is missing, rather than letting every
// request fail deeper in with a client-construction error.
//
// There is no read-only mode any more. Every instance is writable by whoever
// runs it: generation spawns *that person's* Claude Code CLI on *their own*
// subscription (lib/generate/runner.ts), so there is no shared resource for a
// server-wide flag to protect. What an instance can actually do is decided by
// what it has — a box with no `stored` sidecar and no vault on disk fails a
// write because the write has nowhere to go, not because a flag forbade it.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
// CSP connect-src/img-src are scoped to this app's own Supabase project
// origin, never a bare *.supabase.co wildcard — anyone can create a free
// Supabase project at their own subdomain, so a wildcard there would hand a
// future XSS a CSP-authorized exfiltration destination for free.
const SUPABASE_ORIGIN = SUPABASE_URL ? new URL(SUPABASE_URL).origin : "";

// The header route handlers trust in place of re-verifying the session
// themselves (see app/api/collab/route-helpers.ts's requireUser). Only
// middleware may ever set it — every request path below strips whatever a
// caller sent before writing the verified value, so there is no way for a
// client to forge it and have it survive to a route handler.
export const VERIFIED_USER_HEADER = "x-notecom-verified-user";
// The nonce app/layout.tsx reads back via next/headers to authorize its own
// explicit <script> tags under the CSP below.
const NONCE_HEADER = "x-notecom-csp-nonce";

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * A CSP with a per-request nonce, not a static one. Next.js's App Router
 * injects its own inline <script> tags on every page to stream the RSC
 * payload and drive hydration — a static `script-src 'self'` with no nonce or
 * hash blocks exactly those (`'self'` only authorizes *fetched* script files,
 * never inline content), which breaks client-side interactivity on every
 * page. Setting the nonce here, in the CSP response header, is what lets
 * Next.js self-apply it to its own generated scripts; app/layout.tsx reads
 * the forwarded request header for the one explicit script this app renders
 * (public/theme-init.js — though as a same-origin *external* file it's
 * already covered by 'self' regardless; the nonce is what the inline
 * framework scripts actually need).
 */
function buildCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${SUPABASE_ORIGIN ? ` ${SUPABASE_ORIGIN}` : ""}`,
    "font-src 'self' data:",
    `connect-src 'self'${SUPABASE_ORIGIN ? ` ${SUPABASE_ORIGIN}` : ""}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

async function verifiedUserId(req: NextRequest): Promise<string | null> {
  // No project configured: nobody can be signed in, and there is nothing to
  // read either — fall through to the redirect rather than waving the request on.
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      // Middleware only reads the session here; refreshing it is the job of the
      // route handlers that own a response.
      setAll: () => {},
    },
  });
  const { data } = await supabase.auth.getUser();
  return data.user?.id ?? null;
}

function tooManyRequests(retryAfterSeconds: number, headers: Record<string, string> = {}) {
  return NextResponse.json(
    { error: "too many requests — try again shortly" },
    { status: 429, headers: { ...headers, "Retry-After": String(retryAfterSeconds) } }
  );
}

function clientIp(req: NextRequest): string {
  // Trusting the first x-forwarded-for entry is only sound because Vercel's
  // edge network sets this header itself rather than passing a client-sent
  // one through — the platform is the boundary that makes this safe to read.
  // A self-hosted deployment behind a different proxy would need to confirm
  // the same guarantee (or strip/overwrite the header at that proxy) before
  // this identity can be trusted; otherwise a client could spoof it and
  // rotate past the per-IP buckets below. Falls back to a shared bucket on a
  // setup with neither header (e.g. the desktop build talking to its own
  // local server), which only ever throttles that single local user against
  // themselves.
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}

// Tightest budget in the app: no session exists yet at this path, so a
// credential-stuffing run, OTP brute force, or signup-spam script is the
// threat model, not a real user's normal traffic (sign-in and sign-up each
// need at most two calls here — password/signup, then verify).
const AUTH_LIMIT = 10;
const AUTH_WINDOW_MS = 10 * 60_000;

// Generation spawns a real CLI process on the user's own machine/subscription
// — cheap for the server, but a tight budget still keeps a runaway client
// script from starting an unbounded number of concurrent runs (on top of
// MAX_CONCURRENT_JOBS in lib/generate/runner.ts, which caps in-flight jobs
// but not the *rate* of start attempts).
const GENERATE_LIMIT = 5;
const GENERATE_WINDOW_MS = 60 * 60_000;
// A cheatsheet's chat box is a conversation, not a batch of uploads: a reader
// going back and forth needs more than five turns an hour. Still a ceiling —
// every turn is a full run — and still on its own bucket so chatting can't
// use up the budget for generating.
const SHEET_EDIT_LIMIT = 30;
const IMAGES_LIMIT = 30;
// Web-service jobs spend the owner's key against the reader's plan, and each
// is minutes of server work: its own bucket, like the sheet steps.
const JOBS_LIMIT = 30;
const JOB_RUN_LIMIT = 240;
// Opening Stripe Checkout or the billing portal calls Stripe: enough for real
// use, too few to make this server hammer Stripe for someone. Per user and
// per address, so new accounts don't multiply it.
const KEY_CHECK_USER_LIMIT = 10;
const KEY_CHECK_IP_LIMIT = 30;
const KEY_CHECK_WINDOW_MS = 10 * 60_000;
const MEDIA_LIMIT = 600;

// The blanket budget for everything else this middleware matches, pages
// included. Generous enough for real interactive use — the busiest route in
// production sees on the order of ten requests a *week* today — while still
// being a real ceiling against a scripted loop.
const GENERAL_LIMIT = 60;
const GENERAL_WINDOW_MS = 60_000;

// The connector (app/api/mcp, lib/oauth). Registration, tokens and revoking
// carry no session yet, so by address — generous, because every claude.ai
// reader's refreshes come from Anthropic's few addresses. The MCP endpoint is
// by reader: an agent reading a course makes a burst of calls (list, search,
// every part of every document), so a larger budget than a page's.
const OAUTH_LIMIT = 60;
const OAUTH_WINDOW_MS = 10 * 60_000;
const MCP_LIMIT = 120;

// Endpoints whose only credential is a token in a header (or none yet). They
// read no cookie, so a cross-site request can forge nothing there, and browser
// MCP clients such as the Inspector must be able to call them.
const BEARER_PATHS = new Set(["/api/mcp", "/api/oauth/register", "/api/oauth/token", "/api/oauth/revoke"]);

// Paths that need a signed-in session — everything else this middleware now
// runs on (every page and API route except Next's own static asset pipeline,
// per the matcher below) gets the CSP nonce and general rate limit but no
// auth gate, same as before this pass broadened the matcher for CSP's sake.
// Exact-match set plus "/vault" itself — the original matcher's "/vault/:path*"
// matches zero or more segments, so the bare shell route (no folder open) is
// gated too; a plain `startsWith("/vault/")` requires a trailing slash and
// silently misses it.
const PROTECTED_EXACT = new Set([
  "/discover",
  "/people",
  "/account",
  "/notifications",
  "/vault",
]);
function isProtected(path: string): boolean {
  return (
    path.startsWith("/api/") ||
    path.startsWith("/vault/") ||
    path.startsWith("/u/") ||
    PROTECTED_EXACT.has(path)
  );
}

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const ip = clientIp(req);

  // A write to the API from another site is never this app's own page. The
  // session cookie is SameSite=Lax, which already stops cross-site posts;
  // this also stops one from a sibling subdomain (same-site). Requests
  // without the header (server-to-server, older browsers) pass as before.
  const fetchSite = req.headers.get("sec-fetch-site");
  if (
    path.startsWith("/api/") &&
    !BEARER_PATHS.has(path) &&
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    (fetchSite === "cross-site" || fetchSite === "same-site")
  ) {
    return NextResponse.json({ error: "cross-site request refused" }, { status: 403 });
  }
  const nonce = generateNonce();
  const csp = buildCsp(nonce);

  const withCsp = (res: NextResponse): NextResponse => {
    res.headers.set("Content-Security-Policy", csp);
    return res;
  };
  // Forwards the nonce (and, when given, the verified-user header) to
  // whatever renders next — always via a fresh Headers built from the
  // inbound request, so nothing the client sent under either header name
  // survives.
  const next = (extra?: Record<string, string>): NextResponse => {
    const headers = new Headers(req.headers);
    headers.set(NONCE_HEADER, nonce);
    // Next.js takes the nonce for its own inline scripts from the REQUEST's CSP
    // header. Its own server copies the response header across; Vercel doesn't,
    // and then every script is blocked and the page stays blank.
    headers.set("Content-Security-Policy", csp);
    if (extra) for (const [k, v] of Object.entries(extra)) headers.set(k, v);
    return withCsp(NextResponse.next({ request: { headers } }));
  };

  // The connector's consent step checks the emailed code: the sign-in budget,
  // shared with /api/auth/collab (whose password step the same page calls), so
  // a second door doesn't double the guesses.
  if (path === "/api/auth/collab" || path === "/api/oauth/authorize") {
    const retryAfter = rateLimit(`auth:${ip}`, AUTH_LIMIT, AUTH_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
    return next();
  }

  if (path === "/api/oauth/register" || path === "/api/oauth/token" || path === "/api/oauth/revoke") {
    const retryAfter = rateLimit(`oauth:${ip}`, OAUTH_LIMIT, OAUTH_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter, OPEN_CORS));
    return next();
  }

  // The MCP endpoint's credential is its bearer token, not a cookie: read it
  // here (a decryption, no network) to budget by reader, and send a client
  // without one to the resource metadata that starts its sign-in.
  if (path === "/api/mcp") {
    if (req.method === "OPTIONS") return next();
    const access = await readAccessToken(req.headers.get("authorization"), req.nextUrl.origin);
    if (!access) {
      const retryAfter = rateLimit(`anon:${ip}`, GENERAL_LIMIT, GENERAL_WINDOW_MS);
      if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter, OPEN_CORS));
      return withCsp(
        NextResponse.json(
          { error: "invalid_token" },
          {
            status: 401,
            headers: { ...OPEN_CORS, "WWW-Authenticate": challenge(req.nextUrl.origin, req.headers.has("authorization")) },
          }
        )
      );
    }
    const retryAfter = rateLimit(`mcp:${access.sub}`, MCP_LIMIT, GENERAL_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter, OPEN_CORS));
    return next();
  }

  // Stripe's webhook carries no session: its signature, checked in the route
  // (app/api/billing/webhook), is the whole of its trust. Rate-limited by IP.
  if (path === "/api/billing/webhook") {
    const retryAfter = rateLimit(`webhook:${ip}`, GENERAL_LIMIT, GENERAL_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
    return next();
  }

  if (!isProtected(path)) {
    // A public page (sign-in/sign-up, the marketing root, a 404): no session
    // check — that would burn a Supabase Auth round trip on every anonymous
    // page view for nothing — just the general budget, by IP.
    const retryAfter = rateLimit(`public:${ip}`, GENERAL_LIMIT, GENERAL_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
    return next();
  }

  const userId = await verifiedUserId(req);
  if (!userId) {
    // Rate-limit unauthenticated hits by IP too — otherwise probing a gated
    // route for a valid session costs an attacker nothing but a 401.
    const retryAfter = rateLimit(`anon:${ip}`, GENERAL_LIMIT, GENERAL_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
    if (path.startsWith("/api/")) {
      return withCsp(NextResponse.json({ error: "sign in required" }, { status: 401 }));
    }
    const to = new URL("/auth/sign-in", req.url);
    to.searchParams.set("next", path + req.nextUrl.search);
    return withCsp(NextResponse.redirect(to));
  }

  // A new cheatsheet spends the same tokens as a generation and shares its
  // budget; the steps on a stored sheet — an edit from its chat box, the rest
  // of its chapters, its review, new sources — have their own (saving a PDF
  // or renaming spends no tokens and stays on the general budget).
  if (req.method === "POST" && (path === "/api/generate" || path === "/api/sheet")) {
    const retryAfter = rateLimit(`generate:${userId}`, GENERATE_LIMIT, GENERATE_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
  }
  if (req.method === "POST" && path.startsWith("/api/sheets/") && /\/(edit|continue|review|sources)$/.test(path)) {
    const retryAfter = rateLimit(`sheet-edit:${userId}`, SHEET_EDIT_LIMIT, GENERATE_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
  }

  if (req.method === "POST" && path === "/api/jobs") {
    const retryAfter = rateLimit(`jobs:${userId}`, JOBS_LIMIT, GENERATE_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
  }
  // Continuing a job: the page asks after each pause, so a long cheatsheet
  // makes dozens of these — but each can hold a function for minutes.
  if (req.method === "POST" && /^\/api\/jobs\/[^/]+\/run$/.test(path)) {
    const retryAfter = rateLimit(`job-run:${userId}`, JOB_RUN_LIMIT, GENERATE_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
  }
  // Checkout and the billing portal each call Stripe: the key-check budget.
  if (req.method === "POST" && (path === "/api/billing/checkout" || path === "/api/billing/portal")) {
    const retryAfter =
      rateLimit(`billing:${userId}`, KEY_CHECK_USER_LIMIT, KEY_CHECK_WINDOW_MS) ??
      rateLimit(`billing-ip:${ip}`, KEY_CHECK_IP_LIMIT, KEY_CHECK_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
  }

  // Adding slide pictures to a lesson already saved is a run per lesson, and a
  // course is a dozen of them: its own bucket, like the sheet steps, so it
  // neither waits on nor uses up the budget for generating.
  if (req.method === "POST" && path === "/api/generate/images") {
    const retryAfter = rateLimit(`images:${userId}`, IMAGES_LIMIT, GENERATE_WINDOW_MS);
    if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));
  }

  // One lesson page asks for every picture it shows, and a cheatsheet for
  // every one on every page: on the general budget, a picture-rich sheet
  // would lock the reader out of the app for a minute. Its own, larger one.
  const media = req.method === "GET" && path.startsWith("/api/media/");
  const retryAfter = media
    ? rateLimit(`media:${userId}`, MEDIA_LIMIT, GENERAL_WINDOW_MS)
    : rateLimit(`api:${userId}`, GENERAL_LIMIT, GENERAL_WINDOW_MS);
  if (retryAfter !== null) return withCsp(tooManyRequests(retryAfter));

  // Route handlers under app/api/collab/ would otherwise call
  // supabase.auth.getUser() again for the same request — a second Supabase
  // Auth round trip to learn what this middleware already verified. Forward
  // it instead: always overwrite, never merge, so an inbound header of the
  // same name from the actual client is discarded rather than trusted.
  return next({ [VERIFIED_USER_HEADER]: userId });
}

export const config = {
  matcher: [
    // Everything except Next's own static asset/image pipeline and the
    // truly static public files — those are never dynamic HTML and need
    // neither a per-request nonce nor the auth/rate-limit logic above.
    "/((?!_next/static|_next/image|favicon\\.ico|icon\\.svg|apple-icon\\.png|theme-init\\.js).*)",
  ],
};
