# notecom-mcp

An MCP server that gives Claude agents your Notecom library, signed in as
you. It runs two ways: on this machine over stdio (Claude Code and the desktop
app), and as a connector at `https://<app>/api/mcp` for claude.ai and the
phone app (see [Connector](#connector-claudeai-and-the-phone-app)). Agents use
it in three ways:

- **As the source of truth.** For a project, report, exam prep or slides on one
  of your courses, an agent searches and reads your notes first.
- **To manage your library.** Agents can create, rename and describe folders,
  change visibility, share folders, and rename or delete documents and folders.
- **To write new notes.** An agent finds the lecture files, reads each one in
  full, writes the lesson, and saves it. The save goes through the app's own
  contract check, naming and numbering, and Supabase writes.

## Set up (once per machine)

```bash
npm --prefix tools/notecom-mcp install
```

```bash
npm --prefix tools/notecom-mcp run login
```

`login` asks for your Notecom email and password, then for the code Supabase
emails you. This is the same sign-in the app uses. Run it in your own
terminal, because the password and code never go through Claude. The session
is saved to `~/.config/notecom/mcp-session.json` (mode 600) and refreshes
itself. `npm --prefix tools/notecom-mcp run logout` signs out and deletes it.

Register it with Claude Code at user scope, so it works from every project:

```bash
claude mcp add --scope user notecom -- "$(which node)" "$PWD/tools/notecom-mcp/node_modules/tsx/dist/cli.mjs" --tsconfig "$PWD/tools/notecom-mcp/tsconfig.json" "$PWD/tools/notecom-mcp/src/server.ts"
```

For chats in the Claude desktop app, add the same command under
`mcpServers.notecom` in `~/.config/Claude/claude_desktop_config.json`, then
restart the app.

The server runs from this checkout. Keep it on a branch that has
`tools/notecom-mcp` (main, once merged), and keep `node_modules` installed.

## Connector (claude.ai and the phone app)

The app serves the same tools at `/api/mcp`. In claude.ai, open Settings →
Connectors → Add custom connector, and enter `https://<app>/api/mcp` (the
deployed Notecom address). Leave the OAuth fields empty. Connecting opens
Notecom's consent page: it shows which app is asking and where it returns to,
then asks for your password and the emailed code, the same as signing in to
the app. The connector gets its own session; signing out in the browser does
not disconnect it. Once added on claude.ai, it is in the phone app too.

Through the connector, lecture files are the ones you attach in the chat.
The two tools that read files on this machine (`notecom_find_sources`,
`notecom_read_source`) are not there, and lessons are saved without slide
pictures. Everything else is the same. The app needs `MCP_TOKEN_SECRET` (32 or
more random characters, for example `openssl rand -base64 48`) in its
environment. Changing it disconnects every connector. Design:
`docs/architecture.md`, "The connector".

## Use

- "generate notes for information systems": Claude searches `~/Downloads`
  and writes one lesson per lecture file, in teaching order, into a folder
  for that subject.
- Attach lecture files in the chat and ask for notes: Claude writes one
  lesson per file, in the order you gave them.
- "I have a project on information systems" or "make slides on databases":
  the agent reads your notes on the subject before writing anything.

The server's instructions (in `src/instructions.ts`) set the flow, so every
session follows it. Each file is read whole before its lesson is written: the full
markitdown conversion, split into parts of about 10k tokens at slide or page
breaks, with nothing summarised. Each lesson is saved before the next file is
opened.

## Tools

| Tool | What it does |
|---|---|
| `notecom_status` | Shows who is signed in. |
| `notecom_find_sources` | Stdio only. Searches `~/Downloads` (or `dir`) for lecture files. Files whose name or folder matches the subject come first, in week, chapter or lecture order. Files that only mention it on their first pages come after. Re-saved variants are folded into one entry. |
| `notecom_read_source` | Stdio only. Reads one file in full, in parts, and lists its slide pictures. Returns a `source_id`. |
| `notecom_lesson_rules` | Returns `teaching-guidelines.md`, `html-output-contract.md` and `lesson-template.md`. |
| `notecom_list_folders` / `notecom_create_folder` | Lists every folder you belong to, with your role, its visibility and its document count. Create makes a new private folder. |
| `notecom_list_documents` | Lists a folder's lessons, quizzes and cheatsheets, in order. |
| `notecom_read_document` | Returns one document in full, as Markdown (default) or the stored HTML. Long documents come in parts. |
| `notecom_search` | Full-text search, by section, across everything you can read or within one folder. |
| `notecom_get_picture` | Returns a document's picture as an image, by its `/api/media/...` address. |
| `notecom_folder_members` | Shows who a folder is shared with, and their roles. |
| `notecom_rename_folder` / `notecom_folder_settings` | Changes a folder's display name, or its visibility and description. Owner only. |
| `notecom_share_folder` | Invites a user by username, changes a member's role, or removes a member. Owner only. |
| `notecom_rename_document` / `notecom_delete_document` | Changes a document's title, or deletes the document. |
| `notecom_delete_folder` | Deletes a folder and its documents. Owner only, and the folder's slug must be repeated to confirm. |
| `notecom_save_lesson` | Checks the lesson with `checkNewLesson`, then saves it with `saveGenerated` as the folder's next lesson and uploads the pictures it places. If the check fails, it saves nothing and returns the violations. It also refuses a title the folder already has. |

Database permissions (RLS) decide every action, exactly as in the app. A
viewer of a shared folder can read it but not change it. Deletes are the app's
own soft deletes. The server's instructions tell agents to delete, make a
folder public, or change sharing only when you ask for it in your own words.
Tools carry MCP annotations (read-only or destructive), so a client can ask
you before a destructive call. Through the connector, changes are also
limited per hour: 60 lesson saves, 60 creates and renames, and 20 deletes,
sharing or visibility changes.

## How it reuses the app

`src/tools.ts` and `src/library.ts` define the tools once. `src/server.ts`
serves them over stdio and adds the two source-file tools. `src/http.ts`
serves them over Streamable HTTP for the app's `/api/mcp` route. Each
transport hands the tools a small `Host` (`src/host.ts`): sign-in state, the
app address, the lesson docs, and, on stdio only, source pictures.

The server imports `lib/generate/validate.ts`, `lib/generate/save.ts`,
`lib/vault/store.ts`, `lib/generate/media.ts`, `lib/search/search.ts` and
`lib/collab/folders.ts` unchanged.
On stdio, `tsconfig.json` maps `@/lib/supabase/server` to `src/supabase.ts`,
which is a supabase-js client with the anon key and your saved session in
place of the app's cookie session. In the app, `/api/mcp` runs each request
inside `withAccessToken` (`lib/supabase/server.ts`), so the app's own client
sends the connector's token instead of a cookie. Either way, Row Level
Security decides every read and write, as it does in the app. There is no service key and no AI call. The only files it
writes are your session and a staging copy of each source and its pictures
under `~/.cache/notecom-mcp/sources/<id>`. That copy is removed once its
lesson is saved, or after a week if it never is.

Environment overrides: `NOTECOM_SOURCES_DIR` (default `~/Downloads`),
`NOTECOM_SESSION_FILE`, `MARKITDOWN_BIN`, and `NEXT_PUBLIC_SUPABASE_URL` /
`NEXT_PUBLIC_SUPABASE_ANON_KEY` (default: the repo's `.env.local`).
