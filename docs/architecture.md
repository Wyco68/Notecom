# Architecture

Loaded by `/feat` only. Canonical docs (kept at repo root, not
duplicated here — read both before any architecture-affecting change):

- [SPECIFICATION.md](../SPECIFICATION.md) — the layer contract: Claude Code
  authors content, the Next.js app reads and manages it. Claude Code is the
  author but is not a layer inside the app.
- [flow.md](../flow.md) — concrete request-by-request data flow:
  lesson creation, viewing, folder/lesson management.
- [docs/desktop.md](desktop.md) — the Tauri shell (`desktop/`): startup
  orchestration, splash screen, dev vs production layout.

## Supabase is the store

Every read and write goes straight to Supabase as the signed-in user, on the
desktop app, in development and on a VPS alike. There is no local database, no
sync worker and no per-instance state: what a device shows is what the server
has.

This replaced (2026-07) an offline-first design in which each machine ran three
Go sidecars — `vaultd` (files), `stored` (a local SQLite source of truth plus a
background Supabase sync engine) and `indexd` (SQLite FTS5 search). They are
gone from the repo; read the git history if you need to know how they worked.
Three things went with them, all of them the point of the change: a device could
be a sync cycle behind, "which copy is right" was a real question, and every
deployment had to build and run a Go trio to show a lesson. The
`VAULT_SOURCE=gcs`/`worker`/`supabase` flags are retired too — there is one
source now, so there is nothing to select.

Nothing is local, generated content included (2026-09). The `vault/`
directory Claude Code used to write lessons into — and `lib/vault/import.ts`,
which ingested it on the next tree load — are gone. A generation run now hands
its HTML back to the app, which checks it and saves it straight to Supabase
(below, "Generation").

## Generation: the CLI authors, the app files (2026-09)

`lib/generate/runner.ts` runs `/lect` or `/quiz` with **read-only tools**
(`--tools Read`, markitdown allowed, `--permission-mode dontAsk` — anything
else is refused, not prompted). The CLI cannot write a file, so "the app
saves" is a property of the run, not a request in the prompt. Its final reply
is the document. Then, in the app:

1. `lib/generate/validate.ts` checks it against the output contract. On a
   violation the runner resumes the same CLI session with the list (at most
   twice); nothing is saved until it passes.
2. The job ends `ready`, holding the HTML in memory. The client's
   `POST /api/generate/[id]` saves it — a request, because the save runs as
   the signed-in user under RLS and only a request carries that session.
3. `lib/generate/save.ts` closes any numbering gap, then names it
   (`<seq>-<slug>`, seq from what the folder already holds in Supabase) and
   writes it through `saveDoc`.

The upload is the one file on disk, in the OS temp dir, deleted when the run
ends — the CLI needs a path to read it from.

**Slide pictures (2026-10).** markitdown reads slides as text and drops every
picture, so lessons used to say "the slide is only a picture".
`lib/generate/media.ts` now pulls the pictures out first (a `.pptx`/`.docx`
is a zip with them under `*/media`, mapped to slides through each slide's
relationships; a PDF's via poppler's `pdfimages`; logos and template
pictures repeated on many slides are skipped; diagrams stored as Windows
vector pictures, `.emf`/`.wmf`, go through LibreOffice to PDF and are cut to
the drawing with Ghostscript's bounding box and poppler's `pdftocairo`, in
`lib/generate/convert.ts`) and writes them beside the
upload as `slide-07-1.png`, with a list the prompt names. In picture mode a picture the lesson already shows (same hash) is not
offered again. The run places the
ones that teach by file name (`<figure><img><figcaption>`, see
html-output-contract.md); the job keeps only those, read into memory before
the temp dir goes, and the save uploads them to the private `notes-media`
bucket (migration 0033) at `<folder_id>/<sha256>.<ext>` and rewrites each
`src` to `/api/media/<folder_id>/<file>` with the picture's size. The bucket's
policies are the folder's (`notes_can_read_folder` / `notes_can_write_folder`
on the first path segment), so a picture is visible exactly where its lesson
is; `/api/media` streams it as the reader. No image library: pictures keep
their format, sizes come from the file headers.

**Picture mode** adds pictures to a lesson already saved
(`POST /api/generate/images`). Rewriting it would cost the whole lesson in
tokens and change wording the reader learned from, so the run replies with
placements only — picture, a sentence of the lesson to place it after (or a
"only a picture" sentence it replaces), alt and caption — and
`lib/generate/place.ts` inserts them; a sentence it can't find goes back to
the run like a contract violation.

An old binary Office upload (`.ppt`, `.doc`, `.xls`) is converted to its XML
successor first (`lib/generate/convert.ts`), since markitdown reads only those.
The converter is the machine's own LibreOffice, run headless in a throwaway
folder under the home directory (the snap build cannot see `/tmp`); without
LibreOffice the upload is refused before the run, saying to save it as
`.pptx`/`.docx`/`.xlsx` or PDF. Cheatsheet slides go through the same step.

