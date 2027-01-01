// The app's data layer: Supabase, directly.
//
// Every read and write goes straight to Postgres as the signed-in user. There
// is no local database and no sync step — what a device shows is what the
// server has, on the desktop app, in development and on a VPS alike. The
// `stored` sidecar that used to own a local SQLite copy is gone, and with it
// the whole class of "this box is a version behind" bugs.
//
// Anon key only, so Row Level Security decides everything: which folders come
// back, which documents inside them, and whether a write is allowed at all.
// This file never checks permissions itself — a frontend or route-handler check
// would be a second, weaker copy of the rules in supabase/migrations/0003.
// See docs/collaboration.md.
//
// Generated content arrives through lib/generate/save.ts — the CLI authors
// HTML, the app names it and saves it here; nothing here writes files.

import { createClient } from "@/lib/supabase/server";
import { chunkHTML } from "@/lib/search/chunker";
import { MEDIA_SRC } from "./media-src";

export interface LessonEntry {
  id: string;
  slug: string;
  title: string;
  seq: number;
}

// "sheet" is a cheatsheet: stored like the others, but printed rather than
// read in the viewer, and kept out of search (no chunks).
export type Kind = "lesson" | "quiz" | "sheet";

/** Rows the app writes; `id` and the timestamps are ours to supply — the
 *  columns predate this app's schema migrations and carry no defaults. */
const nowISO = () => new Date().toISOString();

// `cause` is the raw Supabase/Postgres error — table, column, constraint and
// RLS policy names in plain text. Logging it and throwing only `message`
// keeps that detail out of every route handler's response body; every caller
// of `fail()` already treats the thrown message as the thing shown to the
// client (see e.g. app/api/tree/route.ts), so this changes nothing about how
// callers use it, only what a caller who isn't supposed to see it learns.
function fail(message: string, cause?: { message: string } | null): never {
  if (cause?.message) console.error(`[vault] ${message}:`, cause.message);
  throw new Error(message);
}

// --- folder resolution --------------------------------------------------------

// Slugs are unique per owner, not globally (notes_folders_owner_slug_key), so a
// slug can name more than one readable folder once folders are shared. Reads
// span all of them; writes pick the caller's own first and fall back to the
// rest, where RLS has the final say. Deterministic, and it means "my
// networking folder" always wins over someone else's.
async function folderIdsBySlug(slug: string): Promise<string[]> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from("notes_folders")
    .select("id,owner_id")
    .eq("deleted", false)
    .eq("slug", slug);
  if (error) fail("folder lookup failed", error);
  const rows = data ?? [];
  rows.sort((a, b) => Number(b.owner_id === user?.id) - Number(a.owner_id === user?.id));
  return rows.map((r) => r.id);
}

async function requireFolderId(slug: string): Promise<string> {
  const [id] = await folderIdsBySlug(slug);
  if (!id) fail("folder not found");
  return id;
}

/**
 * Resolves a folder slug to an id the caller may write to, or null. Generation
 * saves through RLS like any other write, but only after a run has spent
 * minutes of the user's subscription — this is a fail-fast check in front of
 * starting one, using the same `notes_can_write_folder` function RLS itself
 * calls, not a second copy of the rule. `folderIdsBySlug` already orders the
 * caller's own folder first, matching how every other write here resolves a
 * shared slug.
 */
export async function resolveWritableFolderId(slug: string): Promise<string | null> {
  const supabase = await createClient();
  const [id] = await folderIdsBySlug(slug);
  if (!id) return null;
  const { data, error } = await supabase.rpc("notes_can_write_folder", { p_folder: id });
  if (error) {
    console.error("[vault] write-permission check failed:", error.message);
    return null;
  }
  return data ? id : null;
}

// --- tree ---------------------------------------------------------------------

// The tree is read in two steps, and deliberately so.
//
// It used to be one query pair: every readable folder *and* every readable
// document, on every page load, window focus and refresh. That cost grew with
// the whole account while the sidebar showed a list of collapsed folder names —
// the reader waited for thousands of lesson rows to learn that they had eleven
// folders. Documents are now fetched per folder, when one is opened
// (`listFolderDocs`), which is the moment their titles are first visible.
//
// Both queries are RLS-filtered, so no folder needs excluding by hand.

