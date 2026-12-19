# leasebox

Multiplayer workspace and shared OpenCode workbench on Cloudflare: one Durable Object per workspace, leases and etags guarding writes, R2 holding bytes.

**Golden invariant:** a write requires both a live lease and a matching `expectedEtag`; the Durable Object is the sole authority, and R2 is only the store. No record advances unless its R2 upload succeeds.

## Where Things Live

| Path | Purpose |
| :--- | :--- |
| `src/` | Worker entry, workspace DO, Meter DO, chats, runner hub, UI |
| `src/index.ts` | Router and request/WebSocket handling |
| `src/chats.ts` | Shared chat metadata, turn leases, fork lineage |
| `src/meter.ts` | Account and per-workspace guardrail counters |
| `src/runner-hub.ts` | Outbound runner WebSocket bridge |
| `src/ui.ts` | Browser workspace UI |
| `test/` | Hermetic Node suites and evidence transcripts |
| `runner/runner.mjs` | Outbound local OpenCode runner |
| `committer/committer.mjs` | Change-log replay into a git working tree |
| `guardrails/usage.mjs` | Cloudflare usage query against free-tier ceilings |
| `.github/workflows/ci.yml` | CI: typecheck, local wrangler dev, tests |
| `package.json` | Scripts for dev, typecheck, test, deploy, verify |
| `wrangler.jsonc` | Worker, DO bindings, R2 bucket, guardrail vars |
| `readme-check.json` | README drift gate profile |
| `README.md` | Front-door docs, API, guardrails, run and deploy steps |

No `CONTEXT.md` yet; conventions live in `README.md`.

## Route by Task

| Intent / Job | Command / Tool | Notes |
| :--- | :--- | :--- |
| Typecheck | `npm run typecheck` | Strict `tsc --noEmit` |
| Run hermetic tests | `npm test` | Runs all local suites; `test/e2e.test.mjs` stays manual (Playwright) |
| Docs drift | `readme-check` (`readme-check.json`) | Generic README lint gate; config in repo root |
| Local dev | `npm run dev` | `wrangler dev` |
| Committer drift check | `npm run verify` | Exit 1 on drift between worker etags and git |

Read `README.md` for API status codes, guardrails, deploy steps, and evidence.

## Invariants

- Never add a second writable authority: the DO holds metadata and leases, R2 holds bytes.
- Keep the free-tier budget enforced in code (Meter DO); refused writes roll back R2 objects.
- Do not edit `README.md` or source comments without a fresh-reviewer pass.
