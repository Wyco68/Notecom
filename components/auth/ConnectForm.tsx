"use client";

import { useState } from "react";
import AuthShell, { AuthFootLink } from "@/components/auth/AuthShell";
import { collabAuth, recentCodeNotice } from "@/lib/auth/collab";

// The connector's consent step (app/oauth/authorize): what is asking, where it
// returns to, what it may do — then the app's own sign-in, password first and
// the emailed code second. The password step is /api/auth/collab's and mints
// nothing; the code goes to /api/oauth/authorize, which mints a session for
// the connector alone (never this browser's) and answers with the redirect
// back to the app that asked.

export default function ConnectForm({
  clientName,
  returnHost,
  knownHost,
  request,
  denyUrl,
}: {
  clientName: string;
  returnHost: string;
  /** The return address is Claude's own or this computer's. */
  knownHost: boolean;
  /** The authorization request's query string, checked again on approval. */
  request: string;
  denyUrl: string;
}) {
  const [step, setStep] = useState<"password" | "code" | "done">("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submitPassword() {
    if (!email.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      const { retryAfter } = await collabAuth("password", { email: email.trim(), password });
      setNotice(recentCodeNotice(retryAfter));
      setStep("code");
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitCode() {
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/oauth/authorize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), token: code.trim(), request }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.redirect !== "string") throw new Error(data.error || `request failed (${res.status})`);
      setStep("done");
      window.location.assign(data.redirect);
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }

  const subtitle =
    step === "password" ? (
      <>
        <span className="font-medium text-ink">{clientName}</span> wants to use your Notecom library. Sign in to connect
        it.
      </>
    ) : step === "code" ? (
      `Enter the 8-digit code sent to ${email}.`
    ) : (
      `Connected. Returning to ${returnHost}…`
    );

  return (
    <AuthShell
      title="Connect to Notecom"
      subtitle={subtitle}
      footer={
        step !== "done" && (
          <>
            <a
              href={denyUrl}
              className="ui-focus self-start rounded text-accent transition-colors duration-150 ease-out hover:text-accent/80"
            >
              Don&apos;t connect
            </a>
            <AuthFootLink href="/auth/reset">Forgot password?</AuthFootLink>
          </>
        )
      }
    >
      {step === "password" && (
        <div className="mb-6 rounded-lg border border-line bg-paper px-4 py-3 text-sm text-ink-2">
          <p>
            It returns you to <span className="font-medium text-ink">{returnHost}</span>. Continue only if you started
            this there.
          </p>
          {!knownHost && (
            <p className="mt-2 font-medium text-ink">
              This isn&apos;t a Claude app or one on your computer. Connect it only if you know and trust {returnHost}.
            </p>
          )}
          <p className="mt-3 text-muted">Once connected, it can:</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-5">
            <li>read and search every folder you can open</li>
            <li>create folders, rename things and save new lessons</li>
            <li>delete, share or make a folder public, only when you ask it to</li>
          </ul>
        </div>
      )}

      {step === "password" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitPassword();
          }}
        >
          <input
            autoFocus
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            aria-label="Email"
            className="ui-field mb-3"
          />
          <input
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            aria-label="Password"
            className="ui-field mb-3"
          />
          {error && (
            <p role="alert" className="mb-3 text-xs text-danger">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy || !email.trim() || !password} className="ui-btn ui-btn-primary w-full">
            {busy ? "Checking..." : "Continue"}
          </button>
        </form>
      ) : step === "code" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitCode();
          }}
        >
          <input
            autoFocus
            inputMode="numeric"
            required
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="12345678"
            aria-label="Emailed code"
            className="ui-field mb-3 text-center font-mono text-lg tracking-[0.3em]"
          />
          {notice && (
            <p role="status" className="mb-3 text-xs text-muted">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="mb-3 text-xs text-danger">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy || !code.trim()} className="ui-btn ui-btn-primary w-full">
            {busy ? "Verifying..." : "Verify and connect"}
          </button>
          <button
            type="button"
            onClick={() => {
              setStep("password");
              setCode("");
              setError(null);
            }}
            className="ui-focus mt-4 w-full rounded text-center text-sm text-accent transition-colors duration-150 ease-out hover:text-accent/80"
          >
            Back
          </button>
        </form>
      ) : null}
    </AuthShell>
  );
}