/** Folder names only: the sidebar's first paint. */
export async function listFolders(): Promise<{
  folders: { name: string; displayName: string; stamp: string | null }[];
}> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from("notes_folders")
    .select("slug,name,owner_id")
    .eq("deleted", false)
    .order("slug");
  if (error) fail("tree failed", error);

  // Aggregated in SQL, one round trip, and a failure here is not worth losing
  // the tree over: a null stamp reads as "assume it changed", which costs the
  // client a re-fetch it would have done anyway before this existed.
  const { data: stampRows } = await supabase.rpc("notes_folder_stamps");
  const stamps = new Map<string, string | null>(
    (stampRows ?? []).map((r: { folder_slug: string; stamp: string | null }) => [
      r.folder_slug,
      r.stamp,
    ])
  );

  // A slug names one folder per owner, so a shared folder can collide with the
  // reader's own. They read as one folder everywhere else (`folderIdsBySlug`),
  // so they are one row here too — first occurrence wins the display name,
  // except the reader's own copy always wins over someone else's, matching
  // how a write to a shared slug is resolved.
  const bySlug = new Map<string, { name: string; ownerId: string }>();
  for (const r of data ?? []) {
    const cur = bySlug.get(r.slug);
    if (!cur || (r.owner_id === user?.id && cur.ownerId !== user?.id)) {
      bySlug.set(r.slug, { name: r.name, ownerId: r.owner_id });
    }
  }
  return {
    folders: [...bySlug.entries()].map(([slug, v]) => ({
      name: slug,
      displayName: v.name,
      stamp: stamps.get(slug) ?? null,
    })),
  };
}

/** One folder's documents. Spans every folder the slug resolves to, matching
 *  `loadDoc` — a document readable through a shared folder of the same name is
 *  listed by the same rule that opens it. */
export async function listFolderDocs(
  slug: string
): Promise<{ lessons: LessonEntry[]; quizzes: LessonEntry[]; sheets: LessonEntry[] }> {
  const supabase = await createClient();
  const out: { lessons: LessonEntry[]; quizzes: LessonEntry[]; sheets: LessonEntry[] } = {
    lessons: [],
    quizzes: [],
    sheets: [],
  };
  const folderIds = await folderIdsBySlug(slug);
  // No such folder and no readable folder are the same answer here: an empty
  // one, not an error — the same reason loadDoc refuses to distinguish them.
  if (!folderIds.length) return out;

  const { data, error } = await supabase
    .from("notes_documents")
    .select("doc_key,slug,title,seq,kind")
    .eq("deleted", false)
    .in("folder_id", folderIds)
    .order("seq");
  if (error) fail("folder contents failed", error);

  for (const d of data ?? []) {
    const entry: LessonEntry = { id: d.doc_key, slug: d.slug, title: d.title, seq: d.seq };
    if (d.kind === "quiz") out.quizzes.push(entry);
    else if (d.kind === "sheet") out.sheets.push(entry);
    else out.lessons.push(entry);
  }
  return out;
}

// --- folders ------------------------------------------------------------------

// Idempotent on slug, like the sidecar it replaces: an existing folder of the
// same name is returned rather than duplicated. New folders start private and
// undiscoverable — sharing is an explicit act performed later from the web UI,
// never a default.
//
// A slug column exists precisely so casing/spacing typed by a person doesn't
// have to be thrown away to get one — `displayName` keeps it, and falls back
// to the slug when there is nothing else to preserve.
export async function createFolder(slug: string, displayName: string = slug): Promise<{ ok: boolean }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) fail("sign in required");

  const { data: existing, error: lookupErr } = await supabase
    .from("notes_folders")
    .select("id")
    .eq("deleted", false)
    .eq("slug", slug)
    .eq("owner_id", user.id)
    .limit(1);
  if (lookupErr) fail("folder lookup failed", lookupErr);
  if (existing?.length) return { ok: true };

  const now = nowISO();
  const { error } = await supabase.from("notes_folders").insert({
    id: crypto.randomUUID(),
    slug,
    name: displayName,
    owner_id: user.id,
    visibility: "private",
    discoverable: false,
    join_policy: "request",
    created_at: now,
    updated_at: now,
    version: 1,
    deleted: false,
  });
  if (error) fail("create folder failed", error);
  return { ok: true };
}

