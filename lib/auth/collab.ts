// Thin client for /api/auth/collab. The security lives on the server (see the
// route): the browser only drives a two-step flow — password/email → the
// emailed 8-digit code — and never holds a session until the code is verified.
// Password recovery is the one link-based flow: `reset` emails it, the link
// lands on /auth/callback, and `set-password` finishes there.

export type CollabAction =
  | "signup"
  | "password"
  | "verify"
  | "reset"
  | "set-password";

/** Same as Error, plus the route's machine-readable `code` when it sent one —
 *  `"email_taken"` is the only one a caller currently branches on. */
export class CollabAuthError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

export async function collabAuth(
  action: CollabAction,
  payload: Record<string, unknown>
): Promise<{ retryAfter?: number }> {
  const res = await fetch("/api/auth/collab", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...payload }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new CollabAuthError(data.error || `request failed (${res.status})`, data.code);
  }
  return res.json().catch(() => ({}));
}

/** Shown on the code step when no new email went out because one was sent
 *  within the last minute (`retryAfter` from the `password` action). */
export function recentCodeNotice(retryAfter?: number): string | null {
  if (!retryAfter) return null;
  return `We emailed you less than a minute ago, so use the code from that email. If you don't have one, go back and sign in again in ${retryAfter} second${retryAfter === 1 ? "" : "s"}.`;
}

/** A relative next-path is safe to redirect to; anything else falls back to
 *  the vault, so a crafted `?next=` can't become an open redirect. */
export function safeNext(next: string | null): string {
  return next && next.startsWith("/") ? next : "/vault";
}
