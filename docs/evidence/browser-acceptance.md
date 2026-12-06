# Browser acceptance runs

All runs used the local synthetic IncidentDesk database and Playwright 1.58.2. They do not establish production service capacity or accessibility conformance.

- Before adding the durable task-write queue, the incident workflow suite passed 24/24 checks: eight each in Chromium, Firefox, and WebKit.
- On the final structured-write source, the Chromium incident suite plus the new offline task-write case passed 9/9 checks.
- The focused offline task-write case also passed once in Firefox and once in WebKit. The checked engines were read from the archived Playwright staging folder on F:; no browser install was run for those checks.
- The final-source API/collaboration process-restart case passed once in Chromium with PostgreSQL in Compose, Compose `api` and `web` stopped, and Playwright's host Next.js server.

The offline task test blocks API traffic, confirms the optimistic checkbox change is queued locally with the saved revision and UUID idempotency key, reloads with the browser offline, then reconnects. The queue sends the same key and revision, the server advances the task revision, and the queue clears. The test restores the seeded task when it finishes.

The restart test uses a direct host API process and a local host Next.js server. A host API process paired with the Compose `web` container did not mount the editor in a separate recheck; that pairing is not included in the passing claim.
