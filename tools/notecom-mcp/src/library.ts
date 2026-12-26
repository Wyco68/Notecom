// The reader's whole library, for any agent: find and read what they have
// learned (the source of truth for projects, reports and slides), and manage
// their folders and documents. Every call runs as the signed-in user, so RLS
// decides what is visible and what may change — a viewer can read a shared
// folder but not rename it; only an owner can share or delete one. Deletes
// are the app's own tombstones, recoverable from the database.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { deleteDoc, deleteFolder, listFolderDocs, loadDoc, readMedia, renameDoc, renameFolder, type Kind } from "@/lib/vault/store";
import { search } from "@/lib/search/search";
import {
  inviteMember,
  listMembers,
  myFolders,
  removeMember,
  setMemberRole,
  updateFolderSettings,
} from "@/lib/collab/folders";
import type { FolderSummary } from "@/lib/collab/types";
import { error, guard, text, type Host, type Result } from "./host";
import { htmlToMarkdown } from "./markdown";
import { splitParts } from "./parts";

const KIND = z.enum(["lesson", "quiz", "sheet"]).describe("lesson, quiz or sheet (cheatsheet)");
const ROLE = z.enum(["editor", "viewer"]);

/** The caller's own folder of that slug first, as every write resolves it. */
async function folderBySlug(slug: string): Promise<FolderSummary> {
  const mine = (await myFolders()).filter((f) => f.slug === slug);
  const found = mine.find((f) => f.myRole === "owner") ?? mine[0];
  if (!found) throw new Error(`No folder "${slug}" that you belong to. Use notecom_list_folders for the slugs.`);
  return found;
}

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

