// Notecom MCP server for this machine (stdio): the signed-in reader's
// Notecom library for any local agent — Claude Code in any project and the
// desktop app. The shared tools (tools.ts) read, search and manage folders and
// documents and file lessons; this server adds the two that read lecture files
// on this machine, so a lesson can carry its slide pictures.
//
// Claude authors a lesson in its own session, from a file it read in full
// here. Signed in with the session `npm run login` saved (supabase.ts); RLS
// decides every read and write. No files written outside its own staging
// folder. The same tools reach claude.ai through the app's connector
// (http.ts, app/api/mcp).

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { z } from "zod";
import { IMAGE_EXT } from "@/lib/generate/media";
import { APP_URL, currentUser, SESSION_FILE } from "./supabase";
import { error, guard, text, type Host } from "./host";
import { instructions } from "./instructions";
import { registerTools } from "./tools";
import { DOWNLOADS, dropSource, findSources, openSource, pictureList, sourceById, sweepStaging } from "./sources";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const LOGIN_CMD = `npm --prefix ${path.join(REPO, "tools/notecom-mcp")} run login`;

const host: Host = {
  appUrl: APP_URL,
  async signedIn() {
    return (await currentUser()) ? null : error(`Not signed in to Notecom. Ask the user to run this in their own terminal, then try again:\n${LOGIN_CMD}`);
  },
  async status() {
    const user = await currentUser();
    if (!user) return `Not signed in. The user must run, in their own terminal:\n${LOGIN_CMD}`;
    return `Signed in as ${user.email}.\nSources folder: ${DOWNLOADS}\nSession file: ${SESSION_FILE}`;
  },
  readDoc: (name) => readFile(path.join(REPO, "docs", name), "utf8"),
  sources: {
    async pictures(id) {
      const source = await sourceById(id);
      if (!source) return null;
      return new Map(
        source.pictures.map((p) => [
          p.name,
          async () => ({ data: await readFile(p.path), ext: IMAGE_EXT[p.mime], width: p.width, height: p.height }),
        ])
      );
    },
    done: dropSource,
  },
};

const server = new McpServer({ name: "notecom", version: "0.3.0" }, { instructions: instructions("stdio") });

server.registerTool(
  "notecom_find_sources",
  {
    description:
      "Find lecture files (PDF, PPTX, DOCX, ...) on this machine about a subject, by file name, folder name and first-page text. Returns them in teaching order (week/chapter/lecture number), with re-saved variants folded under one entry.",
    inputSchema: {
      query: z.string().describe("The subject, e.g. \"information systems\" or \"HCI\""),
      dir: z.string().optional().describe(`Folder to search; default ${DOWNLOADS}`),
      include_images: z.boolean().optional().describe("Also match picture files (photos of slides). Default false."),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  guard(async ({ query, dir, include_images }) => {
    const root = dir ? path.resolve(dir.replace(/^~(?=$|\/)/, process.env.HOME ?? "~")) : DOWNLOADS;
    const { named, mentioned } = await findSources(query, root, include_images ?? false);
    if (!named.length && !mentioned.length) return text(`No lecture files about "${query}" under ${root}.`);
    const fmt = (list: typeof named) =>
      list
        .map((c, i) => {
          const kb = Math.round(c.size / 1024);
          const variants = c.variants.length ? `\n     variants (skip): ${c.variants.map((v) => path.basename(v)).join(", ")}` : "";
          return `${i + 1}. ${c.path}\n     order: ${c.order ?? "?"} · ${kb} KB · ${c.modified} · ${c.matched.join("; ")}${variants}`;
        })
        .join("\n");
    const out = [
      named.length
        ? `NAMED for "${query}" (${named.length}) — the course's files, in teaching order:\n${fmt(named)}`
        : `No file or folder is named for "${query}".`,
      mentioned.length
        ? `ONLY MENTION "${query}" in their first pages (${mentioned.length}), most mentions first. A mention or two is usually a cover page or a different course: use one only after its content shows it is a lecture on this subject${named.length ? ", and only if the user's request needs more than the named files" : ""}:\n${fmt(mentioned.slice(0, 15))}`
        : "",
    ];
    return text(out.filter(Boolean).join("\n\n"));
  })
);

server.registerTool(
  "notecom_read_source",
  {
    description:
      "Read one lecture file in full: its complete Markdown conversion (markitdown, nothing summarised), in parts of about 10k tokens at slide/page boundaries, plus the list of its slide pictures. Call again with part=2, 3, ... until every part is read. Returns a source_id for notecom_save_lesson.",
    inputSchema: {
      path: z.string().describe("Absolute path of the file"),
      part: z.number().int().min(1).optional().describe("Which part (default 1)"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  guard(async ({ path: file, part }) => {
    const source = await openSource(file);
    const n = part ?? 1;
    if (n > source.parts.length) return error(`${source.name} has only ${source.parts.length} part(s).`);
    const head =
      `source_id: ${source.id}\nfile: ${source.file}\npart ${n} of ${source.parts.length}` +
      (n < source.parts.length ? ` — read part ${n + 1} next; do not write the lesson before every part is read` : " — this is the last part") +
      "\n";
    const pics = n === 1 ? `\n--- slide pictures (offer these by name in <img src>) ---\n${pictureList(source)}\n` : "";
    return text(`${head}${pics}\n--- content ---\n${source.parts[n - 1]}`);
  })
);

registerTools(server, host);

void sweepStaging();
await server.connect(new StdioServerTransport());
