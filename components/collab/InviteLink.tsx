"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "../toast/ToastProvider";
import ConfirmModal from "../modals/ConfirmModal";

type Role = "viewer" | "editor";
type Links = Record<Role, string | null>;

// What each kind of link lets a stranger who holds it do — said before the
// link exists, because creating it is the grant.
const GRANTS: Record<Role, string> = {
  viewer: "Anyone with the link can join and read every note here. Someone without an account signs up first and comes straight back.",
  editor: "Anyone with the link can join and add, change or delete notes here. Share it only with people you'd make editors.",
};

/**
 * A folder's invite links, in its share console: one per role, copied any
 * time, reset when it leaked, turned off when sharing is done. Managers only
 * (the database refuses anyone else; the console doesn't render this for them).
 */
export default function InviteLink({ base }: { base: string }) {
  const toast = useToast();
  const [links, setLinks] = useState<Links | null>(null);
  const [role, setRole] = useState<Role>("viewer");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"reset" | "off" | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`${base}/link`, { cache: "no-store" });
    if (res.ok) setLinks((await res.json()).links);
  }, [base]);

  useEffect(() => {
    load();
  }, [load]);

  const code = links?.[role] ?? null;
  const url = code ? `${window.location.origin}/join/${code}` : "";

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Link copied.");
    } catch {
      toast.error("Couldn't copy — select the link and copy it yourself.");
    }
  }

  async function create(reset: boolean) {
    setBusy(true);
    try {
      const res = await fetch(`${base}/link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role, reset }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "couldn't make the link");
      setLinks((cur) => ({ ...(cur ?? { viewer: null, editor: null }), [role]: data.code }));
      await copy(`${window.location.origin}/join/${data.code}`);
      if (reset) toast.success("The old link no longer works.");
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      const res = await fetch(`${base}/link?role=${role}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "couldn't turn the link off");
      setLinks((cur) => ({ ...(cur ?? { viewer: null, editor: null }), [role]: null }));
      toast.success("Link turned off. Members who joined with it stay members.");
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  return (
    <div>
      <div role="radiogroup" aria-label="What the link lets people do" className="mb-3 inline-flex rounded-lg border border-line p-0.5">
        {(["viewer", "editor"] as Role[]).map((r) => (
          <button
            key={r}
            role="radio"
            aria-checked={role === r}
            onClick={() => setRole(r)}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors duration-150 ease-out ${
              role === r ? "bg-accent/10 text-accent-strong" : "text-ink-2 hover:text-ink"
            }`}
          >
            {r === "viewer" ? "Can read" : "Can edit"}
          </button>
        ))}
      </div>
      <p className="mb-3 text-xs text-muted">{GRANTS[role]}</p>

      {!links ? (
        <div className="h-9 animate-pulse rounded-lg bg-ink/[0.04]" />
      ) : code ? (
        <>
          <div className="flex gap-2">
            <input
              readOnly
              value={url}
              aria-label="Invite link"
              onFocus={(e) => e.currentTarget.select()}
              className="ui-field ui-field-sm min-w-0 flex-1 font-mono text-xs"
            />
            <button onClick={() => copy(url)} className="ui-btn ui-btn-sm ui-btn-primary shrink-0">
              Copy
            </button>
          </div>
          <div className="mt-2 flex gap-1">
            <button disabled={busy} onClick={() => setConfirm("reset")} className="ui-btn ui-btn-xs ui-btn-ghost">
              Reset link
            </button>
            <button disabled={busy} onClick={() => setConfirm("off")} className="ui-btn ui-btn-xs ui-btn-ghost">
              Turn off
            </button>
          </div>
        </>
      ) : (
        <button disabled={busy} onClick={() => create(false)} className="ui-btn ui-btn-sm ui-btn-primary">
          {busy ? "Making link..." : "Create and copy link"}
        </button>
      )}

      {confirm && (
        <ConfirmModal
          title={confirm === "reset" ? "Reset invite link" : "Turn off invite link"}
          message={
            confirm === "reset"
              ? "The current link stops working and a new one is copied. People who already joined stay members."
              : "The link stops working. People who already joined stay members; remove them below if you need to."
          }
          confirmLabel={confirm === "reset" ? "Reset link" : "Turn off"}
          busyLabel={confirm === "reset" ? "Resetting..." : "Turning off..."}
          busy={busy}
          onConfirm={() => (confirm === "reset" ? create(true) : turnOff())}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
