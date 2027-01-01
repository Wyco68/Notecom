"use client";

import { useState } from "react";
import type { Folder, FolderDocs, LessonRef } from "@/lib/vault/types";
import type { SidebarGroup, SidebarPrefs } from "@/lib/vault/sidebar";
import FileTreeNode from "./FileTreeNode";
import FolderGroup from "./FolderGroup";
import { SkeletonRows } from "../layout/Skeleton";
import ConfirmModal from "../modals/ConfirmModal";
import RenameModal from "../modals/RenameModal";
import OrganizeFolderModal from "../modals/OrganizeFolderModal";
import EditIcon from "../icons/EditIcon";
import EyeIcon from "../icons/EyeIcon";
import EyeOffIcon from "../icons/EyeOffIcon";
import TrashIcon from "../icons/TrashIcon";
import { useToast } from "../toast/ToastProvider";

// The folder list, arranged the way this reader keeps it (lib/vault/sidebar.ts):
// their groups first, then the folders in no group, then Hidden — closed by
// default, so a hidden folder or group is out of the way but never out of reach. With
// no groups and nothing hidden it is the plain list it always was.

const NO_PREFS: SidebarPrefs = { groups: [], folders: {} };

export default function FileTree({
  folders,
  docs,
  selected,
  sidebar,
  favorites,
  onSelect,
  onOpen,
  onToggleFavorite,
  onChanged,
  onSidebarChanged,
  onManage,
}: {
  folders: Folder[] | null;
  /** folder name → its documents, for folders that have been fetched. */
  docs: Record<string, FolderDocs>;
  selected: LessonRef | null;
  /** The reader's groups and where each folder sits; null while loading or
   *  when there are no accounts on this server (then: a plain list). */
  sidebar: SidebarPrefs | null;
  /** Keys of starred files, as `kind:folder:id`. */
  favorites: Set<string>;
  onSelect: (ref: LessonRef) => void;
  /** A folder was opened — fetch its documents if they aren't held yet. */
  onOpen: (name: string) => void;
  onToggleFavorite: (ref: LessonRef, title: string) => void;
  onChanged: () => void;
  /** A group or a folder's place changed — re-read the arrangement. */
  onSidebarChanged: () => void;
  /** Show a folder's sharing console in place. Absent → navigate to its page. */
  onManage?: (slug: string) => void;
}) {
  const [organizing, setOrganizing] = useState<Folder | null>(null);
  const [renaming, setRenaming] = useState<SidebarGroup | null>(null);
  const [deleting, setDeleting] = useState<SidebarGroup | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  if (!folders) {
    return <SkeletonRows rows={6} />;
  }

  if (folders.length === 0) {
    return <p className="px-2 py-1 text-sm text-muted">No folders yet.</p>;
  }

  const prefs = sidebar ?? NO_PREFS;
  const placeOf = (f: Folder) => prefs.folders[f.name] ?? { group: null, hidden: false };
  const knownGroup = new Set(prefs.groups.map((g) => g.id));

  // Wrapped so the top-level folders can stagger in as the tree arrives. The
  // delay is capped: past the first handful the wait would cost readability
  // rather than buying any sense of sequence.
  const node = (folder: Folder, i: number) => (
    <div
      key={folder.name}
      style={{ animationDelay: `${Math.min(i, 8) * 25}ms` }}
      className="ui-rise"
    >
      <FileTreeNode
        folder={folder}
        docs={docs[folder.name]}
        selected={selected}
        favorites={favorites}
        onSelect={onSelect}
        onOpen={onOpen}
        onToggleFavorite={onToggleFavorite}
        onChanged={onChanged}
        onManage={onManage}
        onOrganize={sidebar ? setOrganizing : undefined}
      />
    </div>
  );

  const hidden: Folder[] = [];
  const loose: Folder[] = [];
  const grouped = new Map<string, Folder[]>(prefs.groups.map((g) => [g.id, []]));
  for (const folder of folders) {
    const place = placeOf(folder);
    if (place.hidden) hidden.push(folder);
    else if (place.group && knownGroup.has(place.group)) grouped.get(place.group)!.push(folder);
    else loose.push(folder);
  }

  async function confirmRenameGroup(name: string) {
    const group = renaming!;
    const res = await fetch(`/api/sidebar/groups/${group.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? "couldn't rename the group");
    setRenaming(null);
    onSidebarChanged();
  }

  async function confirmDeleteGroup() {
    const group = deleting!;
    setBusy(true);
    try {
      const res = await fetch(`/api/sidebar/groups/${group.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "couldn't delete the group");
      toast.success(`Deleted group "${group.name}". Its folders are back in the main list.`);
      setDeleting(null);
      onSidebarChanged();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function setGroupHidden(group: SidebarGroup, hidden: boolean) {
    setBusy(true);
    try {
      const res = await fetch(`/api/sidebar/groups/${group.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "couldn't change the group");
      toast.success(hidden ? `"${group.name}" is now under Hidden.` : `"${group.name}" is back in the sidebar.`);
      onSidebarChanged();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  const groupActions = (group: SidebarGroup) => (
    <>
      <button
        onClick={() => setGroupHidden(group, !group.hidden)}
        disabled={busy}
        title={group.hidden ? "Show group" : "Hide group"}
        aria-label={`${group.hidden ? "Show" : "Hide"} group ${group.name}`}
        className="ui-icon-btn ui-reveal mr-1 h-5 w-5"
      >
        {group.hidden ? <EyeIcon className="h-3.5 w-3.5" /> : <EyeOffIcon className="h-3.5 w-3.5" />}
      </button>
      <button
        onClick={() => setRenaming(group)}
        title="Rename group"
        aria-label={`Rename group ${group.name}`}
        className="ui-icon-btn ui-reveal mr-1 h-5 w-5"
      >
        <EditIcon className="h-3.5 w-3.5" />
      </button>
      <button
        onClick={() => setDeleting(group)}
        title="Delete group"
        aria-label={`Delete group ${group.name}`}
        className="ui-icon-btn ui-icon-btn-danger ui-reveal mr-1 h-5 w-5"
      >
        <TrashIcon className="h-3.5 w-3.5" />
      </button>
    </>
  );

  const groupSection = (group: SidebarGroup) => {
    const list = grouped.get(group.id) ?? [];
    return (
      <FolderGroup key={group.id} id={group.id} label={group.name} count={list.length} actions={groupActions(group)}>
        {list.length ? list.map(node) : <p className="py-1 pl-7 text-xs text-muted">No folders in this group.</p>}
      </FolderGroup>
    );
  };

  const shownGroups = prefs.groups.filter((g) => !g.hidden);
  const hiddenGroups = prefs.groups.filter((g) => g.hidden);
  const hiddenCount = hiddenGroups.reduce((n, g) => n + (grouped.get(g.id)?.length ?? 0), hidden.length);

  return (
    <div>
      {shownGroups.map(groupSection)}
      {loose.map((folder, i) => node(folder, i + shownGroups.length))}
      {(hidden.length > 0 || hiddenGroups.length > 0) && (
        <FolderGroup id="hidden" label="Hidden" count={hiddenCount} defaultOpen={false}>
          {hiddenGroups.length > 0 && <div className="pl-3">{hiddenGroups.map(groupSection)}</div>}
          {hidden.map(node)}
        </FolderGroup>
      )}

      {organizing && (
        <OrganizeFolderModal
          folder={organizing}
          groups={prefs.groups}
          current={placeOf(organizing)}
          onCancel={() => setOrganizing(null)}
          onDone={() => {
            setOrganizing(null);
            onSidebarChanged();
          }}
        />
      )}
      {renaming && (
        <RenameModal
          title="Rename group"
          label="Group name"
          initialValue={renaming.name}
          onRename={confirmRenameGroup}
          onCancel={() => setRenaming(null)}
        />
      )}
      {deleting && (
        <ConfirmModal
          title="Delete group"
          message={`Delete the group "${deleting.name}"? Its folders move back to the main list. No folder or note is deleted.`}
          confirmLabel="Delete group"
          busy={busy}
          onConfirm={confirmDeleteGroup}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
