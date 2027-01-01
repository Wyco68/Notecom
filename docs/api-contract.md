# API Contract

Loaded by `/feat` only. Source of truth is the route files themselves
— this doc is a map, keep it in sync when routes change.

## Next.js API routes (`app/api/`)

| Route | Method | Body | Response |
|---|---|---|---|
| `/api/tree` | GET | — | `{ folders: [{ name, displayName }] }` — folder names only, one indexed query. The sidebar's first paint |
| `/api/tree` | POST | — | `{ reindexed }` — the housekeeping pass: re-chunk stale documents. Best-effort, never fails the request |
| `/api/folders` | POST | `{ name }` | `{ ok, folder }` — the app slugifies `name`; the database invents no names |
| `/api/folders/[name]` | GET | — | `{ lessons: [{id,slug,title,seq}], quizzes: [...] }` — one folder's documents, fetched when the reader opens it |
| `/api/folders/[name]` | DELETE | — | `{ ok }` |
| `/api/folders/[name]` | POST | `{ newName }` | `{ ok }` (rename) — display name only, `[name]` (the slug) stays the identity |
| `/api/lesson/[folder]/[id]` | GET | — | `{ html, title }` |
| `/api/lesson/[folder]/[id]` | DELETE | — | `{ ok }` |
| `/api/lesson/[folder]/[id]` | POST | `{ newTitle }` | `{ ok }` (rename) |
| `/api/quiz/[folder]/[id]` | GET | — | `{ html, title }` |
| `/api/quiz/[folder]/[id]` | DELETE | — | `{ ok }` |
| `/api/quiz/[folder]/[id]` | POST | `{ newTitle }` | `{ ok }` (rename) |
| `/api/search` | GET | `?q&folder&kind&limit` | `{ mode: "keyword", results: [chunk hits] }` — `notes_search_chunks` |
| `/api/related/[folder]/[id]` | GET | `?kind` | `{ results: [{folder,id,kind,title,score}] }` — `notes_related_docs` |
| `/api/generate` | POST | multipart `file, folder, kind(lect\|quiz)` | `{ jobId }` — spawns local Claude Code CLI (read-only) on the upload (501 before the upload is read when this server has no CLI); a `.ppt`/`.doc`/`.xls` is converted with LibreOffice first, or refused with a 400 saying how to save it when LibreOffice is missing. 429 when the caller already has 3 runs going or queued |
| `/api/jobs` | GET | — | `{ jobs: [job] }` — the caller's web-service jobs still going or ended in the last hour |
| `/api/billing` | GET | — | `{ allowance: { plan, monthly, used, remaining, resetsAt, subscription, isAdmin }, plans: [{ id, name, monthly, priceLabel, purchasable }], stripe, serverRuns }` — the caller's plan and what is left this month (`notes_generation_allowance`) |
| `/api/billing/checkout` | POST | `{ plan }` | `{ url }` — a Stripe Checkout page for the plan's Price, tied to the caller; 503 without Stripe configured. Nothing changes until the webhook says it was paid |
| `/api/billing/portal` | POST | — | `{ url }` — Stripe's billing page for the caller's own card subscription; 404 without one |
| `/api/billing/webhook` | POST | Stripe event, `Stripe-Signature` | `{ received }` — **no session**: outside the sign-in gate, trusted only after the signature checks; writes through the `notes_billing` role (`notes_billing_apply`). 400 on a bad signature, 500 (Stripe retries) when the database refuses |
| `/api/billing/admin` | GET·POST·DELETE | — / `{ username, plan, months }` / `?username` | `{ subscribers }` / `{ ok, until }` / `{ ok }` — billing admins only (`notes_admin_*`): list plans, give one by hand (1–24 months; never over a live Stripe plan), end a hand-given one |
| `/api/jobs` | POST | JSON `{ kind, folder, uploads?: [{ path, name }], … }` | `{ jobId }` — files a web-service job on the owner's key and model, charged to the caller's plan (`kind`: `lesson`, `quiz`, `pictures` + `lesson`, `sheet-new` + `from, to, pages, columns?`, `sheet-continue` / `sheet-review` (+ `all`) / `sheet-edit` (+ `message`) / `sheet-sources` (+ `refs, note`) + `sheet`). Uploads are paths in the caller's own `notes-job-uploads` folder, uploaded by the browser first. 402 when the plan has no generations left this month; 409 while that sheet has a step going (or an upload can no longer be signed); 503 when this server would work the job itself and has no `ANTHROPIC_API_KEY`; 429 at 3 going or 30 filed in the last hour (checked in the database too). Starts working after answering — except when the server has `GENERATOR_RUNNER=vps`: then every job is filed for the generator with each upload's signed read token (a `pictures` job also with an upload token, signed as the caller, for each slide picture it may place: `media: [{ file, token }]`), and its outbox message goes out in the same transaction |
| `/api/jobs/[id]` | GET | — | `{ job }` — `{ id, kind, service, model, status (queued\|running\|done\|error\|cancelled), runner (web\|vps), folder, sheet?, docKey?, request?, log, tokens, result, createdAt, updatedAt }`. A `vps` job is worked by the generator on the VPS (`tools/generator`), never by this app; once one has ended, this request removes its uploads |
| `/api/jobs/[id]` | DELETE | — | `{ ok }` — Stop: cancels a queued or running job and removes its uploads |
| `/api/jobs/[id]/run` | POST | — | `{ outcome: finished\|paused\|busy }` — continues a job no worker holds (paused, or its worker died); answers when it ends or the request's time is nearly up. Always `busy` for a `vps` job, and the page doesn't ask for those. 240/hour |
| `/api/generate/images` | POST | multipart `file, folder, lesson` | `{ jobId }` — picture mode: the slides of a saved lesson; a `/lect` run adds their pictures to it without rewriting it. Own rate budget (30/hour) |
| `/api/media/[folder]/[file]` | GET | — | a slide picture's bytes, read as the caller from the private `notes-media` bucket; 404 when missing or not theirs. `Cache-Control: private, immutable` (the name is the content's hash). Own rate budget (600/minute) |
| `/api/generate/[id]` | GET | — | SSE job log (`line` events, then `end` with status) |
| `/api/generate/[id]` | POST | — | `{ ok, id, title }` — saves a `ready` job's document to Supabase |

