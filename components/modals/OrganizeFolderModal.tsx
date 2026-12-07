"use client";

import { useState } from "react";
import Modal from "./Modal";
import type { SidebarGroup } from "@/lib/vault/sidebar";

const NEW = "__new__";

// Where one folder sits in this reader's sidebar: a group of theirs, the main
// list, or hidden. A view preference only — the copy says so, because
// "hide" next to a shared folder is easy to read as "remove for everyone".
export default function OrganizeFolderModal({
  folder,
  groups,
  current,
  onDone,
  onCancel,
}: {
  folder: { name: string; displayName: string };
  groups: SidebarGroup[];
  current: { group: string | null; hidden: boolean };
  onDone: () => void;
  onCancel: () => void;
}) {
  const [choice, setChoice] = useState<string>(current.group ?? "");
  const [newName, setNewName] = useState("");
  const [hidden, setHidden] = useState(current.hidden);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unchanged = choice === (current.group ?? "") && hidden === current.hidden;
  const canSave = !busy && !unchanged && (choice !== NEW || !!newName.trim());

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      let group: string | null = choice || null;
      if (choice === NEW) {
        const res = await fetch("/api/sidebar/groups", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: newName.trim() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? "couldn't create the group");
        group = data.group.id;
      }
      const res = await fetch(`/api/sidebar/folders/${encodeURIComponent(folder.name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ group, hidden }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "couldn't move the folder");
      onDone();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }

  const option = (value: string, label: string) => (
    <label key={value || "none"} className="ui-row flex cursor-pointer items-center gap-2.5 px-2 py-1.5 text-sm text-ink">
      <input
        type="radio"
        name="folder-group"
        value={value}
        checked={choice === value}
        onChange={() => setChoice(value)}
        className="h-4 w-4 accent-[rgb(var(--accent))]"
      />
      <span className="min-w-0 break-words">{label}</span>
    </label>
  );

  return (
    <Modal title={`Organize “${folder.displayName}”`} onClose={onCancel}>
      <fieldset className="mb-4">
        <legend className="mb-1.5 text-sm font-medium text-ink">Group</legend>
        <div className="ui-scroll -mx-2 max-h-56">
          {option("", "No group")}
          {groups.map((g) => option(g.id, g.name))}
          {option(NEW, "New group")}
        </div>
        {choice === NEW && (
          <input
            autoFocus
            value={newName}
            maxLength={60}
            placeholder="Group name"
            aria-label="New group name"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && save()}
            className="ui-field mt-2"
          />
        )}
      </fieldset>

      <label className="mb-1 flex cursor-pointer items-center gap-2.5 text-sm font-medium text-ink">
        <input
          type="checkbox"
          checked={hidden}
          onChange={(e) => setHidden(e.target.checked)}
          className="h-4 w-4 accent-[rgb(var(--accent))]"
        />
        Hide from the sidebar
      </label>
      <p className="mb-4 pl-[1.625rem] text-xs text-muted">
        Only your sidebar changes. The folder stays under Hidden, in search, and shared as before.
      </p>

      {error && <p className="mb-3 text-xs text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={onCancel} disabled={busy} className="ui-btn ui-btn-sm ui-btn-ghost">
          Cancel
        </button>
        <button onClick={save} disabled={!canSave} className="ui-btn ui-btn-sm ui-btn-primary">
          {busy ? "Saving..." : "Save"}
        </button>
      </div>
    </Modal>
  );
}