export function registerLibraryTools(server: McpServer, host: Host) {
  const authed = <A>(fn: (args: A) => Promise<Result>) =>
    guard<A>(async (args) => (await host.signedIn()) ?? fn(args));

  // --- reading ---------------------------------------------------------------

  server.registerTool(
    "notecom_list_folders",
    { description: "Every Notecom folder the user belongs to (own and shared): slug, name, your role, visibility, document count.", annotations: READ },
    authed(async () => {
      const folders = await myFolders();
      if (!folders.length) return text("No folders yet.");
      const lines = folders
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((f) => `${f.slug}\t"${f.name}"\trole: ${f.myRole} · ${f.visibility} · ${f.documentCount} doc(s)${f.myRole === "owner" ? "" : ` · owner @${f.ownerUsername}`}`);
      return text(`slug\tname\tdetails\n${lines.join("\n")}`);
    })
  );

  server.registerTool(
    "notecom_list_documents",
    {
      description: "The lessons, quizzes and cheatsheets in a folder, in order, with the ids notecom_read_document takes.",
      inputSchema: { folder: z.string().describe("Folder slug") },
      annotations: READ,
    },
    authed(async ({ folder }) => {
      const docs = await listFolderDocs(folder);
      const fmt = (label: string, list: { id: string; title: string; seq: number }[]) =>
        `${label} (${list.length}):\n${list.map((d) => `  ${d.seq}. ${d.title}\t[${d.id}]`).join("\n") || "  none"}`;
      return text([fmt("Lessons", docs.lessons), fmt("Quizzes", docs.quizzes), fmt("Cheatsheets", docs.sheets)].join("\n"));
    })
  );

  server.registerTool(
    "notecom_read_document",
    {
      description:
        "One saved document in full — the user's own notes, the source of truth for anything built on a course. Markdown by default (headings, lists, tables, callouts, pictures with captions); html gives the stored document exactly. Long documents come in parts: read every part.",
      inputSchema: {
        folder: z.string().describe("Folder slug"),
        id: z.string().describe("Document id from notecom_list_documents or notecom_search"),
        kind: KIND.optional().describe("Default lesson"),
        format: z.enum(["markdown", "html"]).optional(),
        part: z.number().int().min(1).optional(),
      },
      annotations: READ,
    },
    authed(async ({ folder, id, kind, format, part }) => {
      const doc = await loadDoc(folder, id, (kind ?? "lesson") as Kind);
      const body = format === "html" ? doc.html : htmlToMarkdown(doc.html, host.appUrl);
      const parts = splitParts(body);
      const n = part ?? 1;
      if (n > parts.length) return error(`This document has only ${parts.length} part(s).`);
      const head = parts.length > 1 ? `[${doc.title} — part ${n} of ${parts.length}${n < parts.length ? `; read part ${n + 1} next` : ""}]\n\n` : "";
      return text(head + parts[n - 1]);
    })
  );

  server.registerTool(
    "notecom_get_picture",
    {
      description: "A picture from a document, by its stored address (the /api/media/... path in notecom_read_document's output), as an image you can look at or reuse in slides.",
      inputSchema: { src: z.string().describe("/api/media/<folder id>/<file>") },
      annotations: READ,
    },
    authed(async ({ src }) => {
      const path = src.replace(/^https?:\/\/[^/]+/, "");
      const pic = await readMedia(path);
      if (!pic) return error("No such picture, or not one you can read.");
      return { content: [{ type: "image", data: pic.data.toString("base64"), mimeType: pic.type }] };
    })
  );

  server.registerTool(
    "notecom_search",
    {
      description:
        "Search the text of every lesson and quiz the user can read (or one folder), by section. All words must match. Returns the folder, document id and section for each hit; read the document for the full context.",
      inputSchema: {
        query: z.string().min(1),
        folder: z.string().optional().describe("Limit to one folder slug"),
        kind: z.enum(["lesson", "quiz"]).optional(),
        limit: z.number().int().min(1).max(50).optional().describe("Default 15"),
      },
      annotations: READ,
    },
    authed(async ({ query, folder, kind, limit }) => {
      const { results } = await search({ q: query, folder, kind, limit: limit ?? 15 });
      if (!results.length) return text(`No section matches "${query}". Try fewer or different words, or browse with notecom_list_documents.`);
      return text(
        results
          .map((r, i) => `${i + 1}. ${r.folder} / ${r.title} [${r.kind} ${r.id}]\n   ${r.topic}${r.heading && r.heading !== r.topic ? ` › ${r.heading}` : ""}\n   ${r.summary}`)
          .join("\n")
      );
    })
  );

  server.registerTool(
    "notecom_folder_members",
    {
      description: "Who a folder is shared with, and their roles.",
      inputSchema: { folder: z.string().describe("Folder slug") },
      annotations: READ,
    },
    authed(async ({ folder }) => {
      const f = await folderBySlug(folder);
      const { members, total } = await listMembers(f.id, { limit: 50 });
      return text(
        `${f.name} — ${f.visibility}, ${total} member(s)${f.description ? `\n${f.description}` : ""}\n` +
          members.map((m) => `@${m.username}\t${m.role}`).join("\n")
      );
    })
  );

  // --- managing ----------------------------------------------------------------

  server.registerTool(
    "notecom_rename_folder",
    {
      description: "Change a folder's display name (owner only). Its slug stays the same.",
      inputSchema: { folder: z.string().describe("Folder slug"), name: z.string().min(1).max(80) },
      annotations: WRITE,
    },
    authed(async ({ folder, name }) => {
      await renameFolder(folder, name);
      return text(`Folder ${folder} is now named "${name.trim()}".`);
    })
  );

  server.registerTool(
    "notecom_folder_settings",
    {
      description: "Set a folder's visibility (public folders are listed for everyone to find; private ones are not) and/or description. Owner only.",
      inputSchema: {
        folder: z.string().describe("Folder slug"),
        visibility: z.enum(["public", "private"]).optional(),
        description: z.string().max(500).nullable().optional(),
      },
      annotations: DESTRUCTIVE,
    },
    authed(async ({ folder, visibility, description }) => {
      const f = await folderBySlug(folder);
      await updateFolderSettings(f.id, { visibility, description });
      const after = await folderBySlug(folder);
      return text(`${after.name}: ${after.visibility}${after.description ? ` — ${after.description}` : ""}`);
    })
  );

  server.registerTool(
    "notecom_delete_folder",
    {
      description: "Delete a folder and every document in it (owner only). Only when the user has asked for this folder to be deleted, in their own words.",
      inputSchema: { folder: z.string().describe("Folder slug"), confirm_name: z.string().describe("The folder's slug again, as a guard against deleting the wrong one") },
      annotations: DESTRUCTIVE,
    },
    authed(async ({ folder, confirm_name }) => {
      if (confirm_name !== folder) return error("confirm_name must repeat the folder slug exactly.");
      const f = await folderBySlug(folder);
      if (f.myRole !== "owner") return error(`Only the owner (@${f.ownerUsername}) can delete "${f.name}".`);
      await deleteFolder(folder);
      return text(`Deleted folder "${f.name}" and its ${f.documentCount} document(s).`);
    })
  );

  server.registerTool(
    "notecom_rename_document",
    {
      description: "Change a lesson's, quiz's or cheatsheet's title (editors and owners). Its id stays the same, and later saves keep the new title.",
      inputSchema: { folder: z.string(), id: z.string(), kind: KIND.optional(), title: z.string().min(1).max(200) },
      annotations: WRITE,
    },
    authed(async ({ folder, id, kind, title }) => {
      await renameDoc(folder, id, (kind ?? "lesson") as Kind, title.trim());
      return text(`Renamed ${kind ?? "lesson"} ${id} to "${title.trim()}".`);
    })
  );

  server.registerTool(
    "notecom_delete_document",
    {
      description: "Delete one lesson, quiz or cheatsheet (editors and owners); the rest are renumbered. Only when the user has asked for it.",
      inputSchema: { folder: z.string(), id: z.string(), kind: KIND.optional() },
      annotations: DESTRUCTIVE,
    },
    authed(async ({ folder, id, kind }) => {
      const k = (kind ?? "lesson") as Kind;
      const { title } = await loadDoc(folder, id, k);
      await deleteDoc(folder, id, k);
      return text(`Deleted ${k} "${title}" [${id}] from ${folder}.`);
    })
  );

  server.registerTool(
    "notecom_share_folder",
    {
      description: "Invite a Notecom user to a folder by username (they accept in the app), change a member's role, or remove a member. Owner only.",
      inputSchema: {
        folder: z.string().describe("Folder slug"),
        action: z.enum(["invite", "set_role", "remove"]),
        username: z.string().min(1).describe("Their Notecom username, without @"),
        role: ROLE.optional().describe("For invite and set_role; default viewer"),
      },
      annotations: DESTRUCTIVE,
    },
    authed(async ({ folder, action, username, role }) => {
      const f = await folderBySlug(folder);
      const name = username.replace(/^@/, "");
      if (action === "invite") {
        await inviteMember(f.id, name, role ?? "viewer");
        return text(`Invited @${name} to "${f.name}" as ${role ?? "viewer"}; they accept it in Notecom.`);
      }
      const { members } = await listMembers(f.id, { q: name, limit: 50 });
      const member = members.find((m) => m.username.toLowerCase() === name.toLowerCase());
      if (!member) return error(`@${name} is not a member of "${f.name}".`);
      if (action === "set_role") {
        await setMemberRole(f.id, member.userId, role ?? "viewer");
        return text(`@${name} is now ${role ?? "viewer"} in "${f.name}".`);
      }
      await removeMember(f.id, member.userId);
      return text(`Removed @${name} from "${f.name}".`);
    })
  );
}