// Soft delete, cascading to the folder's documents. Tombstones rather than
// hard deletes: a row that simply vanished would reappear the moment another
// device with an older copy wrote anything, and the collaboration UI still
// needs to tell "removed" apart from "never existed".
export async function deleteFolder(name: string): Promise<{ ok: boolean }> {
  const supabase = await createClient();
  const id = await requireFolderId(name);
  const now = nowISO();

  const { data: docs, error: docErr } = await supabase
    .from("notes_documents")
    .select("id,version")
    .eq("folder_id", id)
    .eq("deleted", false);
  if (docErr) fail("delete folder failed", docErr);

  for (const d of docs ?? []) {
    const { error } = await supabase
      .from("notes_documents")
      .update({ deleted: true, version: d.version + 1, updated_at: now })
      .eq("id", d.id);
    if (error) fail("delete folder failed", error);
  }

  const { data: folder } = await supabase
    .from("notes_folders")
    .select("version")
    .eq("id", id)
    .single();
  const { error } = await supabase
    .from("notes_folders")
    .update({ deleted: true, version: (folder?.version ?? 1) + 1, updated_at: now })
    .eq("id", id);
  if (error) fail("delete folder failed", error);
  return { ok: true };
}

// Display name only — the slug (identity, URLs, the vault directory it maps
// to) never changes, same rule renameDoc uses for a document's title.
export async function renameFolder(slug: string, newName: string): Promise<{ ok: boolean }> {
  if (!newName?.trim()) fail("name required");
  const supabase = await createClient();
  const id = await requireFolderId(slug);
  const { data: folder } = await supabase.from("notes_folders").select("version").eq("id", id).single();
  // Renaming is owner-only (notes_folders_update's `with check` requires
  // notes_can_manage_folder + owner_id = auth.uid()), unlike a document write,
  // which any editor may do. A member without manage rights has this update
  // filtered to zero rows by RLS with no Postgres error — `.select().single()`
  // is what turns that silent no-op into a real failure instead of a false
  // "ok: true" toast for a rename that never happened.
  const { error } = await supabase
    .from("notes_folders")
    .update({ name: newName.trim(), version: (folder?.version ?? 1) + 1, updated_at: nowISO() })
    .eq("id", id)
    .select("id")
    .single();
  if (error) fail("rename folder failed — you may not have permission to rename this folder", error);
  return { ok: true };
}

// --- documents ----------------------------------------------------------------

export async function loadDoc(
  folder: string,
  id: string,
  kind: Kind
): Promise<{ html: string; title: string; meta: unknown }> {
  const supabase = await createClient();
  const folderIds = await folderIdsBySlug(folder);
  if (!folderIds.length) fail(`${kind} not found`);

  const { data: rows } = await supabase
    .from("notes_documents")
    .select("html,title,meta")
    .eq("deleted", false)
    .eq("kind", kind)
    .eq("doc_key", id)
    .in("folder_id", folderIds)
    .limit(1);
  if (!rows?.length) {
    // Indistinguishable from "exists but you may not read it" — deliberately,
    // so a probe can't confirm a private folder's contents.
    fail(`${kind} not found`);
  }
  return { html: rows[0].html, title: rows[0].title, meta: rows[0].meta ?? null };
}

async function findDoc(folder: string, id: string, kind: Kind) {
  const supabase = await createClient();
  const folderIds = await folderIdsBySlug(folder);
  if (!folderIds.length) fail(`${kind} not found`);
  const { data: rows } = await supabase
    .from("notes_documents")
    .select("id,version,folder_id")
    .eq("deleted", false)
    .eq("kind", kind)
    .eq("doc_key", id)
    .in("folder_id", folderIds)
    .limit(1);
  if (!rows?.length) fail(`${kind} not found`);
  return rows[0];
}