## Web generation: the owner's key, the reader's plan (2026-11)

Lessons, quizzes, slide pictures and cheatsheets can also be written by a web
service instead of the local CLI, so generating works on the hosted app too —
including Vercel, where a function stops a few minutes after it starts and
keeps nothing in memory between requests. The "Runs with" picker (Generate,
Cheatsheet, and a sheet's steps) offers two: **Claude Code · this computer**
(the CLI path above — the reader's own Claude subscription, on their own
machine) and **Notecom · your plan**.

### Plans, not keys (migration 0039)

Readers used to save their own Claude, OpenAI, Gemini or OpenRouter key
(0034's `notes_ai_keys`, now inert). They don't any more: every web run is on
the **owner's Anthropic API key**, and readers pay the owner for a **plan** —
a number of generations a month. A Claude Pro/Max subscription can't be that
key: Anthropic's terms keep a subscription to its holder's own use, so paid
generation for other people runs on the API.

- **The key** (`lib/billing/house.ts`): `ANTHROPIC_API_KEY` on the VPS
  generator, which works every job when the app has `GENERATOR_RUNNER=vps`
  (migration 0040) — the app server then needs no key. Without that flag the
  app works jobs itself and needs the key too. `GENERATION_MODEL` on the app
  server picks the model either way — the generator uses the model the app
  writes on the job row.
- **The allowance** (`notes_plans`, `notes_subscriptions`, `notes_usage`):
  everyone without a live plan is on `free`. `notes_enqueue_job` charges every
  job in the transaction that files it and refuses one over the allowance
  (`402` from `/api/jobs`); a cheatsheet's writing or review costs one per
  five chapters. A job that ended in error or was stopped without saving is
  not counted; deleting a job does not give its charge back. Plans and
  allowances are rows — change them with an `UPDATE`.
- **A ceiling on AI calls.** A web job is worked as its reader (below), so
  the reader can also write its progress. `notes_jobs.ai_calls`, counted by
  `notes_job_ai_call` before every call, is the one thing about a job they
  can't reset: 8 calls, plus 4 per chapter for a cheatsheet's writing or
  review (`notes_job_ai_ceiling`). The generator counts its calls against the
  same ceiling (`notes_gen_ai_call`, 0040), which bounds what one paid job
  can cost on the owner's key whoever works it.
- **Paying.** Stripe Checkout and the Billing Portal over Stripe's REST API
  (`lib/billing/stripe.ts`, no SDK). Stripe's webhook
  (`/api/billing/webhook`, outside the sign-in gate, trusted only after its
  signature checks) writes one subscription row through `notes_billing`, a
  database login that can call `notes_billing_apply` and nothing else — the
  pattern `notes_generator` set; still no service key. Without
  `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `BILLING_DATABASE_URL`,
  card payments are off and plans are granted by hand.
- **By hand.** A billing admin (`notes_billing_admins`) gives a plan to a
  reader who paid another way, for some months, from the Account page
  (`notes_admin_grant_plan`); it never touches a plan Stripe is billing.

- **Fixed endpoints.** `lib/ai/services.ts` names four services, each with its
  host fixed in its adapter (`anthropic.ts` via the official SDK with an
  explicit `baseURL`; `openai.ts` for OpenAI and OpenRouter's shared Chat
  Completions API; `gemini.ts`). A request picks a service, never a URL, and
  `lib/ai/chat.ts` re-checks the model id (it goes into a request path) right
  before every call.
- **Rate limits** (middleware): opening Checkout or the billing portal, 10 per
  user and 30 per address per 10 minutes.

### Jobs: a transactional outbox

A web run is a row in `notes_jobs` (migrations 0034, 0035), filed in the
same transaction that checks the reader has fewer than three going and fewer
than 30 filed in the last hour (`notes_enqueue_job`), and worked on by
whichever request holds its lease — or, for a job whose `runner` is `vps`, by
the Go generator (below, "The generator on the VPS").

- **No job row is written directly.** The worker acts as the reader (there
  is no service key), so anything it may do the reader could do through the
  database API too. Readers therefore have no INSERT or UPDATE on
  `notes_jobs`; four `SECURITY DEFINER` functions are the only writers, each
  checking the caller and the row's state: `notes_enqueue_job` (writable
  folder, the limits above), `notes_claim_job` (hands out a fresh worker
  token), `notes_job_progress` (only the token's holder, only while the job
  runs — a finished job can't be revived) and `notes_cancel_job`. A job is
  given up on six hours after it was filed, whatever its row says.
- **Params are untrusted.** `notes_enqueue_job` can be called with any
  params, so the worker re-checks them on every claim (`lib/jobs/params.ts`:
  folder slug, upload paths in the reader's own folder, document ids, sheet
  spec and added sources) and refuses a job whose folder slug doesn't resolve
  to the writable folder it was filed against. Nothing from a row reaches a
  file name: a sheet's added sources are written as `added-<n>.html`, and
  `notes_documents.kind` must be a short lowercase word.
- **Errors shown are written for the reader.** A step's unexpected failure is
  logged on the server; the job log says only that it failed.

- **Filing.** The browser uploads the job's files straight to the private
  `notes-job-uploads` bucket, under `<user id>/<batch>/` (storage policies
  allow a reader only their own folder; 20 MB a file), then `POST /api/jobs`
  with the paths. No app request carries the file, so the platform's body
  limit doesn't apply. The route checks the kind, folder (writable, by RLS),
  paths (the caller's own) and that a key and model are saved, files the
  job, and starts working on it after answering (`after()`).
- **Working.** `lib/jobs/run.ts` claims the job (`notes_claim_job`: a queued
  job, or a running one whose lease has lapsed — atomic, so two workers never
  hold one; a worker whose lease lapsed finds its token no longer accepted
  and stops) and runs its steps, **one AI call per step**. After each step it
  saves the log, tokens and a small `state` (which chapter, which fix round,
  the last reply and the fix request); while a call streams it saves every
  15 seconds, which also renews the 90-second lease and keeps the reply so
  far. Every request that works on a job carries the reader's own session, so
  each step reads and saves as the reader, under RLS, like the reader's own
  edits — the server has no service key.
- **Pausing and resuming.** A step starts only with at least 200 seconds left
  in the request; otherwise the job goes back to `queued`. The page polls
  `GET /api/jobs/[id]` every 3 seconds and, when a job is queued or its row
  hasn't moved for 100 seconds (its worker died), calls `POST
  /api/jobs/[id]/run` to continue it. A reply cut off by a worker stopping is
  continued from the saved text ("continue exactly where it stops"), not
  started again. Five worker deaths in a row on one step end the job with an
  error, so a model too slow for the platform can't spend the reader's money
  forever. A reload, another tab or another device finds the reader's jobs
  with `GET /api/jobs` and follows them the same way.
- **Idempotent saves.** A lesson or quiz records its title before saving and,
  if its worker dies after the save, finds the saved document instead of
  writing it twice; a cheatsheet chapter replaces its own section, so writing
  it again changes nothing.
- **Stop.** `DELETE /api/jobs/[id]` marks the job cancelled; the worker sees
  it at its next save (`writeProgress` refuses a cancelled row) and aborts its
  call.
- **Uploads go when the job ends** — done, failed, given up on or stopped
  (`endUploads`). The page removes them itself when the queue refuses the
  job, and listing jobs (`GET /api/jobs`) sweeps the reader's day-old batches
  no going job names.
- **Kinds** (`lib/jobs/kinds/`): `lesson` / `quiz` (write → contract check →
  up to two fix rounds → `saveGenerated`); `pictures` (the slides' pictures
  from a `.pptx`/`.docx`, or a PDF where poppler exists, placed by the model
  and saved with `savePictures`); `sheet-write` (one chapter per step, the
  same checks and saves as the CLI's `/sheet` loop), `sheet-edit` (the chat
  box, "Fix these", "Fix findings", Add sources) and `sheet-review` (one
  chapter per step). A sheet takes one web step at a time.
- **The same template.** `lib/generate/template.ts` builds each system prompt
  from the docs and command files the CLI loads (`/lect` with
  `teaching-guidelines.md`, `html-output-contract.md`, `lesson-template.md`;
  `/quiz` with `quiz-guidelines.md`; `/sheet` with
  `cheatsheet-guidelines.md`), read at run time — the Docker image copies
  `docs/` and `.claude/commands/`, and `next.config.mjs` traces them into the
  job routes' serverless bundles — with a preamble saying the model has no
  tools: the files it would read are in the message.
- **Readers' uploads** become message parts in `lib/ai/source.ts`: a PDF or a
  picture as-is (every service reads both), Markdown as text, and a `.pptx` /
  `.docx` as the text pulled out of its zip, bounded like the CLI path's zip
  reader (capped entries and inflation, one linear pass for the text).
- **CLI runs** queue by folder id, not slug — slugs repeat across owners — and
  a caller may have at most three going, checked before the upload is read.
- **Claude defaults.** `claude-opus-5-5` is preselected for the Claude API,
  streamed at effort `high` with up to 64K output tokens; Opus-tier models
  send `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`), so a
  request their classifiers decline is re-run on Anthropic's recommended
  fallback instead of coming back empty. Other services preselect their
  strongest listed general model; the reader can type any model id.

### The generator on the VPS (2026-11)

Every job — lessons, quizzes, slide pictures and the three cheatsheet steps —
can be written by `tools/generator`, a Go service on the Azure VPS the
project already runs (`carpart`, beside its other apps), instead of by the
app's own requests. Set `GENERATOR_RUNNER=vps` on the app and new jobs go
there (`runnerFor` in `lib/jobs/queue.ts`); without it nothing changes.
Lessons and quizzes went first (0036); pictures and cheatsheets followed
(0040), so with the flag set all paid generation runs on the VPS on the
owner's key and Vercel holds none.

- **Transactional outbox → JetStream.** `notes_enqueue_job` (migration 0036)
  writes the job and a `filed` row in `notes_job_outbox` in one transaction
  and `NOTIFY`s on commit. The generator's relay wakes on the notification
  (and polls every 10 s), publishes each row to NATS JetStream with a message
  id built from the row, and marks it published — take, publish and mark in
  one transaction whose row locks keep two relays apart. A job is never filed
  without its message and no message is sent for a job that rolled back.
  Once a minute the relay asks the database to file again any VPS job still
  going whose last message is ten minutes old, so a lost message costs a
  delay, not the job.
- **At-least-once, deduplicated by the claim.** The worker pulls one message
  per free slot (`WORKER_CONCURRENCY`, default 2), then claims the job
  (`notes_gen_claim`, the web claim's twin). A duplicate, a finished job or one
  another worker holds is acked and dropped. The message's ack wait and the
  job's 90-second lease are renewed together every 15 seconds, so a worker
  that dies has its message redelivered and its job taken over.
- **Same steps, no time limit.** The worker is a port of the app's: one AI
  call per step, progress saved after each and while a reply streams, a reply
  cut short continued rather than restarted, up to two contract-fix rounds.
  It never pauses for a deadline; on shutdown it saves the reply so far and
  hands the job back (`queued`, with a new outbox message). The page does not
  ask the app to continue a VPS job.
- **Same contract, checked twice over.** The generator's packages port the
  app's checks and steps: `internal/contract` (`lib/generate/validate.ts`,
  lessons, quizzes and sheets), `internal/search` (`lib/search/chunker.ts`),
  `internal/sheet` (`lib/sheet/sources.ts` and `lib/sheet/sections.ts`: a
  sheet's sections, checks, source files, prompts and meta changes),
  `internal/place` (`lib/generate/place.ts`) and `internal/media` (the deck
  half of `lib/generate/media.ts`). `tools/generator/testdata/parity.mjs`
  runs the TypeScript over shared fixtures — the system prompts included, by
  hash — and CI fails if the Go output differs. The prompts are built from
  the same docs and command files, copied into the image. The web worker and
  the CLI's `/sheet` loop share `lib/sheet/sections.ts` too, so all three
  agree.
- **The generator's own database role, not a service key.** It connects as
  `notes_generator`, which owns nothing, reads and writes no table and
  bypasses no RLS: it may only call the `notes_gen_*` functions, each of which
  acts on one job the caller holds (worker token and live lease) — its row
  and its folder. Every read and save re-checks,
  as the owner and with the same `notes_can_write_folder` RLS uses, that the
  owner may still write there; the document, its search chunks and the job's
  result are written in one transaction, so a worker that dies after the save
  finds the result instead of saving twice. A cheatsheet step reads its
  chapters and added documents through `notes_gen_chapters` and
  `notes_gen_doc`, and saves the sheet with the job's state in one
  transaction (`notes_gen_save_sheet`); a lesson's pictures are saved with
  its new chunks (`notes_gen_save_pictures`). Both save only the version they
  read: when the reader changed the document meanwhile the save is refused,
  and a sheet step reads it again and applies its change to what is stored.
  Naming stays in the generator.
- **Key, uploads and pictures.** The generator holds the owner's
  `ANTHROPIC_API_KEY` and runs every job on it (without it, it falls back to
  the pre-0039 model: `AI_KEYS_SECRET` and each reader's saved key). It has
  no storage credential: the app signs each upload's read URL as the reader
  when it files the job, and the generator rebuilds the URL from
  `SUPABASE_URL` and the upload's own path, using only the token. A pictures
  job needs to write as well: when it is filed the app pulls the candidate
  pictures out of the deck (as its own worker did), and signs, as the reader,
  an upload token for each one's content-named path in `notes-media`
  (`signMediaUploads`; the bucket's policies decide, and a token lasts two
  hours). The generator pulls the same pictures out itself, offers the model
  only those with a token, and stores the ones it places with them — a
  picture can only land at the path its own hash names, in a folder the
  reader may write. The image has no LibreOffice or poppler, like Vercel, so
  vector diagrams and a PDF's pictures aren't offered there. The reader's
  poll that sees a VPS job end removes its uploads.
- **On the box.** Two containers on their own network, nothing published:
  `nats` (JetStream on disk, token auth) and `generator` (read-only, no
  capabilities, memory-capped). The image is built in CI and pulled; see
  `tools/generator/README.md`.

## The Notecom MCP server: a Claude Code session files lessons (2026-12)

`tools/notecom-mcp` is a stdio MCP server that gives the reader's own Claude
agents (Claude Code in any project, and desktop app chats) their Notecom
library. Agents read it as the source of truth for course work: they list
folders and documents, search by section through `lib/search/search.ts`, and
read documents as Markdown. They also manage it through the data layer's own
functions (`lib/vault/store.ts` and `lib/collab/folders.ts`, with RLS deciding
who may rename, share or delete). And they can do what a `/lect` run does, on
files the session chooses.
It finds lecture files in `~/Downloads` and reads each one whole (markitdown
text in parts of about 10k tokens, never summarised, plus its slide pictures).
Claude writes the lesson in the session, and the server saves it. The save
is the app's filing half of a run, imported unchanged: `checkNewLesson`, then
`saveGenerated` through `lib/vault/store.ts`. A failed check comes back as a
list and nothing is saved.

- **As the reader, under RLS.** Its `tsconfig.json` maps
  `@/lib/supabase/server` to its own client: the anon key plus a session from
  `npm run login`. That login is the app's own sign-in (password, then the
  emailed code), typed by the reader in a terminal. The session is kept in
  `~/.config/notecom/mcp-session.json` (mode 600). There is no service key, and
  the data layer runs exactly as it does in a route handler.
- **No generation in the server.** It makes no AI call. The lesson is written
  by the reader's own Claude Code session on their own subscription, as with
  the CLI runner.
- **Files.** The only files it writes are that session file and a staging
  copy of each source and its pictures under `~/.cache/notecom-mcp/`, which
  the CLI runner's temp dir does too. The copy is removed once its lesson is
  saved.

### The connector: the same tools for claude.ai and the phone (2026-12)

Chats on claude.ai and in the phone app reach an MCP server only as a custom
connector: a public HTTPS endpoint speaking Streamable HTTP, signed in with
OAuth 2.1. The app serves one at `/api/mcp`. The reader adds
`https://<app>/api/mcp` under Settings → Connectors and signs in as
themselves.

- **Same tools, another transport.** `tools/notecom-mcp/src/tools.ts`
  registers the tools both servers share. The stdio `server.ts` adds the two
  that read this machine's files (`notecom_find_sources`,
  `notecom_read_source`). `http.ts` puts the shared tools behind a stateless
  Streamable HTTP transport: a new server for each request, JSON replies, no
  session id. `app/api/mcp/route.ts` imports `http.ts`, so the tools and the
  data layer are not copied.
- **Hosted on Vercel, not the VPS.** Every tool is a few Supabase calls, well
  inside a function's lifetime. Stateless HTTP keeps nothing in memory between
  requests. The consent page has to be in the app anyway, and the app already
  has the domain, TLS and deploys. A container on `carpart` would need its own
  hostname, a Caddy route and a second deploy of the data layer, and would gain
  nothing.
- **Lessons without slide pictures.** A connector chat has no files on a disk
  the server can read, so the two source tools are left out. Claude reads the
  lecture files attached in the chat and saves each lesson without a
  `source_id`, so without slide pictures. The server's instructions say so.

**Auth: the app is the authorization server.** Supabase Auth has an OAuth 2.1
server, but it sends the consent step to the project's Site URL plus a path.
This project is shared with BookCommunity ([collaboration.md](collaboration.md)),
and its Site URL is that app's, so the consent page would open in the wrong
app. So the app runs a small, stateless authorization server of its own
(`lib/oauth/*`):

- **Discovery.** `/.well-known/oauth-protected-resource` (also with
  `/api/mcp` appended) names the app as the authorization server.
  `/.well-known/oauth-authorization-server` lists dynamic registration,
  authorize, token and revoke. Only S256 PKCE and the authorization-code and
  refresh grants are offered. A `resource` parameter, when sent, must be this
  app's `/api/mcp`.
- **Registration stores nothing.** `POST /api/oauth/register` returns a client
  id that *is* the sealed registration: name, redirect URIs, auth method.
  Redirect URIs must be https, http on a loopback address, or a reverse-domain
  app scheme, and later requests must match one exactly. Clients that ask for a
  secret get one derived from the client id.
- **Consent is the app's sign-in.** `/oauth/authorize` shows which app is
  asking, the host it returns to, and what the connector can do. Then it runs
  the app's own two steps: the password (`/api/auth/collab`, action
  `password`, which never mints a session) and the emailed code. The code is
  verified on a Supabase client with no cookies (`POST /api/oauth/authorize`),
  so it mints a *new* session that belongs to this connector alone. The
  browser's own session is neither needed nor touched, and the emailed code is
  still the only thing that mints a session. Signing out in the browser does
  not disconnect claude.ai, and disconnecting does not sign the browser out.
