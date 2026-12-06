# IncidentDesk

## Review the release

[Portfolio case study](https://vishvendrabhoomidi.com/work/incidentdesk) · [Evidence and walkthrough](RELEASE.md) · [GitHub release](https://github.com/Vishvendra07/incidentdesk/releases/tag/v0.1.3)


IncidentDesk is a collaborative incident response workspace: incident investigation notes, live presence, responder tasks, runbooks, activity, and a virtualized log explorer.

## Start

Requires Docker Desktop and Node 22. From this directory run:

```sh
docker compose up --build
```

Open http://localhost:3000 and choose a seeded team member. The Platform tenant includes Avery Kim, Jordan Reed, Taylor Singh, and Casey Park; Commerce includes Sam Rivera. API and collaboration services are local and seeded. No customer account or external service is needed.

## Architecture

- Next.js/React/TypeScript owns the incident workspace and responsive interface.
- Fastify exposes tenant-scoped session, incident, task, log, and audit endpoints.
- PostgreSQL persists tenant-scoped users, incidents, tasks, audit entries, and Yjs document snapshots.
- Incident and task writes use optimistic revisions and idempotency keys; each successful change, audit event, and replay receipt commits in one database transaction.
- Hocuspocus/Yjs synchronizes the investigation document and cursors; the IndexedDB provider retains document updates in the browser for offline editing and reconnect.
- TanStack Virtual renders the loaded log window without mounting 100,000 rows. The API offers paged synthetic logs for the complete dataset.

See [the architecture and evidence case study](docs/CASE-STUDY.md) for the synchronization flow, restart recovery, test coverage, and known limits.

The seeded login and `local-demo-secret-change-me` JWT key are for local demonstration only. There are no external credentials or third-party integrations. Production needs managed identity, TLS, secure cookie settings, secret rotation, and a reviewed server-side role/permission policy. The current team-scoped demo is not a production identity system.

## Browser acceptance

`npm run test:e2e` covers the incident flow, three-editor convergence, offline document recovery, observer write rejection, keyboard navigation, automated accessibility rules, and virtualized logs in Chromium, Firefox, and WebKit. `npm run test:e2e:structured -- --project=chromium` covers an offline task update that survives reload, flushes with the same idempotency key/revision after reconnect, and restores the seeded task afterward. Start the Compose stack first. For `npm run test:e2e:restart -- --project=chromium`, stop both Compose `api` and `web` first; leave Postgres running. Playwright then starts Next.js locally and the test owns the host API and collaboration processes on ports 4000 and 1234. This separate restart scenario has been verified in that host-Next setup. Restarting a host API under the Compose `web` container did not mount the editor in the recheck, so that pairing is not claimed. The seeded incident is `INC-4827`; `INC-4819` is also in the Platform tenant, while Commerce data is isolated.

Schema changes run at API startup from ordered files in `server/migrations/`. A PostgreSQL advisory lock serializes concurrent startup, and the migration ledger records each file in the same transaction as its DDL. The three current migrations create the base schema, document seed-state tracking, and structured-write revisions/idempotency receipts; seed data remains idempotent. Migrations are forward-only and do not include down scripts. Dependencies are reproducible with the committed `package-lock.json` and `npm ci`.