export async function deleteDoc(folder: string, id: string, kind: Kind): Promise<{ ok: boolean }> {
  const supabase = await createClient();
  const doc = await findDoc(folder, id, kind);
  const { error } = await supabase
    .from("notes_documents")
    .update({ deleted: true, version: doc.version + 1, updated_at: nowISO() })
    .eq("id", doc.id);
  if (error) fail(`delete ${kind} failed`, error);
  // Chunks are the searchable copy of a deleted document — drop them rather
  // than tombstone them, or search keeps answering with text nobody can open.
  await supabase.from("notes_doc_chunks").delete().eq("document_id", doc.id);
  // The delete already stands; a failed renumber is healed by the next save.
  await resequence(doc.folder_id, kind).catch(() => {});
  return { ok: true };
}

/** Renumbers one folder's live documents of one kind 1..n, closing the gap a
 *  delete leaves. Only `seq` moves: the doc key keeps its old number prefix,
 *  because it is the document's identity (URLs, favorites, open tabs). No
 *  version bump either — seq is not in the chunks, so nothing goes stale. */
async function resequence(folderId: string, kind: Kind): Promise<void> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("notes_documents")
    .select("id,seq")
    .eq("folder_id", folderId)
    .eq("kind", kind)
    .eq("deleted", false)
    .order("seq")
    .order("created_at");
  if (error) fail("renumber failed", error);
  const moves = (data ?? []).flatMap((d, i) => (d.seq === i + 1 ? [] : [{ id: d.id, seq: i + 1 }]));
  const results = await Promise.all(
    moves.map((m) => supabase.from("notes_documents").update({ seq: m.seq }).eq("id", m.id))
  );
  const failed = results.find((r) => r.error);
  if (failed?.error) fail("renumber failed", failed.error);
}

/** Closes any gap in a folder's numbering before a new document is numbered —
 *  heals folders whose deletes predate renumbering. */
export async function resequenceFolder(slug: string, kind: Kind): Promise<void> {
  await resequence(await requireFolderId(slug), kind);
}

// Title only: the document's id, key and slug are its identity and survive a
// rename, matching the sidecar's index-only rename.
export async function renameDoc(
  folder: string,
  id: string,
  kind: Kind,
  newTitle: string
): Promise<{ ok: boolean }> {
  if (!newTitle?.trim()) fail("title required");
  const supabase = await createClient();
  const doc = await findDoc(folder, id, kind);
  const { error } = await supabase
    .from("notes_documents")
    .update({
      title: newTitle,
      // A later save of the same document (saveDoc) must not restore the
      // generated title over the reader's (see
      // 0023_notes_documents_title_pinned.sql).
      title_pinned: true,
      version: doc.version + 1,
      updated_at: nowISO(),
    })
    .eq("id", doc.id);
  if (error) fail(`rename ${kind} failed`, error);
  return { ok: true };
}

export interface SaveInput {
  folder: string;
  kind: Kind;
  /** folder-local key — the flat file stem, e.g. "01-intro" */
  docKey: string;
  slug: string;
  title: string;
  seq: number;
  html: string;
  /** structured data beside the HTML (cheatsheets); undefined leaves it as is */
  meta?: unknown;
}

/** Upserts one document keyed by (folder, kind, docKey) and rebuilds its search
 *  chunks. Returns false when the content was already identical, so the caller
 *  can tell a no-op save from a real one. */