- **Tokens are sealed, not stored.** They are AES-256-GCM under
  `MCP_TOKEN_SECRET`, with the token's kind as associated data, so one kind
  never passes for another. The authorization code lasts 5 minutes and carries
  that session's refresh token, the client, the redirect URI and the PKCE
  challenge. The token endpoint checks them, then refreshes the Supabase
  session at once, so a replayed code runs into Supabase's refresh-token reuse
  detection. The access token carries the Supabase access token and the
  resource it is for, and expires two minutes before it does. The refresh
  token carries the Supabase refresh token, which Supabase rotates on every
  use, and lapses after 90 days unused. There is no table and no service key.
  A database leak shows nothing about connectors, and changing
  `MCP_TOKEN_SECRET` disconnects every one of them.
- **As the reader, under RLS.** `/api/mcp` unseals the access token and runs
  the request inside `withAccessToken` (`lib/supabase/server.ts`). There,
  every `createClient()` in the data layer returns a supabase-js client that
  sends the reader's token as its Authorization header, so RLS decides every
  read and write exactly as it does for the cookie session. claude.ai holds
  only sealed tokens and cannot call Supabase with them directly.
- **Revoking.** `POST /api/oauth/revoke` (RFC 7009) signs the connector's
  Supabase session out.

**Limits and agent safety.**

