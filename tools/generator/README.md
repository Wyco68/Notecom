# generator

Writes every Notecom generation on the VPS — lessons, quizzes, slide pictures
added to a lesson, and a cheatsheet's writing, edits and review — on the
owner's Anthropic API key, from a queue fed by a transactional outbox. Why and
how it fits the app: [docs/architecture.md](../../docs/architecture.md), "The
generator on the VPS".

```
 browser ──POST /api/jobs──▶ app (Vercel)
                              │  signs the uploads' read URLs as the reader
                              │  (pictures: and an upload URL per picture)
                              ▼
            notes_enqueue_job (one transaction)
            ├─ notes_jobs        row, runner = 'vps'
            ├─ notes_job_outbox  'filed'
            └─ NOTIFY notes_job_outbox (on commit)
                              │
 ┌──────────── VPS ───────────┼──────────────────────────────────────────┐
 │  generator                 ▼                                          │
 │   relay  ── LISTEN / poll ─ take → publish → mark (one transaction) ──┼─▶ nats (JetStream,
 │   worker ◀── pull, one message per free slot ──────────────────────────┤   work queue, on disk)
 │     claim (notes_gen_claim) → read upload (signed URL) → AI call      │
 │     (counted: notes_gen_ai_call) → checks → fix rounds → save         │
 │     (doc + chunks, or sheet + job state; pictures to notes-media      │
 │     with their signed upload URLs) + result, one transaction         │
 │     progress + lease + ack wait renewed every 15 s                    │
 └──────────────────────────────────────────────────────────────────────┘
 browser polls GET /api/jobs/[id] for the log, as for any job
```

| Path | What |
|---|---|
| `cmd/generator` | entry point: relay and worker (`MODE=all\|relay\|worker`), health endpoint, graceful hand-back on stop |
| `internal/relay` | outbox → JetStream |
| `internal/queue` | the JetStream stream (`NOTECOM_JOBS`, work-queue retention) and durable consumer (`generator`) |
| `internal/worker` | claim, steps, heartbeat, hand-back, save |
| `internal/store` | every database call — the `notes_gen_*` functions and nothing else |
| `internal/ai` | Claude (official Go SDK, fallbacks on), OpenAI, OpenRouter, Gemini — fixed hosts |
| `internal/contract`, `internal/search` | ports of `lib/generate/validate.ts` (lessons, quizzes, sheets) and `lib/search/chunker.ts` |
| `internal/sheet`, `internal/place`, `internal/media` | ports of `lib/sheet/sources.ts` + `lib/sheet/sections.ts`, `lib/generate/place.ts`, and the deck half of `lib/generate/media.ts` |
| `internal/jsstr` | the JavaScript string rules (UTF-16 lengths, `\s`, `trim`) the ports follow |
| `internal/source`, `internal/uploads`, `internal/vault`, `internal/prompt` | upload → message parts, signed-URL reads and picture uploads, key decryption, system prompts from `docs/` and `.claude/commands/` |

Every port is held to the TypeScript by `testdata/parity.json`, which
`testdata/parity.mjs` writes from the app's own code.
| `deploy/` | compose file, NATS config, env template and `deploy.sh` for the VPS |

## One-time setup

1. **Database** — apply `supabase/migrations/0036_notes_generator_outbox.sql`
   (and, after 0039, `0040_notes_generator_sheets_pictures.sql`), then give
   the role a password, in the Supabase SQL editor (keep the password out of
   git and chat):

   ```sql
   alter role notes_generator with login password '<openssl rand -base64 32>';
   ```