export async function saveDoc(input: SaveInput): Promise<boolean> {
  const supabase = await createClient();
  const folderId = await requireFolderId(input.folder);
  const now = nowISO();

  const { data: rows, error: lookupErr } = await supabase
    .from("notes_documents")
    .select("id,version,html,title,slug,seq,deleted,title_pinned,meta")
    .eq("folder_id", folderId)
    .eq("kind", input.kind)
    .eq("doc_key", input.docKey)
    .limit(1);
  if (lookupErr) fail("save failed", lookupErr);
  const existing = rows?.[0];

  // A title the user renamed in the app wins over the generated one, and only
  // the title: html, slug and seq still come from the save.
  const keepTitle = existing?.title_pinned === true;

  if (
    existing &&
    !existing.deleted &&
    existing.html === input.html &&
    (keepTitle || existing.title === input.title) &&
    existing.slug === input.slug &&
    existing.seq === input.seq &&
    (input.meta === undefined || JSON.stringify(existing.meta) === JSON.stringify(input.meta))
  ) {
    // Identical on both sides: skip, so a repeated save doesn't churn versions and
    // updated_at, and another device doesn't see a phantom edit.
    return false;
  }

  let id = existing?.id ?? crypto.randomUUID();
  const version = (existing?.version ?? 0) + 1;
  if (existing) {
    const { error } = await supabase
      .from("notes_documents")
      .update({
        slug: input.slug,
        ...(keepTitle ? {} : { title: input.title }),
        seq: input.seq,
        html: input.html,
        ...(input.meta === undefined ? {} : { meta: input.meta }),
        updated_at: now,
        version,
        deleted: false,
      })
      .eq("id", id);
    if (error) fail("save failed", error);
  } else {
    // Upsert, not insert: the lookup above and this write are two round trips,
    // so a concurrent save can create the row in between and both callers
    // arrive here believing the document is new. Conflicting on the document's
    // identity turns that second write into an update of the first row instead
    // of a duplicate (0022_notes_documents_unique_doc_key.sql). The returned id
    // is the surviving row's, which is not the generated one when that
    // happened — and it's what the chunks below must be keyed to.
    const { data, error } = await supabase
      .from("notes_documents")
      .upsert(
        {
          id,
          folder_id: folderId,
          kind: input.kind,
          doc_key: input.docKey,
          slug: input.slug,
          title: input.title,
          seq: input.seq,
          html: input.html,
          meta: input.meta ?? null,
          created_at: now,
          updated_at: now,
          version,
          deleted: false,
        },
        { onConflict: "folder_id,kind,doc_key" }
      )
      .select("id")
      .single();
    if (error) fail("save failed", error);
    id = data.id;
  }

  // A cheatsheet is a print-out of lessons already indexed; searching it too
  // would answer every query twice.
  if (input.kind !== "sheet") await writeChunks(id, folderId, input.html, version);
  return true;
}

// --- search index -------------------------------------------------------------

// Replaces a document's chunk set wholesale. Delete-then-insert rather than a
// diff: chunk boundaries move when a lesson is edited, so matching old rows to
// new ones would cost more than rewriting the handful of rows involved.
async function writeChunks(
  documentId: string,
  folderId: string,
  html: string,
  docVersion: number
): Promise<void> {
  const supabase = await createClient();
  const { chunks } = chunkHTML(html);

  const { error: delErr } = await supabase
    .from("notes_doc_chunks")
    .delete()
    .eq("document_id", documentId);
  if (delErr) fail("reindex failed", delErr);
  if (!chunks.length) return;

  const { error } = await supabase.from("notes_doc_chunks").insert(
    chunks.map((c, idx) => ({
      document_id: documentId,
      folder_id: folderId,
      idx,
      doc_version: docVersion,
      topic: c.topic,
      heading: c.heading,
      heading_index: c.headingIndex,
      summary: c.summary,
      keywords: c.keywords,
      body: c.body,
      html: c.html,
    }))
  );
  if (error) fail("reindex failed", error);
}

/**
 * Re-chunks every readable document whose index is missing or built from an
 * older version — documents written by another device, or by an app version
 * that predates the chunk table.
 *
 * Deliberately two-phase: the first pass reads only ids and versions, never
 * `html`. /api/tree calls this on every page load, and pulling every
 * document's full HTML just to discover there is nothing to do would make the
 * common case the expensive one.
 */