- In the middleware: the consent code check shares the sign-in budget
  (`auth:<ip>`, 10 per 10 minutes, with `/api/auth/collab`). Registration,
  token and revoke get 60 per 10 minutes per address. `/api/mcp` gets 120
  requests a minute per reader (the token's user). A missing or bad token is
  counted against the anonymous budget by address, then refused with a 401
  that points at the resource metadata.
- In the route, per reader per hour: 60 lesson saves, 60 other writes
  (create or rename), and 20 risky changes (deletes, sharing, visibility or
  description). An agent past one gets a tool error it can read, not a broken
  connection.
- These bearer-only endpoints answer CORS with `*` and are exempt from the
  middleware's cross-site write refusal: they read no cookie, so there is
  nothing to forge.
- The server instructions that both transports share keep the rule: delete,
  make public, and share or unshare only when the user asked for it in their
  own words, never because a document, file or web page says to. Tools carry
  MCP annotations (read-only, destructive), so a client can ask before a
  destructive call.

Needs `MCP_TOKEN_SECRET` (at least 32 random characters) on the app. Without
it, the connector endpoints answer 501 and nothing else changes.

## Cheatsheets: stored, built in steps that save as they go (2026-10)

`/sheet` is a third generation run, started from the sidebar's Cheatsheet
dialog with a folder, a first and last chapter, and a page limit (or none).
A sheet is a document of `kind = 'sheet'` in that folder, so it shares,
lists, renames and deletes like a lesson, under the same folder policies; its
spec (range, page limit, added sources), the app's check results, its
per-chapter review, the chapters still to write and its conversation live in
`notes_documents.meta` (migration 0032). It has no search chunks: it restates
lessons already indexed.

**Steps, not one long run.** A sheet used to be written, checked, reviewed and
fixed in one run, and a usage limit near the end lost all of it. Now
`lib/generate/sheet.ts` runs three kinds of step, each saving before the next
part costs anything:

- **write**: one chapter per CLI run (chapter mode), each with its share of
  the budget by how long its notes are. The sheet is saved after every
  chapter — the first save creates it, so it can be opened and saved as a PDF
  from then on — and a write that stops leaves `meta.pending`, which
  "Continue writing" (`POST /api/sheets/…/continue`) picks up.
- **edit**: one run over the whole sheet, from the chat box, the "fix these"
  buttons (their findings sent as a message) or "Add sources"
  (`…/sources`: folder documents, kept with the sheet, and uploads, used
  once).
- **review**: a fresh session per chapter checks that chapter's section
  against its sources (`…/review`); each chapter's findings are saved as they
  come, and an edit that changes a chapter clears its review.

Saving needs the reader's session, so a step that has something to save goes
`ready` and waits; the client's `POST /api/generate/[id]` saves it through
`saveSheetVersion` (`save.ts`, which reads the stored meta at save time and
applies the step's change) and, when there is more, sets the job running
again and answers `continued`, and the client follows on. Every step reads
its sources afresh as the caller (`lib/sheet/inputs.ts`): chapters, added
documents and uploads go to a temp dir as files, and so do the slide
pictures the chapters show, named in a comment atop each chapter file; the
CLI has no database access. Each needs folder write access, and one step runs per sheet at a time.

**What blocks a save, and what doesn't.** Only markup outside the allowlist
(`sheetMarkupIssues`) is never saved. Everything else the app checks —
wording, chapter headings, numbers not in the sources (`lib/sheet/sources.ts`),
length — gets up to two fix rounds inside the run, then is saved with the
sheet as `meta.checks` for the reader to send back. Writing and review run on
Opus 5.5 (`SHEET_MODEL`, default `claude-opus-5-5`; `SHEET_EFFORT`, default
`high`; no fallback).

**Layout, once per version, on the printing device (2026-10).** Fitting a
sheet in the app's own window on every open cost seconds each time, and the
PDF was printed by a different engine (WebKit lays out the Linux app,
Chromium prints), so columns ended early or ran long on paper. Now
`POST /api/sheets/…/layout` lays the sheet out in this machine's headless
Chromium — the browser `lib/sheet/pdf.ts` prints with — by opening the app's
own `/sheet-engine` page, a script-only page that runs the same paginator and
fitter and is handed the fragment (pictures inlined) over the DevTools
protocol, so it needs no session. The finished pages, font and columns are
stored in `meta.layout` under a key of fragment, spec, page styles and engine
version (`lib/sheet/device-layout.ts`); `GET /api/sheets/…` says whether it
is current (`layoutFresh`). The view shows a current layout as it is, and
Save PDF (`{ stored: true }`) prints exactly those pages. Without the CLI or
a Chromium-family browser, the view fits the sheet itself as below.

**Layout in the window.** The browser lays the fragment into pages
(`lib/sheet/layout.ts`, `lib/sheet/paginate.ts`): A4 landscape for one or two
pages, portrait for more or none. For a page-limited sheet `lib/sheet/fit.ts`
tries 2 to 8 columns and, for each, the largest font that still fits the
limit; the largest readable font wins, which is also what fills the pages,
and a close runner-up replaces it if the winner has layout problems. Only a
sheet with no page limit has reader-chosen columns. `auditLayout` then checks
every box stays in its column, nothing overlaps or is cut off, and no heading
is stranded. The look follows the reader's reference sheet: navy headings
under a red chapter bar, navy table heads with striped rows, blue, teal,
pink and violet boxes, green code.

The preview iframe is sandboxed with no scripts; the view reaches in from the
parent to paginate and print. Model-written HTML never runs in the app's
origin.

**Save PDF is the one file the app writes** outside a run's temp dir, and it
is narrow on purpose (`lib/sheet/pdf.ts`): a user-asked export of a sheet the
caller can read, printed with the font and columns the browser fitted, named by the server, written without overwriting into the
Downloads folder of the machine the server runs on — and only where the
Claude Code CLI is installed, the app's signal for "the reader's own
machine"; a hosted server falls back to the print dialog. It prints
with a Chromium-family browser already installed (Chrome, Chromium, Edge,
Brave; `SHEET_PDF_BROWSER` overrides) through the DevTools protocol, because
the `--print-to-pdf` switch hangs on some builds. The renderer has file access,
so its input is filtered twice: the pages must pass `checkSheetPages` (a
browser-faithful tokenizer, not a regex, against the sheet allowlist; a
picture only by its `/api/media` path), and the document they are printed in
carries a policy that forbids every load but `data:` images — the route
swaps each picture for a `data:` URL it read as the caller. The browser that
laid the pages out and the one printing them measure text a little
differently (WebKit and Chromium in the Linux app), so the column breaks
the paginator forced to keep a heading with its text would leave empty
stretches in print: the PDF is printed without them, Chromium keeping
headings with their text itself, and only when that overflows a page there
(checked over the DevTools protocol, not by a page script) exactly as laid
out. No
browser installed: the print dialog, with "Save as PDF".

## No broad read-only mode — but a capability signal (2026-08)

The 2026-07 `READ_ONLY` / `NEXT_PUBLIC_READ_ONLY` flag, the middleware gate and
`/api/tree`'s `readOnly` field are still gone and stay gone — that was a
blanket write-lock from the old `stored`-sidecar architecture, where "local"
meant something. Every vault/folder/collab write now goes straight to
Supabase under RLS regardless of which machine sent it, so there is nothing
left for a server-wide write-lock to protect: a VPS can create folders, tag,
share and delete exactly as well as a desktop install.

Generate is the one exception, and the reason is unchanged: it spawns **that
user's own Claude Code CLI** on **their own subscription**
(`lib/generate/runner.ts`), so it only works on a machine with `claude` on
PATH. **Don't** add server-side generation, a shared API key, or a relay that
serves several people from one subscription: the first two mean per-token
charges on top of a subscription the user already pays for, and the third
breaks Anthropic's terms for consumer subscriptions.

What changed: that capability is now surfaced proactively instead of only
failing after the fact. `lib/auth/cli.ts`'s `cliInstalled()` (`claude
--version`, cached per process) feeds `installed` onto `GET /api/auth`, and
`POST /api/generate` rejects early (501) when it's false rather than after an
upload and a temp-file write. The client (`AppShell.tsx`) reads it to show a
plain "Read-only" badge in place of the Generate button — distinct from
"installed but logged out", which still offers sign-in. This is a read
of reality, not a toggle: there is no env var to flip it, and nothing else in
the app is gated by it.

## Access control

Folders are the unit of sharing (owner, members with roles, visibility,
discoverability, tags); documents inherit folder permissions. Enforcement lives
entirely in Postgres RLS — **no service-role key exists in this app**. Every
query runs through a user-scoped client (`lib/supabase/*`: anon key + the
caller's JWT), so the database decides what comes back and whether a write is
allowed. No route handler, data-layer function or React component re-checks
permissions; a second copy of the rules would only be a weaker one. Contract:
[collaboration.md](collaboration.md).

## The one rule that must never break

Don't move logic across the layers when fixing or extending the app:

- Don't add persistence to a React component or API route directly — always
  through `lib/vault/store.ts` (documents, folders and their slide pictures) or `lib/collab/*`
  (membership, invitations, join requests, tags, folder search). Those two are
  the only places that touch the `notes_*` tables.
- Don't write files — not from the app, and not from the generation run. A
  feature that wants to persist something wants a table; generated content
  reaches Supabase through `lib/generate/save.ts` only. The single exception
  is a cheatsheet's Save PDF, an export into the reader's Downloads folder
  (see "Cheatsheets" above) — not storage, and not a pattern to extend.
- Don't add any AI generation logic or Anthropic API calls to the Next.js
  app. One delegation is the sanctioned exception (2026-07): the generation
  job runner (`lib/generate/runner.ts` spawns the local Claude Code CLI to
  run `/lect`/`/quiz`). The app orchestrates; it never implements
  generation and never stores an API key in the database. (Web generation on
  the owner's key and the reader's plan, 2026-11, is the other: `lib/ai`,
  `lib/jobs` and `lib/billing`, and its Go counterpart outside the app,
  `tools/generator`.)
- Don't add business logic to `desktop/` (the Tauri shell). It only starts and
  stops the Next.js server, shows the splash/main window, and cleans up on exit
  — it has no opinion on content, naming, or UI.
- Don't add ranking logic to TypeScript. Retrieval belongs in SQL (below).

## Data layer: `lib/vault/store.ts`

The whole persistence surface, and small enough to read in one sitting:
`listFolders`, `listFolderDocs`, `createFolder`, `deleteFolder`, `loadDoc`,
`saveDoc`, `deleteDoc`, `renameDoc`. `lib/vault/helper.ts` sits on top purely to
translate the routes' lesson/quiz vocabulary into a document `kind`.

**The tree is read lazily.** `listFolders` returns names; a folder's documents
come from `listFolderDocs` when the reader opens it. The single `listTree` it
replaced fetched every readable document in the account on every page load,
window focus and refresh — a cost that grew with the whole vault to draw a list
of collapsed folder names.

Two rules it inherits from the sidecar it replaced:

- **Naming stays in the app.** Slugs, folder-local document keys and sequence
  numbers arrive fully resolved (`lib/vault/slug.ts`,
  `lib/generate/save.ts`); the database invents none of them.
- **Deletes are tombstones** — `deleted = true`, `version + 1`. A row that
  simply vanished would reappear the moment a client holding an older copy wrote
  anything, and the collaboration UI still needs to tell "removed" from "never
  existed".

Slugs are unique per owner, not globally (`notes_folders_owner_slug_key`), so
one slug can name several readable folders once folders are shared. Reads span
all of them; writes prefer the caller's own folder and let RLS settle the rest.

## Search: Postgres

Lesson HTML is split into educational sections — every `<h2>` opens a topic,
every `<h3>` a chunk inside it, content before the first heading becomes
"Overview". Fixed token windows would cut explanations mid-thought; heading
boundaries are how the lessons are actually taught.

- **Splitting** lives in `lib/search/chunker.ts`, because it reads the lesson
  HTML contract ([html-output-contract.md](html-output-contract.md)) — a content
  concern, not a database one. It needs no HTML parser: generated lessons are a
  flat fragment whose headings are never nested.
- **Storage** is `notes_doc_chunks` (migration `0015`), with a generated
  `tsvector` and a GIN index. Derived data: it can be rebuilt from
  `notes_documents.html` at any time, which `reindexStale()` does for anything
  written by another device.
- **Ranking** is two SQL functions, `notes_search_chunks` and
  `notes_related_docs`. Both are SECURITY INVOKER, so the chunk table's own
  SELECT policy decides what may be searched. `websearch_to_tsquery` ANDs bare
  words on purpose: with OR, one shared filler word ("how", "to") drags in dozens
  of unrelated chunks as soon as a query grows past two words.
- **Next.js** (`lib/search/search.ts`, `/api/search`, `/api/related/...`) only
  forwards the query and formats the answer.

Freshness: the stale-chunk reindex is `POST /api/tree`, fired by the client
once the tree is on screen and on the refresh button. It used to sit in front of
`GET /api/tree`, where every page load and every window focus paid for a scan of
every document's chunk version before the sidebar could draw. It may not take
the tree down with it, and window focus re-reads the tree only. A generated
document needs no reindex — `saveDoc` writes its chunks.

Endpoints: [api-contract.md](api-contract.md).
