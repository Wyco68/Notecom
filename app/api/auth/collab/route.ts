import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { collabEnabled, createClient } from "@/lib/supabase/server";

// Collaboration account auth: password sign-in with a mandatory email second
// factor, plus sign-up and password reset. Distinct from /api/auth (the local
// Claude Code CLI sign-in) — this identifies a person to other people.
//
// The security model is the whole point of this file:
//   - The password is checked here but NEVER mints a browser session. That
//     check runs against an in-memory cookie jar (`ephemeralClient`), so
//     Supabase's session cookies land in a throwaway map and the caller's real
//     cookies are untouched. A correct password alone gets you nothing.
//   - The ONLY thing that mints a real session is `verifyOtp` on the 8-digit
//     code emailed to the account owner (`createClient` — cookie-bound). So a
//     session requires BOTH factors: password (to trigger the code) and the
//     emailed code (to mint the session). No forgeable "mfa_ok" flag, no
//     middleware gate — the second factor is structural.
//   - Codes, not magic links, for getting in: sign-up and sign-in are typed
//     codes, so nothing ever follows the email's link and the project's Auth
//     "Site URL" is never hit.
//
// Password recovery is the deliberate exception: there is no password to prove
// with, so it runs on the emailed link. `reset` therefore requests it from the
// cookie-bound client (the PKCE verifier must survive in the caller's browser
// or /auth/callback cannot exchange the code), the link lands on
// /auth/callback, and `set-password` writes the new password using the session
// that exchange produced.
//
// Required Supabase email templates: "Confirm signup" and "Magic Link" must
// expose {{ .Token }} (no code, no sign-in), while "Reset Password" keeps the
// default {{ .ConfirmationURL }} link. "Confirm email" must stay ON, and the
// app's /auth/callback URL must be in the project's Redirect URLs.

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// A Supabase server client whose cookies go to an in-memory jar instead of the
// response, so operations that would establish a session (signInWithPassword,
// signUp) validate credentials without persisting one. Used for every step
// that must NOT log the caller in.
function ephemeralClient() {
  const jar = new Map<string, string>();
  return createServerClient(URL!, ANON_KEY!, {
    cookies: {
      getAll() {
        return [...jar].map(([name, value]) => ({ name, value }));
      },
      setAll(list) {
        for (const { name, value } of list) jar.set(name, value);
      },
    },
  });
}

const bad = (msg: string, status = 400) =>
  NextResponse.json({ error: msg }, { status });

// Where the recovery link comes back to. Built from the request so a desktop
// build (localhost) and a hosted reader each get their own origin; both must be
// listed in the project's Redirect URLs.
const recoveryRedirect = (req: NextRequest) =>
  `${req.nextUrl.origin}/auth/callback?next=${encodeURIComponent("/auth/reset?stage=set")}`;