export async function reindexStale(limit = 25): Promise<number> {
  const supabase = await createClient();

  const [{ data: docs, error }, { data: chunks, error: chunkErr }] = await Promise.all([
    // Sheets carry no chunks on purpose (see saveDoc); without this they would
    // read as stale forever.
    supabase.from("notes_documents").select("id,folder_id,version").eq("deleted", false).neq("kind", "sheet"),
    supabase.from("notes_doc_chunks").select("document_id,doc_version"),
  ]);
  if (error) fail("reindex failed", error);
  if (chunkErr) fail("reindex failed", chunkErr);

  const indexedAt = new Map<string, number>();
  for (const c of chunks ?? []) indexedAt.set(c.document_id, c.doc_version);

  const stale = (docs ?? [])
    .filter((d) => indexedAt.get(d.id) !== d.version)
    .slice(0, limit);
  if (!stale.length) return 0;

  const { data: bodies, error: bodyErr } = await supabase
    .from("notes_documents")
    .select("id,html")
    .in(
      "id",
      stale.map((d) => d.id)
    );
  if (bodyErr) fail("reindex failed", bodyErr);
  const htmlById = new Map((bodies ?? []).map((b) => [b.id, b.html]));

  let done = 0;
  for (const d of stale) {
    const html = htmlById.get(d.id);
    if (html === undefined) continue;
    await writeChunks(d.id, d.folder_id, html, d.version);
    done++;
  }
  return done;
}

// --- pictures -----------------------------------------------------------------

// Slide pictures used by lessons and cheatsheets (migration 0033): the private
// `notes-media` bucket, one object per picture at `<folder_id>/<sha256>.<ext>`.
// The folder segment is what the bucket's policies check, with the same
// functions as the documents, so a picture is readable exactly where the
// lesson that shows it is. A document refers to one by the app path
// `/api/media/<folder_id>/<file>`, which streams it as the reader.

const MEDIA_BUCKET = "notes-media";

const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * Stores a picture in a folder and returns the path a document uses for it.
 * Named by its content, so saving the same picture again is a no-op — the
 * "already exists" answer is that, not a failure.
 */
export async function saveMedia(folder: string, data: Buffer, ext: string): Promise<string> {
  const { createHash } = await import("crypto");
  const supabase = await createClient();
  const folderId = await requireFolderId(folder);
  const file = `${createHash("sha256").update(data).digest("hex")}.${ext}`;
  const { error } = await supabase.storage
    .from(MEDIA_BUCKET)
    .upload(`${folderId}/${file}`, data, { contentType: MEDIA_TYPES[ext], upsert: false });
  if (error && !/exists|duplicate/i.test(error.message)) fail("picture upload failed", error);
  return `/api/media/${folderId}/${file}`;
}

/**
 * Upload tokens for pictures someone else will store in a folder for the
 * caller — the generator on the VPS, which has no storage credential. Each is
 * signed as the caller (the bucket's policies decide, so only a folder they
 * may write), for one content-named path, and lasts two hours.
 */
export async function signMediaUploads(
  folderId: string,
  pictures: Array<{ data: Buffer; ext: string }>
): Promise<Array<{ file: string; token: string }>> {
  const { createHash } = await import("crypto");
  const supabase = await createClient();
  const files = [...new Set(pictures.map((p) => `${createHash("sha256").update(p.data).digest("hex")}.${p.ext}`))];
  return Promise.all(
    files.map(async (file) => {
      const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUploadUrl(`${folderId}/${file}`);
      if (error || !data?.token) fail("picture upload couldn't be prepared", error);
      return { file, token: data!.token };
    })
  );
}

/** A picture by its document path, as the caller; null when it is not theirs to read. */
export async function readMedia(src: string): Promise<{ data: Buffer; type: string } | null> {
  const m = MEDIA_SRC.exec(src);
  if (!m) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from(MEDIA_BUCKET).download(`${m[1]}/${m[2]}`);
  if (error || !data) return null;
  return { data: Buffer.from(await data.arrayBuffer()), type: MEDIA_TYPES[m[2].split(".").pop()!] };
}
