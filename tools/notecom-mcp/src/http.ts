// The shared tools over Streamable HTTP: the connector claude.ai and the phone
// app add (app/api/mcp/route.ts imports this). Stateless — a new server and
// transport for every request, JSON replies, no session id — so nothing is
// kept between requests and it runs on short-lived functions.
//
// Auth is the route's: a request reaches here already running as the reader
// (withAccessToken in lib/supabase/server.ts), so the data layer's own
// createClient() is theirs and RLS decides every read and write. There are no
// files on the reader's disk to read, so the two source tools stay on stdio.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { readFile } from "fs/promises";
import path from "path";
import { currentUser } from "@/lib/supabase/server";
import { error, type Host } from "./host";
import { instructions } from "./instructions";
import { registerTools } from "./tools";

const SIGNED_OUT = "The Notecom connector is no longer signed in. Ask the user to reconnect Notecom in their connector settings.";

export async function handleMcpRequest(
  req: Request,
  opts: { appUrl: string; parsedBody?: unknown }
): Promise<Response> {
  const host: Host = {
    appUrl: opts.appUrl,
    async signedIn() {
      return (await currentUser()) ? null : error(SIGNED_OUT);
    },
    async status() {
      const user = await currentUser();
      if (!user) return SIGNED_OUT;
      return `Signed in as ${user.email}, through the Notecom connector.\nIt can't reach files on the user's computer: lecture files come as attachments in the chat, and lessons are saved without slide pictures.`;
    },
    readDoc: (name) => readFile(path.join(process.env.REPO_ROOT || process.cwd(), "docs", name), "utf8"),
    rulesNote:
      "Through this connector no slide pictures are offered: use no <figure> or <img>, and explain any figure in words and with the contract's diagrams instead.",
  };

  const server = new McpServer({ name: "notecom", version: "0.3.0" }, { instructions: instructions("http") });
  registerTools(server, host);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req, { parsedBody: opts.parsedBody });
  } finally {
    await server.close();
  }
}
