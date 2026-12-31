---
"@statorjs/stator": patch
---

A command route gives a browser a session cookie when its handler uses the session, and not before.

Every request to a command route was answered with a new `stator_sid` cookie if it arrived without one, including a webhook and a request refused before it did anything. The cookie is now set when the route names machines, when the handler sends an event for the person behind the request, or when it sets, clears or rotates the session. A handler that only dispatches with `{ as: system }`, or that answers without touching the session, sets none.
