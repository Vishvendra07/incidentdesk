# IncidentDesk case study

IncidentDesk is a local incident-response workspace built to exercise collaboration, persistence, authorization, and high-volume log browsing together. The UI keeps the investigation note, incident timeline, responder tasks, runbook checks, service latency sample, and log explorer in one incident room.

## Problem and product shape

Incident response work can scatter narrative, assignments, and system signals across separate views. This prototype puts those pieces in one incident room and lets responders collaborate on a shared investigation note. The scenario and telemetry are synthetic; this is a portfolio engineering exercise, not a deployed customer system.

![IncidentDesk active incident workspace](../assets/incidentdesk-demo.png)

## Architecture

```mermaid
flowchart LR
  Browser[Next.js incident workspace]
  Browser -->|Session, incidents, tasks, log pages| API[Fastify API]
  Browser -->|Yjs updates, awareness, cursors| WS[Hocuspocus]
  Browser <--> |Y.Doc local replica| IDB[(IndexedDB)]
  API --> DB[(PostgreSQL)]
  WS --> DB
  API -. signed session .-> Browser
```

- Fastify uses an HTTP-only session cookie for API calls. The matching signed JWT is passed to Hocuspocus to authorize each document connection.
- Both HTTP document saves and Hocuspocus document storage merge Yjs updates inside a PostgreSQL transaction that locks the document row. Successful HTTP saves return an acknowledgement only after the transaction commits.
- Incident status and task completion changes require the caller's expected revision and an idempotency UUID. A transaction locks the target, rejects stale revisions, and commits the row change, audit event, and replay receipt together.
- Idempotency receipts are scoped to tenant, actor, and UUID. An exact replay returns the recorded response, while reusing a key for a different change returns a conflict.
- The Hocuspocus document name binds the tenant to an incident ID. Authentication checks the tenant, role, and incident row. A one-time server seed initializes empty investigation documents.
- `y-indexeddb` retains the client Y.Doc while disconnected. The provider closes on browser offline events and reconnects when the browser comes back online.
- Structured task edits are written to a browser-local queue with the expected server revision and an idempotency key. The queue persists across reload and drains after connectivity returns.
- The log API exposes offset-based pages over 100,000 deterministic synthetic records. TanStack Virtual mounts only the visible window and fetches the page containing the visible range.

## Evidence

Playwright exercises the main incident flow in Chromium, Firefox, and WebKit. Scenarios cover three concurrent editors, acknowledged edits across client reload and API/Hocuspocus restart, offline edits restored from IndexedDB, same-tenant observer write rejection, a keyboard path through the account picker and tabs, and scrolling to the 50,000th log record while keeping fewer than 60 log rows mounted. In one local Chromium run, jumping to the 50,000th record took 82 ms, filtering the 200 loaded records took 63 ms, and 34 log rows were mounted. Chromium reported `performance.memory.usedJSHeapSize` as 64,000,000 bytes before and after the scroll and filter, with no observed delta; [the measurement receipt](evidence/log-explorer-run.json) records the exact run. These are single-session local observations, not load-test or production capacity results. An axe scan checks tagged WCAG 2.0/2.1/2.2 A/AA rules on the active incident workspace. A one-session NVDA/Chrome check of the responder chooser, incident heading, notes editor, task checkbox, and filtered-log results is recorded in [the manual screen-reader receipt](evidence/manual-screen-reader.md). It covers one Windows/browser/screen-reader combination; the automated axe and keyboard checks and this limited manual check do not establish WCAG 2.2 AA conformance. `npm run build` and `npm audit` are part of the local verification workflow.
The offline structured-write browser scenario passed in Chromium, Firefox, and WebKit. It verifies that an API-partitioned task change makes no PATCH request while offline, survives a page reload with its original revision and idempotency key, and sends that same mutation exactly when connectivity returns. The server increments the task revision and the queue clears; the scenario restores the original seeded task afterward.

An isolated local HTTP/PostgreSQL acceptance check sent concurrent writes using the same key and observed `[200, 200]` with one mutation; concurrent writes using the same expected revision observed `[200, 409]`. Stale revisions, a reused key with a different payload, observer writes, and cross-tenant targets returned conflicts or authorization errors as intended. A matching retry after API process restart returned its stored response. See the [structured-write receipt](evidence/structured-write-proof.json).

The migration check used fresh and pre-ledger scratch databases. Three concurrent startup attempts plus one repeat applied exactly `001_initial.sql`, `002_document_seed_state.sql`, and `003_structured_writes.sql`; the existing database preserved a binary Yjs sentinel. The scratch databases each seeded the expected five users, three incidents, and five tasks. See the [migration receipt](evidence/migration-proof.json).

The server-restart scenario was reproduced with the Compose PostgreSQL service running, both Compose `api` and `web` stopped, Playwright's local Next.js server, and a direct host API/collaboration process. The demo JWT key was the same local-only value for both server processes, and the browser session token and HTTP-only cookie remained available through restart and reload. Restarting a host API while Compose `web` served the page did not mount the editor during a separate recheck; that setup is documented as unsupported for this test.

Current proof is local and synthetic. The “latency” chart and log stream are seeded demo data; they do not observe a live service. The limited manual screen-reader check is not a conformance audit. Seeded demo roles are not an enterprise identity provider, and deployment still needs TLS, production secrets, role policy review, backups, and operational monitoring. Three ordered schema migrations are transactionally tracked under a PostgreSQL advisory lock. They are forward-only and have no down scripts.

## Tradeoffs and next steps

The shared note uses Yjs updates so independent edits can merge during reconnect, and IndexedDB keeps a local replica available offline. Persistence applies merged updates under a database row lock before acknowledging a save. The log view fetches 200 records at a time and virtualizes the loaded window so scrolling does not mount the full 100,000-row dataset. These choices demonstrate behavior in a small local prototype; they do not establish a multi-tenant production capacity target.

Before production use, I would replace the demo login with managed identity, add a reviewed rollback/recovery procedure, add observable server-side telemetry and load tests against a real log backend, and complete a manual assistive-technology review.

## Reproduce

See the [project README](../README.md) for the one-command Compose setup. Browser checks require the stack and Playwright browsers to be available; they are run with `npm run test:e2e -- --project=<chromium|firefox|webkit>`.
