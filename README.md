# leasebox

Multiplayer workspace & shared OpenCode workbench on Cloudflare: **one Durable Object per workspace**, **leases** + **etags** that prevent lost writes, a **change log** for git sync, **shared chats with Fork & Continue**, an **outbound local runner (`runner/runner.mjs`)** driving `opencode run`, **presence** over hibernating WebSockets, and **bytes in R2** with the DO holding only authority.

The point is to keep shared state honest and free-tier safe: *can two agents or teammates clobber the same file or overwrite a running turn?* Answer: no, and the mechanism is explicit.

## Model

| Concept | Where it lives | Meaning |
|---|---|---|
| Workspace | one DO, keyed by name in the URL | single-threaded by construction — no CAS, no retries |
| File record | DO storage, key `f:<path>` | `{path, etag, size, version, holder, leaseExpiresAt}` — **metadata only** |
| Lease | DO storage | who may write a path, with a TTL so a dead client cannot wedge a file |
| etag | SHA-256 prefix of the content | what the writer *believed* the file was when it started |
| Change log | DO storage, key `log:<seq>` | every committed write/delete, replayable by `committer/` or `runner/` |
| Shared chats | DO metadata (`chat:<id>`) + R2 `<ws>/_chats/<id>.json` | team-visible transcripts, active turn-lease (`409` while running), and fork lineage |
| Outbound runner | `runner/runner.mjs` (`WS /v1/:ws/runner`) | connects outbound from your machine; runs `opencode run --format json --session [--fork]` |
| **Bytes** | **R2, key `<workspace>/<path>`** | file and chat transcript bytes; the DO never stores payloads |
| Presence | WebSocket attachments | who is connected and which file/chat they are viewing |

Write requires **both**: you must hold a live lease, and your `expectedEtag` must equal the current etag (`null` means "the file does not exist yet"). A lease alone is last-write-wins. The etag is what makes the lost update impossible.

### The R2 split

The DO is the **authority**; R2 is the **store**. On an accepted write the DO hashes the bytes, uploads them to R2 under `<workspace>/<path>` with the etag and version in `customMetadata`, and only then advances the record and the log. If the upload fails, no record moves — there is no version that claims content which does not exist.

Shared chat transcripts live in R2 under `<workspace>/_chats/<chatId>.json` (`_chats` is reserved and excluded from `/v1/:ws/files`), keeping chat storage separate from repository files while enforcing the same `Meter` guardrails.

Consequences, all measured in `test/r2split.test.mjs`:

- the change log carries `{seq, op, path, etag, size, version, at, holder}` and **no payload** — 132 bytes per entry instead of the file
- the DO's SQLite holds ~90–130 byte rows; a 4 KB file leaves no trace in it
- `GET /v1/:ws/content?path=` streams the bytes back from R2
- `DELETE /v1/:ws/file` removes both the record and the R2 object, and logs `op: "delete"`

Blob keys are workspace-scoped, so two workspaces never collide in one bucket, and the DO derives its own workspace from `ctx.id.name` rather than trusting the caller.

## API

Set `LEASEBOX_TOKEN` as a Worker secret (`npx wrangler secret put LEASEBOX_TOKEN`) or `--var LEASEBOX_TOKEN:<token>` in `wrangler dev` to require `Authorization: Bearer <token>` (or `?token=` for browser/WS links, automatically stripped into `localStorage` by the UI).

```
GET    /v1/:ws/files
GET    /v1/:ws/file?path=
GET    /v1/:ws/content?path=
GET    /v1/:ws/changes?since=&limit=
GET    /v1/:ws/presence            roster over HTTP
WS     /v1/:ws/presence?name=      live roster + chat/runner events over hibernating WS
POST   /v1/:ws/lease               {path, holder, ttlMs?}
DELETE /v1/:ws/lease               {path, holder}
PUT    /v1/:ws/file                {path, holder, expectedEtag, content}
DELETE /v1/:ws/file                {path, holder}
GET    /v1/:ws/chats               list workspace chats (updatedAt desc)
GET    /v1/:ws/chat?id=            fetch chat metadata + turns from R2
POST   /v1/:ws/chat                create or fork chat (parentChatId, upToTurn?)
POST   /v1/:ws/chat/turn           enqueue turn (409 while chat turn-lease is active)
GET    /v1/:ws/runner/status       runner online state & active job
WS     /v1/:ws/runner              outbound WebSocket bridge for runner/runner.mjs
GET    /v1/__usage                 account + workspace Meter guardrail counters
```

