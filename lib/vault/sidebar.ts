// The reader's own sidebar organisation: groups of folders, and folders hidden
// from the sidebar (supabase/migrations/0037), or whole groups hidden (0041). A view preference of one reader
// — it moves, hides or deletes nothing for anyone else.
//
// The tree speaks in folder slugs and merges same-slug folders into one row
// (lib/vault/store.ts, listFolders), so a preference is read and written per
// slug: written to every folder the slug resolves to, read back from any of
// them. Anon key, RLS decides — the policies keep each reader to their own
// rows, their own groups and folders they can see.

import { createClient } from "@/lib/supabase/server";

export interface SidebarGroup {
  id: string;
  name: string;
  /** Listed under Hidden, with its folders still inside. */
  hidden: boolean;
}

export interface SidebarPrefs {
  groups: SidebarGroup[];
  /** folder slug → where the reader keeps it. Absent: main list, shown. */
  folders: Record<string, { group: string | null; hidden: boolean }>;
}

export const GROUP_NAME_MAX = 60;

class SidebarError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function isSidebarError(err: unknown): err is SidebarError {
  return err instanceof SidebarError;
}

// The raw error names tables and policies; log it, throw only the message the
// reader may see.
function fail(message: string, status: number, cause?: { message?: string; code?: string }): never {
  if (cause) console.error(`[sidebar] ${message}:`, cause.message);
  throw new SidebarError(message, status);
}

export async function readSidebar(): Promise<SidebarPrefs> {
  const supabase = await createClient();
  const [groups, prefs] = await Promise.all([
    supabase.from("notes_folder_groups").select("id,name,hidden").order("name"),
    supabase
      .from("notes_folder_prefs")
      .select("group_id,hidden,notes_folders!inner(slug,deleted)")
      .eq("notes_folders.deleted", false),
  ]);
  if (groups.error) fail("couldn't read your folder groups", 502, groups.error);
  if (prefs.error) fail("couldn't read your folder groups", 502, prefs.error);

  const folders: SidebarPrefs["folders"] = {};
  for (const row of (prefs.data ?? []) as any[]) {
    const slug: string | undefined = row.notes_folders?.slug;
    if (!slug) continue;
    // Same slug, several folders: a group wins over none, hidden over shown —
    // what the reader last set is on every one of them anyway.
    const cur = folders[slug];
    folders[slug] = {
      group: cur?.group ?? row.group_id ?? null,
      hidden: (cur?.hidden ?? false) || !!row.hidden,
    };
  }
  return { groups: (groups.data ?? []) as SidebarGroup[], folders };
}

function cleanName(name: unknown): string {
  const value = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (!value) fail("a group needs a name", 400);
  if (value.length > GROUP_NAME_MAX) fail(`a group name is at most ${GROUP_NAME_MAX} characters`, 400);
  return value;
}

export async function createGroup(name: unknown): Promise<SidebarGroup> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("notes_folder_groups")
    .insert({ name: cleanName(name) })
    .select("id,name,hidden")
    .single();
  if (error?.code === "23505") fail("you already have a group with that name", 400);
  if (error || !data) fail("couldn't create the group", 502, error ?? undefined);
  return data as SidebarGroup;
}

/** Renames the group, hides or shows it, or both. */
export async function updateGroup(id: string, patch: { name?: unknown; hidden?: unknown }): Promise<void> {
  const change: { name?: string; hidden?: boolean } = {};
  if (patch.name !== undefined) change.name = cleanName(patch.name);
  if (patch.hidden !== undefined) {
    if (typeof patch.hidden !== "boolean") fail("hidden must be true or false", 400);
    change.hidden = patch.hidden;
  }
  if (!Object.keys(change).length) fail("nothing to change", 400);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("notes_folder_groups")
    .update(change)
    .eq("id", id)
    .select("id");
  if (error?.code === "23505") fail("you already have a group with that name", 400);
  if (error) fail("couldn't change the group", 502, error);
  if (!data?.length) fail("group not found", 404);
}

/** Its folders go back to the main list; no folder is touched. */
export async function deleteGroup(id: string): Promise<void> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("notes_folder_groups").delete().eq("id", id).select("id");
  if (error) fail("couldn't delete the group", 502, error);
  if (!data?.length) fail("group not found", 404);
}

/**
 * Where the reader keeps one folder. `group` null is the main list. A folder
 * back in the main list and shown holds no row at all.
 */
export async function placeFolder(
  userId: string,
  slug: string,
  place: { group: string | null; hidden: boolean }
): Promise<void> {
  const supabase = await createClient();
  const { data: rows, error } = await supabase
    .from("notes_folders")
    .select("id")
    .eq("deleted", false)
    .eq("slug", slug);
  if (error) fail("couldn't find the folder", 502, error);
  const ids = (rows ?? []).map((r) => r.id as string);
  if (!ids.length) fail("folder not found", 404);

  if (!place.group && !place.hidden) {
    const { error: delError } = await supabase
      .from("notes_folder_prefs")
      .delete()
      .eq("user_id", userId)
      .in("folder_id", ids);
    if (delError) fail("couldn't move the folder", 502, delError);
    return;
  }

  const { error: upError } = await supabase.from("notes_folder_prefs").upsert(
    ids.map((folder_id) => ({
      user_id: userId,
      folder_id,
      group_id: place.group,
      hidden: place.hidden,
      updated_at: new Date().toISOString(),
    })),
    { onConflict: "user_id,folder_id" }
  );
  // The insert policy refuses a group that isn't the reader's own.
  if (upError?.code === "42501") fail("group not found", 404);
  if (upError?.code === "23503") fail("group not found", 404);
  if (upError) fail("couldn't move the folder", 502, upError);
}
