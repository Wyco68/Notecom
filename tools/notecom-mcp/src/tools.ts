// The tools both transports serve: the reader's library (library.ts) plus
// status, the lesson contract, and filing a lesson. The stdio server
// (server.ts) adds the two that read lecture files on this machine; the
// connector (http.ts) serves exactly these.
//
// Saving is the app's filing half of a /lect run — the same contract check
// (lib/generate/validate.ts), naming and numbering (lib/generate/save.ts) and
// Supabase writes (lib/vault/store.ts), as the signed-in user under RLS. No
// service key, no AI calls.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { checkNewLesson, extractHtml, titleOf } from "@/lib/generate/validate";
import { saveGenerated } from "@/lib/generate/save";
import { createFolder, listFolderDocs, resolveWritableFolderId } from "@/lib/vault/store";
import { slugify } from "@/lib/vault/slug";
import type { Picture } from "@/lib/generate/runner";
import { error, guard, text, type Host, type Result } from "./host";
import { registerLibraryTools } from "./library";

export function registerTools(server: McpServer, host: Host) {
  const authed = <A>(fn: (args: A) => Promise<Result>) => guard<A>(async (args) => (await host.signedIn()) ?? fn(args));

  server.registerTool(
    "notecom_status",
    {
      description: "Who the Notecom MCP server is signed in as, and what it can reach.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guard(async () => text(await host.status()))
  );

  server.registerTool(
    "notecom_lesson_rules",
    {
      description:
        "The lesson contract every Notecom lesson follows: teaching guidelines, HTML output contract and lesson template. Read once before writing the first lesson.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guard(async () => {
      const docs = ["teaching-guidelines.md", "html-output-contract.md", "lesson-template.md"];
      const parts = await Promise.all(docs.map(async (d) => `===== docs/${d} =====\n${await host.readDoc(d)}`));
      return text([host.rulesNote, ...parts].filter(Boolean).join("\n\n"));
    })
  );

  server.registerTool(
    "notecom_create_folder",
    {
      description: "Create a private Notecom folder (or reuse the user's own folder of the same name). Returns its slug.",
      inputSchema: { name: z.string().min(1).max(80).describe("Display name, e.g. \"Information Systems\"") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    authed(async ({ name }) => {
      const slug = slugify(name);
      await createFolder(slug, name.trim());
      return text(`Folder ready: ${slug}`);
    })
  );

  const sources = host.sources;
  const saveShape = {
    folder: z.string().describe("Folder slug"),
    html: z.string().min(1).describe("The complete lesson HTML, starting at its <h1>"),
    allow_duplicate: z.boolean().optional().describe("Save even if the folder already has a lesson with this title"),
    ...(sources ? { source_id: z.string().optional().describe("From notecom_read_source; needed for slide pictures") } : {}),
  };

  server.registerTool(
    "notecom_save_lesson",
    {
      description:
        "Check a lesson against the Notecom HTML contract and, if it passes, save it as the next lesson in the folder (named and numbered by the app)" +
        (sources ? ", uploading the slide pictures it places" : "") +
        ". On violations nothing is saved and the list comes back: fix exactly those and call again with the complete HTML.",
      inputSchema: saveShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    authed(async (args: { folder: string; html: string; allow_duplicate?: boolean; source_id?: string }) => {
      const { folder, html, allow_duplicate, source_id } = args;
      const offered = source_id && sources ? await sources.pictures(source_id) : new Map<string, () => Promise<Picture>>();
      if (!offered) return error(`Unknown source_id ${source_id}: read the file again with notecom_read_source.`);

      const doc = extractHtml(html) ?? html.trim();
      const violations = checkNewLesson(doc, new Set(offered.keys()));
      if (violations.length) {
        return text(
          `NOT SAVED — the lesson breaks the contract. Fix exactly these, then save the complete HTML again:\n${violations.map((v) => `- ${v}`).join("\n")}`
        );
      }

      if (!(await resolveWritableFolderId(folder))) {
        return error(`Folder "${folder}" doesn't exist or you can't write to it. Use notecom_list_folders / notecom_create_folder.`);
      }
      const title = titleOf(doc);
      const { lessons } = await listFolderDocs(folder);
      const same = lessons.find((l) => l.title.trim().toLowerCase() === title.toLowerCase());
      if (same && !allow_duplicate) {
        return text(
          `NOT SAVED — "${folder}" already has lesson ${same.seq}. ${same.title} [${same.id}]. Skip this source, or pass allow_duplicate: true if the user wants a second copy.`
        );
      }

      const used = new Map<string, Picture>();
      for (const m of doc.matchAll(/<img\s[^>]*\bsrc="([^"]+)"/g)) {
        const load = offered.get(m[1]);
        if (load && !used.has(m[1])) used.set(m[1], await load());
      }

      const saved = await saveGenerated(folder, "lect", doc, used);
      const after = await listFolderDocs(folder);
      const seq = after.lessons.find((l) => l.id === saved.id)?.seq;
      if (source_id && sources) await sources.done(source_id);
      return text(`SAVED lesson ${seq ?? "?"}. ${saved.title} [${saved.id}] in ${folder}, with ${used.size} picture(s).`);
    })
  );

  registerLibraryTools(server, host);
}