Status codes carry the semantics:

| Code | Meaning |
|---|---|
| 409 `held` / `running` | someone else holds the file lease, or a chat turn is already running |
| 409 `stale` | your `expectedEtag` is out of date — re-read and retry |
| 423 `held-by-other` | your lease expired and was taken over |
| 403 `no-lease` | nobody holds a lease on this path |
| 413 `too-large` | content over `maxFileBytes` (512 KB by default) — git's answer is "no", and so is this |
| 400 | unsafe path (`..`, absolute, empty, or reserved `_chats/*`) — the path becomes an R2 key |


## Guardrails — the system refuses to exceed the free tier

The free tier is not a limit the platform enforces for you; it is a limit you cross and get billed on. So the budget is enforced in code, on both sides, and the refusals are explicit.

### Server side — a `Meter` Durable Object

One account-wide DO (`Meter`) holds the counters and the caps. The workspace DO consults it before every mutation, and **the write is rolled back if the meter refuses** (the R2 object is deleted again, so a refused write leaves nothing behind).

| Limit | Default | Free-tier ceiling it protects |
|---|---|---|
| `maxR2Bytes` | 5 GB | R2 storage is 10 GB |
| `maxWorkspaceBytes` | 512 MB | one workspace must not eat the bucket |
| `maxWorkspaceFiles` | 5,000 | file count, and the DO row count behind it |
| `maxDailyWrites` | 20,000 | DO row writes are 100,000/day (each write costs ~3) |
| `maxDailyReads` | 50,000 | DO requests are 100,000/day |
| `maxWorkspaceDailyReads` | 20,000 | one workspace cannot drain the account budget |
| `maxDailyMessages` | 400,000 | WebSocket messages bill 20:1 against the request ceiling |
| `maxLogEntries` | 2,000 | the change log is the only thing that grows forever |
| `maxFileBytes` | 512 KB | per file, matching git's own answer |
| `maxReadsPerMinute` | 60 | burst rate per workspace, refused with 429 |

Counters reset at 00:00 UTC. Limits live in the `GUARDRAILS` var (JSON) so they can be retuned without touching code:

```bash
wrangler.jsonc → vars.GUARDRAILS
```

`maxFileBytes` is the per-file limit the write path actually applies: a body over it is refused `413 too-large` before anything reaches R2.

Over-cap behaviour:

- writes → **429** with `{reason: "quota", limits: {...}}`, and no content stored
- reads → **429** `read budget exhausted`; the client is expected to back off
- the change log is **compacted** to `maxLogEntries`; a committer whose cursor fell out of the window gets `resync: true` and does a full snapshot instead of silently missing edits

Read accounting is batched ten-to-one: the workspace DO charges the meter every tenth read, so enforcement costs ~10% overhead instead of doubling the request count. Reads are budgeted at the router boundary, so `/changes` is no longer the only metered route: `/files`, `/file`, `/content`, `/changes`, `/chats`, and `/chat` all spend the per-workspace burst budget and answer `429 read budget exhausted` when it runs out. `/v1/__usage` and `OPTIONS` stay exempt because they are the observability and preflight surfaces, and so do the live-socket views `presence` and `runner/status`.

### Client side — the committer

The committer was the real risk: polling every second is **86,400 requests/day** on a 100,000/day ceiling. Now:

- **exponential backoff** — 2 s doubling to 60 s when idle, reset on activity
- **jitter** — ±20%, so several committers don't sync up
- **daily poll budget** (`DAILY_POLL_BUDGET`, default 20,000) — it stops polling and says so
- it backs off when the worker answers 429, and resyncs when the log window moved

Measured: an idle committer makes **4 polls in 15 seconds** where a naive 1.5 s poller would make 10.

### Measured against the real platform

`npm run usage` queries Cloudflare's own GraphQL analytics and prints today's real numbers against the ceilings:

```
Cloudflare actual usage for "leasebox" today (UTC)
  worker requests        227  0.23% of the 100,000/day free ceiling
  subrequests            222  0.22% of the 100,000/day DO free ceiling
  billable total         449  0.45% of the request ceiling
  errors                   0
```