2. **VPS** (`carpart`, user `deploy`) — the generator lives beside the other
   apps but on its own network; Caddy is not involved.

   ```bash
   mkdir -p ~/server/apps/notecom-generator && cd ~/server/apps/notecom-generator
   # copy deploy/docker-compose.yml, deploy/nats.conf, deploy/deploy.sh here
   echo "NATS_TOKEN=$(openssl rand -hex 32)" > .env && chmod 600 .env
   cp .env.example .env.production && chmod 600 .env.production   # then fill it in
   ./deploy.sh
   ```

   `DATABASE_URL` uses the **session** pooler (port 5432) with the user
   `notes_generator.<project-ref>`, in keyword form so the password needs no
   URL-encoding. `ANTHROPIC_API_KEY` is the owner's API key every job runs
   on; readers pay through their plan (migration 0039). It must be an API key,
   not a Claude Pro/Max login — Anthropic's terms keep a subscription to its
   holder's own use. (Without it the generator falls back to readers' own
   saved keys and needs `AI_KEYS_SECRET`, the app's secret.)
   The box is already logged in to `ghcr.io` (its other apps pull from it),
   so the image pulls whether or not the package is public.

3. **App** — set `GENERATOR_RUNNER=vps` in the Vercel project's environment
   and redeploy. Every job filed from then on goes to the VPS; unset it to go
   back. Jobs already filed keep their runner. With it set, the app needs no
   `ANTHROPIC_API_KEY`.

   Moving pictures and cheatsheets over (0040) goes in this order, since an
   app that sends them before the database or the generator takes them gets
   refused jobs: apply 0040, deploy the generator image built from the same
   commit, then deploy the app — and only then remove `ANTHROPIC_API_KEY`
   from Vercel.

## Deploying

Pushing to `main` builds `ghcr.io/wyco68/notecom-generator:sha-<commit>` (and
`latest`) after the tests pass. Then, on the VPS:

```bash
~/server/apps/notecom-generator/deploy.sh sha-<commit>
```

Running jobs save the reply so far and go back in the queue when the old
container stops; the new one continues them. To have CI do this, set the
repository variable `GENERATOR_DEPLOY=true` and the secrets `VPS_HOST`,
`VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` (production environment).

## Operating

- Logs: `docker logs -f notecom-generator` (JSON, one line per event; keys
  and upload tokens are never logged).
- Health: the container's healthcheck (`/generator -healthcheck`) — database
  reachable and NATS connected.
- Queue: `docker exec notecom-nats wget -qO- 'http://127.0.0.1:8222/jsz?streams=true'`.
- Stuck job? The page shows its log. A job whose message was lost is filed
  again within ~11 minutes; any job is given up on six hours after filing.
- Rotating `ANTHROPIC_API_KEY`: change it here and redeploy. (Vercel needs a
  copy only if the app works jobs itself, without `GENERATOR_RUNNER=vps`.)
- A pictures job's upload URLs last two hours: one that waits longer in the
  queue fails with "the pictures couldn't be stored", and the reader starts
  it again.
- Memory on the 1 GB box: ~4 MB idle each for the generator and NATS; a job
  sending a 20 MB PDF peaks around 80 MB. Limits are in the compose file.

## Testing

```bash
cd tools/generator
go test ./...                       # unit tests, incl. parity with the TypeScript
scripts/it.sh                       # end to end: Postgres 17 + NATS in Docker
node testdata/parity.mjs            # after changing a file it copies, or a prompt doc
```

`internal/it` files jobs as a reader, runs the relay and worker with a
stand-in AI service, and checks: a lesson written, fixed once and saved with
its chunks; slide pictures placed in a saved lesson after one fix, stored at
their content-named paths with the reader's upload tokens, the lesson and its
chunks moved to the next version — and a token for another path storing
nothing; a cheatsheet written chapter by chapter (a fix round, the sheet
created by the first save), reviewed, and edited while the reader changes
its meta, whose change survives; a job stopped at its ceiling of AI calls; a
shutdown mid-reply handed back and continued by the next worker; a reader's
Stop noticed mid-call; a folder whose write access was lost left untouched; a
bad upload token reported to the reader; and what `authenticated` and
`notes_generator` may not do.