Error shape is always `{ error: string }` with a non-2xx status.

**The tree loads in two steps.** `GET /api/tree` used to return every readable
document in the account, and to run a vault import and a full stale-chunk scan
before answering — all on every page load, window focus and refresh, to draw a
list of collapsed folder names. Now the folder list is its own cheap query,
`GET /api/folders/[name]` fetches a folder's documents when it is opened, and
the housekeeping pass is `POST /api/tree`, which the client fires *after* the
tree is on screen. A folder that is
unreadable or absent answers `GET` with empty lists rather than 404 — which
folders exist is what RLS is hiding.

There is no route that *generates* anything itself. Content creation happens via
Claude Code (`/lect` for lessons, `/quiz` for quizzes); these routes start and
observe that local CLI run, and save what it hands back — see
`lib/generate/runner.ts`. The CLI writes nothing: its reply is the document,
which the app checks against the contract and files in Supabase.

| Route | Method | Body/params | Response |
|---|---|---|---|
| `/api/generate` | GET | — | `{ jobs }` — every job this server process knows, newest first, without log bodies. Lets a reloaded client find a run still in flight and re-attach instead of orphaning it |
| `/api/generate` | POST | multipart `file`, `folder`, `kind` | `{ jobId }` — spawns the CLI and returns immediately. For a lesson, the upload's pictures are pulled out first and offered to the run (`lib/generate/media.ts`); the save uploads the ones the lesson uses |
| `/api/generate/images` | POST | multipart `file`, `folder`, `lesson` (doc key) | `{ jobId }` — picture mode on a saved lesson: the run replies with placements (`lib/generate/place.ts`), the app inserts them, checks the lesson and, on save, keeps its key, number and title |
| `/api/generate/[id]` | GET | — | SSE tail: `line`, `tokens`, then `end` with `{ status, tokens, needsAuth }`. `status` is `ready` when the document passed the contract check and waits for the save below. Replays the log from the beginning, so attaching late loses nothing |
| `/api/generate/[id]` | POST | — | `{ ok, id, title }` — names the `ready` document and saves it to Supabase as the caller (RLS). Idempotent; 409 when there is nothing to save. The client calls it as soon as the tail ends `ready`, and on reload for any job still `ready` |
| `/api/generate/[id]` | DELETE | — | `{ ok }` — force-stop (the log view's Ctrl+C) |
| `/api/sheet` | POST | multipart `folder`, `from`, `to`, `pages` (0–30, 0 = no page limit), optional `columns` (2–8; absent = the page size's own), optional `files` | `{ jobId, sheet }` — reads lessons `from`..`to` as the caller, hands them to the CLI as files and runs `/sheet`. Followed and stopped through `/api/generate/[id]` like any job; ends `done`, never `ready` |
| `/api/sheets/[folder]/[id]` | GET | — | `{ html, title, meta, layoutFresh }` — a stored sheet (`layoutFresh`: `meta.layout` was made from this version); `meta` is `{ spec, review: { passes, found, open }, messages: [{ role, text, at }] }` |
| `/api/sheets/[folder]/[id]` | DELETE | — | `{ ok }` |
| `/api/sheets/[folder]/[id]` | POST | `{ newTitle }` | `{ ok }` (rename) |
| `/api/sheets/[folder]/[id]/layout` | POST | — | `{ layout }` — the sheet laid out on this machine's headless Chromium (font, columns, pages, issues, page HTML), stored in `meta.layout`; returned at once when still current. 501 without the CLI or a Chromium-family browser: the view fits the sheet itself |
| `/api/sheets/[folder]/[id]/continue` | POST | — | `{ jobId, sheet, step }` — writes the chapters still pending (`meta.pending`), one run and one save each |
| `/api/sheets/[folder]/[id]/review` | POST | `{ all? }` | `{ jobId, sheet, step }` — reviews the chapters not yet reviewed (all with `all: true`), one fresh session and one save per chapter |
| `/api/sheets/[folder]/[id]/sources` | POST | multipart `refs` (JSON `[{ kind, id }]` of folder lessons/quizzes), `files`, `note` | `{ jobId, sheet, step }` — an edit run that folds new sources in; refs are kept in `meta.spec.extra` for later steps, uploads are used once |
| `/api/sheets/[folder]/[id]/edit` | POST | `{ message }` (≤ 4000 chars) | `{ jobId, sheet }` — a message from the sheet's chat box: an edit run on Opus with every check and the review; saved over the sheet through `/api/generate/[id]` like any job. Needs folder write access; its own rate limit, 30 an hour |
| `/api/sheets/[folder]/[id]/pdf` | POST | `{ stored: true }` or `{ pages, font, columns }` | `{ ok, path }` — prints the pages the browser laid out (checked by `checkSheetPages`) with a Chromium-family browser via the DevTools protocol and saves the PDF in Downloads. Only where the CLI is installed; otherwise 501 `{ fallback: "print" }` and the client opens the print dialog |

**Cheatsheets are generation jobs that are saved as documents.** `/api/sheet`
and a sheet's `/edit` start one in the same job map, so the sidebar row, the
log, abort, the concurrency cap and the save step all come for free. A sheet
is a `kind = 'sheet'` row in its folder, listed by `GET /api/folders/[name]`
as `sheets`. A new sheet shares the generate rate limit; the steps on a stored sheet (edit, continue, review, sources) have their own (30 an hour). A sheet step saves through `POST /api/generate/[id]` like any job, but may save several times: the answer then carries `continued: true` and the job runs on. Only one step runs per sheet at a time (409 otherwise).

**Generation is a background job.** The run belongs to the server process, not to
the dialog: `GenerateJobsProvider` (mounted above `AppShell` in
`app/vault/page.tsx`) owns the job list and the SSE follow, so closing the dialog
leaves the run going, the sidebar keeps a live row, the completion toast still
fires and the tree still refreshes when the document is saved. At most
`MAX_CONCURRENT_JOBS` (3) run at once — each is a real CLI process spending real
tokens, so background must not also mean unbounded.

## Collaboration (`app/api/collab/`)

Folder sharing, membership and discovery. Every handler runs server-side with
the caller's Supabase JWT and delegates to an RPC or an RLS-guarded select —
these routes add no authorization logic of their own, because the database is
the boundary. Model: [collaboration.md](collaboration.md).

| Route | Method | Body/params | Response |
|---|---|---|---|
| `/api/collab/discover` | GET | `?q&limit&offset` | `{ folders: [...] }` — `notes_search_folders`; returns public folders plus the caller's own, never a private one they don't belong to. The term also matches **topics** (a leading `#` is ignored). Search-only: a missing/empty `q` returns `{ folders: [] }` without querying — there is no unfiltered browse-all |
| `/api/collab/my-folders` | GET | — | `{ folders: [...] }` — the caller's own folders with tags/role |
| `/api/sidebar` | GET | — | `{ groups: [{ id, name, hidden }], folders: { [slug]: { group, hidden } } }` — the caller's own sidebar arrangement (0037). A slug with no entry is in the main list and shown |
| `/api/sidebar/groups` | POST | `{ name }` | `{ ok, group }` — a new group of the caller's (1–60 characters, unique per caller ignoring case) |
| `/api/sidebar/groups/[id]` | PATCH·DELETE | `{ name?, hidden? }` / — | `{ ok }` — rename, hide or show the group (a hidden group is listed under Hidden, its folders still in it; 0041), or delete it: its folders return to the main list, no folder is touched |
| `/api/sidebar/folders/[slug]` | PUT | `{ group: id \| null, hidden }` | `{ ok }` — where the caller keeps a folder they can see. Only their own sidebar changes |
| `/api/collab/folders/[slug]/link` | GET·POST·DELETE | — / `{ role?, reset? }` / `?role` | `{ links: { viewer, editor } }` / `{ ok, role, code }` / `{ ok }` — managers only (0038): read the live invite links, get (or with `reset`, replace) the link for `viewer` (default) or `editor`, or turn it off. The URL is `/join/<code>` |
| `/api/collab/links/[code]` | GET·POST | — | `{ status: ok\|member\|invalid, folder? }` / `{ ok, status: joined\|member, slug }` — the person who opened an invite link: GET previews where it leads (name, description, owner, role, member count — nothing inside the folder); POST joins with the link's role and makes the caller follow the link's creator. 404 when the link was reset or turned off |
| `/api/collab/me/profile` | GET·POST | `{ username }` | `{ profile }` / `{ ok }` — GET adds `avatarUrl` (a signed URL, not the stored path), `usernameChangeableAt` and `usernameCooldownDays`. POST takes the username only: the rename cooldown is a trigger on `profiles`, so an early attempt comes back 400 with the database's message. Email, password and the photo are **not** changed here — those go through `/auth/reset` and `me/avatar` |
| `/api/collab/me/avatar` | POST·DELETE | multipart `file` | `{ avatarUrl }` / `{ ok }` — uploads to the `profile-avatars` bucket at `{user_id}/avatar.{jpg\|png\|webp}` (JPEG/PNG/WebP, ≤2 MB) and stores that path on the profile. Storage RLS pins the object to the caller's own prefix; the checks in the handler only fail fast with a readable message |
| `/api/collab/me/tags` | GET | — | `{ created }` — topics the caller authored in `notes_tags`' shared vocabulary. Tags are topics, not access (0026): nothing is held, so there is no DELETE and no POST |
| `/api/collab/me/onboard` | POST | — | `{ joined }` — `notes_onboard()`: viewer of every featured folder plus an accepted follow of their owners, **once per account**; `0` on every later call. Called by `AppShell` on mount |
| `/api/collab/feed` | GET | `?before&limit` | `{ items: FeedItem[] }` — `notes_feed`: `doc` items from folders the caller is a member of, `folder` items for public folders from people they follow. Keyset-paged: pass the oldest `at` as `before`. 400 on a non-ISO `before` |
| `/api/collab/users/[username]` | GET | — | `{ profile }` — avatar (signed), accepted follower/following counts, public folder count, the caller's `followState`; 404 for an unknown username |
| `/api/collab/users/[username]/folders` | GET | `?limit&offset` | `{ folders }` — `notes_user_folders`: public folders plus private ones the caller is in, featured first, discovery shape |
| `/api/collab/me/follows` | GET·POST·DELETE | `?direction=following\|followers&q&limit&offset` / `{ username }` / `?userId&direction` | GET returns one paged, searchable direction as `{ direction, people, total }` — **accepted edges only**, never the whole graph and never a pending one. POST sends a follow **request** (no immediate edge — see "Following requires acceptance" below); following someone lets **them** tag or invite you, but only once they accept |
| `/api/collab/me/follow-requests` | GET·POST | — / `{ followerId, accept }` | `{ requests: [{ followerId, username, avatarUrl, createdAt }] }` / `{ ok }` — GET is the caller's *incoming* pending follow requests; POST answers one via `notes_respond_follow`. Accept turns it into a real (accepted) follow edge, decline deletes the request outright |
| `/api/collab/folders/[slug]` | GET | — | `{ folder, role, members, memberTotal, tags }` — `members` is the first page of 10; 404 when RLS hides it |
| `/api/collab/folders/[slug]/settings` | POST | `{ visibility?, description? }` | `{ ok }` — manage-level; written once by the console's "Save changes", not per keystroke. `discoverable`/`joinPolicy` are retired and rejected as unknown fields |
| `/api/collab/folders/[slug]/tags` | POST | `{ tag }` | `{ ok }` — adds a **topic** (typed freely; an existing slug is reused). Grants no access |
| `/api/collab/folders/[slug]/tags` | DELETE | `?tag` | `{ ok }` |
| `/api/collab/folders/[slug]/members` | GET | `?q&limit&offset` | `{ members: [{userId,username,avatarUrl,role,joinedAt}], total }` — paged (default 10, max 50) and searchable by username |
| `/api/collab/folders/[slug]/members` | POST | `{ userId, role }` | `{ ok }` — role change |
| `/api/collab/folders/[slug]/members` | DELETE | `?userId` | `{ ok }` — remove, or leave when it's the caller |
| `/api/collab/folders/[slug]/owner` | POST | `{ userId }` | `{ status }` — transfer ownership; target must already be a member |
| `/api/collab/folders/[slug]/invitations` | GET | — | `{ invitations: [...] }` — manage-level |
| `/api/collab/folders/[slug]/invitations` | POST | `{ username, role }` | `{ ok }` |
| `/api/collab/folders/[slug]/requests` | GET | — | `{ requests: [...] }` — manage-level |
| `/api/collab/folders/[slug]/requests` | POST | `{ requestId, approve }` | `{ ok }` |
| `/api/collab/join` | POST | `{ slug, owner?, message? }` | `{ status: "joined"\|"requested" }` — always `requested` for a non-member now that join policies are gone; `joined` only means "already a member". Holding a tag grants access without either |
| `/api/collab/invitations` | GET | — | `{ invitations: [...] }` — the caller's inbox |
| `/api/collab/invitations` | POST | `{ invitationId, accept }` | `{ ok }` |

**The two inboxes are one screen.** (A third, tag offers, was retired with tags as access in 0026.) (`/notifications` is in middleware's
`PROTECTED_EXACT`, so a signed-out visitor is redirected to sign-in like
`/account`, `/discover` and `/people` — all four plus `/vault` and every
`/api/*` path are what `PROTECTED_EXACT` and `isProtected` cover.) `/api/collab/invitations`,
and `/api/collab/me/follow-requests` are read together
by `NotificationsProvider` (one fetch each, in parallel, re-run on window
focus) and rendered as a single merged list at `/notifications` — see
[ui-guidelines.md](ui-guidelines.md). Nothing else fetches them, and there is
no notifications endpoint of its own: adding one would be a third read of
two lists that are already this cheap.

`middleware.ts` holds two gates. **Sign-in is required for everything** it
matches — `/api/*`, `/vault/*`, `/u/*`, `/discover`, `/people`, `/account` — with
`/api/auth/*` exempt because that is how a session is obtained; a signed-out
page request redirects to `/auth/sign-in?next=…` and an API request gets 401.

The same middleware also rate-limits everything it matches: 10 requests/10min
per IP on `/api/auth/*`, 5/hour per user on `POST /api/generate`, 60/min per
identity on everything else — a 429 with a `Retry-After` header past the
limit. In-memory per Edge isolate, not a distributed guarantee (see the
comment above `rateLimit()` in `middleware.ts`).

`middleware.ts` also generates a fresh Content-Security-Policy nonce per
request and sets it as the response's `Content-Security-Policy` header
(`script-src 'self' 'nonce-…'`, scoped `img-src`/`connect-src` to the app's own
Supabase project origin, `object-src 'none'`, `frame-ancestors 'none'`). The
nonce is why this needs middleware rather than a static header in
`next.config.mjs` (which still carries the request-invariant headers —
HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy,
Permissions-Policy): Next's own App Router injects inline hydration scripts
on every page, and a static `script-src` with no nonce would silently block
them.

An install with
no Supabase configured fails the gate rather than skipping it — Supabase is the
store, so there is nothing to show a signed-out visitor either way.

That is the **only** gate — there is no read-only mode. Every instance is
writable by whoever runs it, because generation spawns that person's own Claude
Code CLI on their own subscription; there is no shared resource for a server-wide
flag to protect. What an instance can do is decided by what it has: a box with no
local `claude` binary cannot generate, and RLS decides every write, so no flag is
needed to restate either.

## Data layer (`lib/vault/store.ts`)

Not an HTTP surface — the three Go sidecars (`vaultd`, `indexd`, `stored`) are
gone, and with them the internal wire contract this section used to document.
Route handlers call these functions, which query Supabase as the signed-in user.

| Function | Notes |
|---|---|
| `listFolders()` | `{ folders: [{ name, displayName }] }`; `name` is the slug (identity), `displayName` is the renameable label. Every readable folder, including empty ones. Slugs are deduplicated — a shared folder colliding with the reader's own is one row, as it is everywhere else, and the reader's own copy's name wins the display label |
| `listFolderDocs(slug)` | `{ lessons, quizzes }` for one folder, spanning every folder the slug resolves to (the rule `loadDoc` opens them by); empty lists when nothing is readable |
| `createFolder(slug, displayName?)` | idempotent; new folders start private and undiscoverable — sharing is an explicit later act |
| `deleteFolder(slug)` | soft delete, cascading to the folder's documents |
| `renameFolder(slug, newName)` | display name only — the slug is identity and never changes, same rule `renameDoc` uses for a document's title |
| `loadDoc(folder, id, kind)` | `{ html, title }`; "not found" also means "not readable", deliberately — a probe must not confirm a private folder's contents |
| `saveDoc(input)` | upsert keyed by (folder, kind, docKey); returns `false` when nothing changed, and rewrites the document's search chunks when something did |
| `deleteDoc(folder, id, kind)` | tombstone; drops the chunks outright, then renumbers the folder's remaining documents of that kind 1..n (`seq` only — the doc key keeps its prefix) |
| `renameDoc(folder, id, kind, title)` | title only — id, key and slug are identity |
| `reindexStale(limit)` | re-chunks documents whose index is missing or built from an older `version` |

`lib/vault/helper.ts` wraps these as `loadLesson`/`loadQuiz`/etc. — pure
lesson-vs-quiz translation, no logic. Deletes are tombstones (`deleted = true`,
`version + 1`), never row removal.

Lessons and quizzes share a folder but never collide: a document's identity is
(folder, kind, doc key), and each kind has its own independent `seq` counter,
assigned by `lib/generate/save.ts` at save time. `seq` is the shown number
and always runs 1..n with no gaps: a delete renumbers, and a save renumbers
first too. The doc key (`01-intro`) is identity and never changes, so after a
renumber its prefix can differ from `seq`; a new key that would collide with a
live one gets a `-2` suffix.

## Search functions (Postgres)

`lib/search/search.ts` is the only caller. Both are SECURITY INVOKER, so the
`notes_doc_chunks` SELECT policy — not the function — decides what is
searchable. Defined in `supabase/migrations/0015_notes_search_chunks.sql`; see
[architecture.md](architecture.md#search-postgres).

| Function | Params | Notes |
|---|---|---|
| `notes_search_chunks` | `p_q, p_folder, p_kind, p_limit` | full-text over chunk `heading + topic + keywords + body`, ranked by `ts_rank`; `websearch_to_tsquery` ANDs bare words |
| `notes_related_docs` | `p_folder, p_id, p_kind, p_limit` | other documents scoring on this one's own keywords |

`kind` is `lesson` (default) or `quiz`. Search result chunk
shape: `{ folder, id, kind, title, topic, heading, summary, keywords, seq,
headingIndex, score, html? }` — `headingIndex` is the 0-based occurrence of
the heading text within its document (headings repeat), used by the viewer
to scroll to the matched section. `/search` always answers
`mode: "keyword"`; the field stays because callers already read it.

## Collaboration account sign-in (`/api/auth/collab`)

Identifies a person to other people (the account behind folder sharing) —
separate from the Claude Code CLI sign-in below. Password with a mandatory
email second factor: the password is checked server-side against an in-memory
cookie jar so it never mints a session, and only `verifyOtp` on the 8-digit
emailed code mints one. So a session needs both factors, structurally — there
is no `mfa_ok` flag to forge and no middleware gate. Codes are typed, not
clicked, so no email link is followed and the project's Auth Site URL is never
hit. Pairs with `app/auth/{sign-in,sign-up,reset}` and `lib/auth/collab.ts`.

Password recovery is the one link-based flow, because there is no password left
to prove with: `reset` emails a link whose `redirectTo` is this app's
`/auth/callback`, that route exchanges it for a session, and `set-password`
writes the new password with it. `reset` therefore runs on the **cookie-bound**
client, unlike every other pre-session step — the PKCE code verifier has to
survive in the caller's browser or the exchange fails, which is also why the
link must be opened in the browser that requested it.

| Endpoint | Method | Body | Response |
|---|---|---|---|
| `/api/auth/collab` | POST | `{ action: "signup", email, password }` | `{ ok, factor: "signup" }` — creates the account, emails a confirm code. `409 { error, code: "email_taken" }` when the email is already registered — Supabase ships zero `identities` on a repeat signup instead of an error, so no code goes out and the client redirects to sign-in rather than leave the reader on a code screen waiting for an email that never comes |
| `/api/auth/collab` | POST | `{ action: "password", email, password }` | `{ ok, factor: "email" }` — verifies the password (no session), emails a login code; `401` on bad creds. `retryAfter` (seconds) is added when Supabase's one-email-a-minute limit held back a new email: the code already sent still works, and the code step says so. `429` at the project's hourly email cap, `502` when the email could not be sent |
| `/api/auth/collab` | POST | `{ action: "verify", email, token, factor }` | `{ ok }` — `verifyOtp` on the 8-digit `token` mints the session (`factor` `"email"`\|`"signup"`); a non-numeric token is rejected |
| `/api/auth/collab` | POST | `{ action: "reset", email }` | `{ ok, factor: "recovery" }` — emails a recovery **link** pointing at `/auth/callback`; never reveals if the email exists |
| `/api/auth/collab` | POST | `{ action: "set-password", password }` | `{ ok }` — sets the password on the session `/auth/callback` just created; `401` if that link expired |

Needs `NEXT_PUBLIC_SUPABASE_URL`/`_ANON_KEY` (else `501`). Supabase template
requirements follow the split: **"Confirm signup" and "Magic Link" must expose
`{{ .Token }}`** (they carry the sign-up and sign-in codes — on the default
templates no code is sent and neither flow can complete), while **"Reset
Password" keeps the default `{{ .ConfirmationURL }}` link**. "Confirm email"
must stay ON, and every origin the app is served from needs `/auth/callback` in
the project's Redirect URLs — the deployment's URL for a hosted reader, and a
port wildcard (`http://127.0.0.1:*/auth/callback`) for the desktop build, which
starts Next on a free port chosen at launch (`desktop/src/lib.rs`). Without a
matching entry Supabase ignores `redirectTo` and sends the user to the
project's Site URL instead, so recovery would land in another app.

## The connector (`/api/mcp`, `/api/oauth/*`)

The Notecom MCP tools for claude.ai and the phone app, signed in with OAuth
2.1. The app is its own authorization server, and every token is sealed, not
stored. Design: [architecture.md](architecture.md), "The connector". All of
these need `MCP_TOKEN_SECRET`, and answer 501 (metadata: 404) without it.
None reads a cookie. Except for the consent step, they answer CORS with `*`.

| Endpoint | Method | Body/params | Response |
|---|---|---|---|
| `/.well-known/oauth-protected-resource[/api/mcp]` | GET | — | RFC 9728 metadata: `resource` (`<origin>/api/mcp`), `authorization_servers: [<origin>]` |
| `/.well-known/oauth-authorization-server` | GET | — | RFC 8414 metadata: the endpoints below, `code` only, S256 only, auth methods `none` / `client_secret_post` / `client_secret_basic` |
| `/api/oauth/register` | POST | RFC 7591 JSON: `redirect_uris` (1–10: https, loopback http, or a reverse-domain app scheme), `client_name`, `token_endpoint_auth_method` | `201` with `client_id` (the sealed registration) and `client_secret` when one was asked for; `400 invalid_redirect_uri` / `invalid_client_metadata` |
| `/oauth/authorize` | GET (page) | `response_type=code`, `client_id`, `redirect_uri`, `code_challenge` + `S256`, `state`, `resource?`, `scope?` | Consent page. An unknown client or unregistered `redirect_uri` is shown, never redirected to; any other fault redirects back with `error` (`unsupported_response_type`, `invalid_request`, `invalid_target`). "Don't connect" redirects with `access_denied` |
| `/api/oauth/authorize` | POST | `{ email, token, request }` — the emailed code after the password step (`/api/auth/collab` `password`), and the page's query string | `{ redirect }` to the client with `code`, `state`, `iss`; `401` wrong or expired code. Same-origin only; shares the sign-in rate limit |
| `/api/oauth/token` | POST | form: `grant_type=authorization_code` (`code`, `code_verifier`, `redirect_uri?`, `resource?`) or `refresh_token` (`refresh_token`), plus `client_id` (and the secret, if registered with one) | `{ access_token, token_type: "Bearer", expires_in, refresh_token }`, `no-store`. `401 invalid_client`, `400 invalid_grant` / `unsupported_grant_type` / `invalid_target` |
| `/api/oauth/revoke` | POST | form: `token`, `client_id` | `200` always (RFC 7009); a token of this client signs its Supabase session out |
| `/api/mcp` | POST | MCP JSON-RPC, `Authorization: Bearer <access token>` | Streamable HTTP, stateless, JSON replies. `401` with `WWW-Authenticate: Bearer resource_metadata=…` when the token is missing, bad, expired or for another resource. A tool call over its hourly limit gets a tool result with `isError` |
| `/api/mcp` | GET, DELETE | — | `405`: no stream and no session to end |

Tools: `tools/notecom-mcp/src/tools.ts` and `library.ts`, every one but the two
that read files on the reader's machine. Rate limits: architecture.md.

## Claude Code sign-in (`/api/auth`)

Drives the local CLI's own auth so an expired session can be fixed from the
app instead of a terminal the packaged build doesn't have. `lib/auth/cli.ts`
shells out to `claude auth status|login|logout`; the app never reads, stores
or forwards the credential — the CLI keeps it, exactly as from a terminal.
There is deliberately no API-key field.

| Endpoint | Method | Body/params | Notes |
|---|---|---|---|
| `/api/auth` | GET | — | `{ loggedIn, authMethod }` from `claude auth status --json` |
| `/api/auth` | POST | `{ action: "login", mode }` | starts `claude auth login` (`claudeai` or `console`); one flow at a time |
| `/api/auth` | POST | `{ action: "code", code }` | forwards a pasted authorization code to the waiting CLI's stdin; never stored |
| `/api/auth` | POST | `{ action: "logout" }` | clears the CLI's stored credential |
| `/api/auth` | DELETE | — | cancels the in-flight login |
| `/api/auth/stream` | GET | — | SSE: `line`, `meta` (OAuth url, awaitingCode), `end` |

Never gated: signing the CLI in is how a user makes generation work on their own
machine. Success is confirmed by re-reading `auth status`, not by the login
process's exit code.

Error shape is `{ error: string }` with a non-2xx status across every route.