It exits non-zero above 80% of the ceiling, so it can be a cron job or a pre-commit hook.

## The git writer (`committer/`)

A local process on the box — not a Worker, because a Worker cannot run `git` — that replays the DO's change log into a working tree and commits it.

```
DO (change log)  ──poll since=cursor──►  committer.mjs  ──►  git add/commit/push
```

It writes only the paths it received, adds only those paths, and commits nothing when the log is empty. `verify` compares the working tree against the worker's etags and exits non-zero on drift — that is the "git is the source of truth" check, because when the two disagree, git wins and the worker is the thing that is wrong.

```bash
WORKER_URL=https://<your-worker>.workers.dev \
WORKSPACE=my-repo REPO_PATH=/path/to/repo \
node committer/committer.mjs run      # poll + commit
node committer/committer.mjs verify   # drift check, exit 1 on drift
```

## Outbound OpenCode runner (`runner/`)

Instead of exposing local ports or running a remote IDE, `runner/runner.mjs` connects **outbound** to `WS /v1/:ws/runner`, pulls workspace edits, runs `opencode run --format json --session <id> [--fork]`, streams chunks and tool events back to all connected peers, and pushes file changes through leased `PUT`/`DELETE` requests:

```bash
WORKER_URL=http://127.0.0.1:8787 \
WORKSPACE=demo \
LEASEBOX_TOKEN=your-secret-token \
REPO_PATH=/path/to/repo \
node runner/runner.mjs
```

## Presence

Sockets are accepted with `ctx.acceptWebSocket`, which is the **hibernation** API: an idle workspace costs nothing, and the object can be evicted between events. Presence state lives in the socket *attachment*, not in instance memory, so it survives that eviction by construction.

Rosters are broadcast **on change only** — a connect, a focus change, a close. There is no timer. That matters on the free tier: WebSocket messages bill 20:1, so one focus change with N people online costs N messages (≈N/20 requests), and a timer-driven presence channel would burn the 100k request/day ceiling on its own.

```bash
open "http://127.0.0.1:8787/?ws=demo&name=you"
```

## Run it

```bash
npm install
npx wrangler types          # regenerate worker-configuration.d.ts
npx tsc --noEmit            # strict; no `any`, no unvalidated casts
npx wrangler dev --port 8787 --ip 127.0.0.1

npm test                    # every hermetic suite: 6 core (97 checks) + meter-invariants + chat-fork + runner
node test/e2e.test.mjs      # 2-user Playwright + runner + wrangler dev (manual: needs Playwright)
```

Each run uses a fresh workspace id, so the suites are hermetic and can be pointed at a live deployment without state bleed.

## Deploy

Plain `wrangler deploy` uses the `wrangler.jsonc` in this repo:

```bash
npx wrangler login
npx wrangler r2 bucket create leasebox-content
npx wrangler secret put LEASEBOX_TOKEN   # optional shared bearer token
npx wrangler deploy
```

### ⚠️ R2 must be enabled on your Cloudflare account

If `npx wrangler r2 bucket create leasebox-content` fails with `[code: 10042]`:

1. Open `https://dash.cloudflare.com/<account-id>/r2/buckets` in the Cloudflare Dashboard
2. Click **Enable R2** (and complete billing setup if prompted)
3. Run `npx wrangler r2 bucket create leasebox-content && npx wrangler deploy`

To remove the deployment: `npx wrangler delete leasebox`.

### CI

`.github/workflows/ci.yml` runs on every push to `main` and on every pull request: `npm ci`, `npx tsc --noEmit`, a local `wrangler dev` on :8787, then `npm test` on Node 24, then one more `chat-fork` run with `LEASEBOX_URL` pointing at that worker so its live route block runs too. Any non-zero exit fails the job. It does not deploy, and it does not run `test/e2e.test.mjs` — that suite needs Playwright and a browser binary, which are not dependencies of this repo, so it stays manual.

## Evidence