export async function POST(req: NextRequest) {
  if (!collabEnabled()) return bad("accounts are not configured on this server", 501);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return bad("invalid body");
  }
  const action = String(body.action ?? "");
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  const token = String(body.token ?? "").trim();

  switch (action) {
    // --- sign up: create the account, then email a confirmation code ---
    case "signup": {
      if (!email || password.length < 8) {
        return bad("email and a password of at least 8 characters are required");
      }
      const { data, error } = await ephemeralClient().auth.signUp({ email, password });
      if (error) {
        // Two unrelated failures used to arrive as the same flat "could not
        // create the account", which named nothing the caller could act on.
        // Supabase's own message is what identifies the fixable ones — a
        // password under the project's policy, a malformed address, signups
        // disabled, the hourly email cap — and none of them reveal whether an
        // account exists; that answer is the identities check below, which is
        // deliberate and separate. Not being able to reach the auth service at
        // all is different: it arrives as AuthRetryableFetchError carrying the
        // message "{}", so a message is only worth forwarding when it says
        // something. The raw error goes to the server log either way.
        console.error("[auth] signup failed:", error.status, JSON.stringify(error));
        const detail = error.message?.trim();
        return bad(
          detail && !detail.startsWith("{")
            ? detail
            : "the account service is unreachable right now — try again in a minute",
          error.status ?? 400
        );
      }
      // Supabase's own anti-enumeration behaviour: signing an email up again
      // returns 200/no error either way, but ships zero identities when the
      // account already exists and is confirmed — that's the documented signal
      // to tell "already registered" apart from "created". Surfacing it here is
      // a deliberate product choice (an emailed code that will never arrive is
      // a worse experience than "sign in instead"), not an oversight — anyone
      // could already learn the same thing by trying to sign in.
      if (data.user?.identities?.length === 0) {
        return NextResponse.json(
          { error: "an account already exists for that email", code: "email_taken" },
          { status: 409 }
        );
      }
      return NextResponse.json({ ok: true, factor: "signup" });
    }

    // --- sign in step 1: verify the password, then email a login code ---
    case "password": {
      if (!email || !password) return bad("email and password are required");
      const client = ephemeralClient();
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) return bad("invalid email or password", 401);
      // Password is correct but the ephemeral session is discarded. Email the
      // second factor; the session is only minted once it is verified.
      const otp = await client.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false },
      });
      if (otp.error) {
        console.error("[auth] sign-in code failed:", otp.error.status, otp.error.code, otp.error.message);
        // Supabase sends one email a minute per account. Signing in again
        // inside that minute (a reload, Back, a reopened app) is refused even
        // though the code already sent still works, so the reader goes on to
        // the code step and is told how long until a new one can go out. Only
        // the per-account wait names its seconds; the project's hourly email
        // cap shares the same error code but means no email went out.
        const wait = /after (\d+) seconds?/i.exec(otp.error.message ?? "");
        if (otp.error.status === 429 && wait) {
          return NextResponse.json({ ok: true, factor: "email", retryAfter: Number(wait[1]) });
        }
        return otp.error.status === 429
          ? bad("too many emails have been sent — wait a while and try again", 429)
          : bad("we couldn't email your code right now — try again in a minute", 502);
      }
      return NextResponse.json({ ok: true, factor: "email" });
    }

    // --- step 2 (sign in OR sign up): the emailed code mints the session ---
    case "verify": {
      if (!email || !/^\d{4,10}$/.test(token)) return bad("email and the emailed code are required");
      const type = body.factor === "signup" ? "signup" : "email";
      const supabase = await createClient(); // cookie-bound: this sets the session
      const { error } = await supabase.auth.verifyOtp({ email, token, type });
      if (error) return bad("invalid or expired code", 401);
      return NextResponse.json({ ok: true });
    }

    // --- reset step 1: email a recovery link (also how a magic-link-only
    //     account gets its first password) ---
    case "reset": {
      if (!email) return bad("email is required");
      // Cookie-bound on purpose, unlike every other pre-session step: this
      // stores the PKCE code verifier in the caller's browser, and without it
      // /auth/callback cannot exchange the link's code. It mints no session.
      const supabase = await createClient();
      // `resetPasswordForEmail` reports failure in `error`, it does not throw —
      // the old `.catch(() => {})` therefore swallowed nothing, and a mail
      // provider refusing the send (unverified sender domain, SMTP down) still
      // answered "check your inbox" for an email that never left. An unknown
      // address is not an error here (Supabase answers 200 without sending), so
      // anything that does come back is a delivery problem worth saying so.
      // It can hint that the address has an account; sign-up already answers
      // that question on purpose (see "email_taken" above), so this is no
      // new leak.
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: recoveryRedirect(req),
      });
      if (error) {
        console.error("[auth] recovery email failed:", error.status, error.message);
        return bad(
          error.status === 429
            ? "too many reset emails — wait a few minutes and try again"
            : "we couldn't send the reset email right now — try again later",
          error.status === 429 ? 429 : 502
        );
      }
      return NextResponse.json({ ok: true, factor: "recovery" });
    }

    // --- reset step 2: the recovery link has already been exchanged for a
    //     session by /auth/callback; write the new password with it ---
    case "set-password": {
      if (password.length < 8) {
        return bad("a password of at least 8 characters is required");
      }
      const supabase = await createClient();
      const { data } = await supabase.auth.getUser();
      if (!data.user) return bad("the recovery link has expired — request a new one", 401);
      const { error } = await supabase.auth.updateUser({ password });
      if (error) return bad("could not set the password", 400);
      return NextResponse.json({ ok: true });
    }

    default:
      return bad("unknown action");
  }
}
