// Invite links (supabase/migrations/0038): a manager's standing invitation,
// carried by a URL. Typed wrappers over the four RPCs — the database decides
// who may create, read and use a link; nothing here checks.

import { createClient } from "@/lib/supabase/server";
import { resolveAvatarUrl } from "./avatar";
import { rpc } from "./folders";

export type LinkRole = "viewer" | "editor";

export interface FolderLinks {
  viewer: string | null;
  editor: string | null;
}

export interface LinkPreview {
  status: "ok" | "member" | "invalid";
  folder?: {
    slug: string;
    name: string;
    description: string | null;
    owner: { username: string | null; avatarUrl: string | null };
    role: LinkRole;
    members: number;
  };
}

export const LINK_CODE = /^[A-Za-z0-9_-]{22}$/;

/** The folder's live link codes, as its managers see them (RLS: managers only). */
export async function folderLinks(folderId: string): Promise<FolderLinks> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("notes_folder_links")
    .select("code,role")
    .eq("folder_id", folderId)
    .is("revoked_at", null);
  if (error) {
    const wrapped = new Error(error.message) as Error & { code?: string };
    wrapped.code = error.code;
    throw wrapped;
  }
  const out: FolderLinks = { viewer: null, editor: null };
  for (const row of data ?? []) out[row.role as LinkRole] = row.code;
  return out;
}

/** The live link for a role — created on first ask, replaced when `reset`. */
export const folderLink = (folderId: string, role: LinkRole, reset = false) =>
  rpc("notes_folder_link", { p_folder: folderId, p_role: role, p_reset: reset }) as Promise<string>;

export const revokeFolderLink = (folderId: string, role: LinkRole) =>
  rpc("notes_revoke_folder_link", { p_folder: folderId, p_role: role }) as Promise<number>;

export async function linkPreview(code: string): Promise<LinkPreview> {
  if (!LINK_CODE.test(code)) return { status: "invalid" };
  const rows = (await rpc("notes_link_preview", { p_code: code })) as any[];
  const row = rows?.[0];
  if (!row || row.status === "invalid") return { status: "invalid" };
  const supabase = await createClient();
  return {
    status: row.status,
    folder: {
      slug: row.folder_slug,
      name: row.folder_name,
      description: row.description ?? null,
      owner: { username: row.owner_username ?? null, avatarUrl: await resolveAvatarUrl(supabase, row.owner_avatar) },
      role: row.role,
      members: row.member_count ?? 0,
    },
  };
}

export async function joinByLink(code: string): Promise<{ status: "joined" | "member"; slug: string }> {
  if (!LINK_CODE.test(code)) {
    const err = new Error("this invite link is no longer valid") as Error & { code?: string };
    err.code = "P0002";
    throw err;
  }
  const rows = (await rpc("notes_join_by_link", { p_code: code })) as any[];
  return { status: rows[0].status, slug: rows[0].folder_slug };
}
