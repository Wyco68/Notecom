"use client";

import { useEffect, useState } from "react";
import AuthShell, { AuthFootLink } from "@/components/auth/AuthShell";
import Avatar from "./Avatar";
import type { LinkPreview } from "@/lib/collab/links";

type State =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "invalid" }
  | { kind: "error"; message: string }
  | { kind: "ready"; preview: LinkPreview };

const ROLE_COPY = {
  viewer: "You'll be able to read every note in it.",
  editor: "You'll be able to read, add and change notes in it.",
} as const;

export default function JoinLink({ code }: { code: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const here = `/join/${encodeURIComponent(code)}`;

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(`/api/collab/links/${encodeURIComponent(code)}`, { cache: "no-store" });
        if (!live) return;
        if (res.status === 401) return setState({ kind: "signed-out" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return setState({ kind: "error", message: data.error ?? "couldn't open this link" });
        if (data.status === "invalid") return setState({ kind: "invalid" });
        setState({ kind: "ready", preview: data as LinkPreview });
      } catch {
        if (live) setState({ kind: "error", message: "couldn't reach the server" });
      }
    })();
    return () => {
      live = false;
    };
  }, [code]);

  const open = (slug: string) => window.location.assign(`/vault?folder=${encodeURIComponent(slug)}`);

  async function join() {
    setJoining(true);
    setJoinError(null);
    try {
      const res = await fetch(`/api/collab/links/${encodeURIComponent(code)}`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "couldn't join");
      open(data.slug);
    } catch (err: any) {
      setJoinError(err.message);
      setJoining(false);
    }
  }

  if (state.kind === "loading") {
    return (
      <AuthShell title="Join a shared folder">
        <div className="h-24 animate-pulse rounded-xl bg-ink/[0.04]" aria-label="Loading" />
      </AuthShell>
    );
  }

  if (state.kind === "signed-out") {
    return (
      <AuthShell
        title="You're invited to a shared folder"
        subtitle="Create a free account or sign in, and you'll come straight back here to join."
      >
        <div className="flex flex-col gap-2">
          <a href={`/auth/sign-up?next=${encodeURIComponent(here)}`} className="ui-btn ui-btn-primary w-full">
            Create an account
          </a>
          <a href={`/auth/sign-in?next=${encodeURIComponent(here)}`} className="ui-btn ui-btn-secondary w-full">
            Sign in
          </a>
        </div>
      </AuthShell>
    );
  }

  if (state.kind === "invalid" || state.kind === "error") {
    return (
      <AuthShell
        title={state.kind === "invalid" ? "This link doesn't work any more" : "Couldn't open this link"}
        subtitle={
          state.kind === "invalid"
            ? "Its folder's owner reset it or turned it off. Ask them for a new one."
            : state.message
        }
        footer={<AuthFootLink href="/vault">Go to your notes</AuthFootLink>}
      >
        {null}
      </AuthShell>
    );
  }

  const folder = state.preview.folder!;
  const member = state.preview.status === "member";
  return (
    <AuthShell
      title={folder.name}
      subtitle={
        <>
          Shared by {folder.owner.username ? `@${folder.owner.username}` : "its owner"} · {folder.members}{" "}
          {folder.members === 1 ? "member" : "members"}
        </>
      }
      footer={<AuthFootLink href="/vault">Not now</AuthFootLink>}
    >
      <div className="ui-card mb-5 flex items-start gap-3 p-4">
        <Avatar username={folder.owner.username} avatarUrl={folder.owner.avatarUrl} size={9} />
        <div className="min-w-0 text-sm">
          {folder.description && <p className="mb-2 break-words text-ink">{folder.description}</p>}
          <p className="text-muted">{member ? "You're already a member of this folder." : ROLE_COPY[folder.role]}</p>
        </div>
      </div>
      {joinError && <p className="mb-3 text-sm text-danger">{joinError}</p>}
      {member ? (
        <button onClick={() => open(folder.slug)} className="ui-btn ui-btn-primary w-full">
          Open folder
        </button>
      ) : (
        <button onClick={join} disabled={joining} className="ui-btn ui-btn-primary w-full">
          {joining ? "Joining..." : "Join folder"}
        </button>
      )}
    </AuthShell>
  );
}