| Suite | Assertions | What it pins down |
|---|---|---|
| `lease.test.mjs` | 25 | leases, etags, refusals, parallel arbitration |
| `committer.test.mjs` | 17 | git commits from worker writes, no drift |
| `presence.test.mjs` | 9 | roster, focus changes, idle silence |
| `r2split.test.mjs` | 19 | bytes in R2, metadata in the DO, delete path |
| `client-guardrails.test.mjs` | 5 | backoff, daily poll budget |
| `guardrails.test.mjs` | 22 | every cap, resync, rollback on refusal |
| `meter-invariants.test.mjs` | 42 | overwrite delta accounting, read caps on every read route, optional `expectedEtag`, per-file limit |
| `chat-fork.test.mjs` | 80 live / 73 + 1 skipped offline | shared chat R2 persistence, turn-lease `409`, fork lineage, quota rollback |
| `runner.test.mjs` | 17 | outbound runner WS, `opencode` streaming, writeback, disconnect recovery |
| `e2e.test.mjs` | 16 | 2-user Playwright (`alice` & `bob`), `@file` mentions, fork & continue, `--fork` |

All suites pass against local `workerd` + local R2 emulation. `guardrails.test.mjs`, `meter-invariants.test.mjs`, `runner.test.mjs`, and `e2e.test.mjs` each spawn an isolated `wrangler dev` instance with a temporary persist directory so runs remain hermetic; `chat-fork.test.mjs` runs without a server unless you point it at one with `LEASEBOX_URL`.

`chat-fork.test.mjs` runs without a server unless you point it at one with `LEASEBOX_URL`; with one, its live route block runs too (80 assertions instead of 73 + 1 skipped). `e2e.test.mjs` stays manual and needs a browser. `npm test` prints the real total for the hermetic suites it runs.

Transcripts in `test/evidence-*.txt`. The load-bearing ones:

- 25 parallel lease attempts on one path → exactly **1** holder, 24 refused
- a stale `expectedEtag` → 409, with the current etag returned so the client can retry
- an expired holder whose lease was taken over → 423, the write is refused
- two agents writing through the worker → **two commits in a real git repo**, contents byte-identical
- one focus change → **exactly one** broadcast per connected client, and an idle roster sends **nothing**
- a 4 KB write leaves **zero** payload bytes in the DO's SQLite; the R2 object table holds the key, the size, and the etag in `customMetadata`; a deleted file leaves the object table entirely
- the daily write cap refuses with 429 and **rolls the R2 upload back** — the refused path 404s afterwards
- a committer whose cursor fell out of the compaction window is told to resync and rebuilds the whole workspace


## Free tier

`cf-architect budget` on the post-split shape (1.5 GB of content, 3k writes, 30k reads, 2k DO writes/day, 5k requests/day):

```
r2 storage              1.50 GB           10.00        8.50  pass
r2 class A           3,000 ops/mo      1000000.00   997000.00  pass
r2 class B          30,000 ops/mo      10000000.00 9970000.00  pass
do sqlite               0.10 GB            5.00        4.90  pass
do writes            2,000 rows/day     100000.00    98000.00  pass
do requests          5,000 req/day      100000.00    95000.00  pass
```

Fits on every dimension with room to spare. The split is what makes it comfortable: before it, every byte of content sat in DO storage against a 5 GB **account-wide** ceiling; now DO storage is metadata and R2 holds the 10 GB of bytes with zero egress.


## What this is not

- Not a filesystem. R2 holds bytes; this holds the *authority* over them. The streaming layer is a separate build (range GETs + a FUSE shim), and it is the part that is hard.
- Not a merge engine. Two agents editing the same paragraph still means one of them loses. That is what a CRDT would fix, and it is deliberately not here: a second writable authority is how these systems drift.
- Not git. The commit authority stays where it is. The DO is the write path; git is the record, and `verify` exists so drift is detectable.
- **Hibernation was not observed, only used.** The sockets are accepted through the hibernation API and state lives in attachments, so eviction is safe by construction — but no local harness forces a DO eviction, so that specific claim is untested.
- **Not a media store.** 512 KB per file, text only, because git refuses the same. Video and audio want presigned direct-to-R2 uploads, which do not exist yet.

## Next

1. Enable R2 in the dashboard, create the bucket, deploy the split build, and re-run every suite live.
2. `holder` → a real identity (session, agent id, Tailscale node).
3. Lease renewal instead of expiry-by-TTL for long sessions.
4. Presigned PUT/GET for large media, so bytes never pass through the Worker or the DO.
5. A nightly `npm run usage` cron (or a systemd timer) that fails loudly before the 80% line.



