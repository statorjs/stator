---
'create-stator': minor
---

Starters declare their events with `events()`, which needs Stator 3.2. Every starter but `minimal` has an event with a payload, so each lists `valibot` in its dependencies; a schema refuses a malformed payload with a 422 before a guard runs, and the hand-written type checks in the starters' guards are gone. The registration starter keeps its shape rules as schemas in `lib/schemas.ts`, used by the desk machine and by the form island.
