---
"@statorjs/stator": minor
---

`sender()` says which session an event came from.

A person's `sender()` now carries `session`, a `SessionRef`: the same reference a flow reads as `who.session`. It is not the session's id, it stays the same when the id changes, and it is safe to keep in context. A guard on a shared machine can tell one visitor from another by it when neither has signed in, so one vote for each visitor no longer needs a session machine and a flow in between.

It is set for an event a browser sends, for one a command route dispatches for the person behind the request, and for one a flow sends on their behalf. It is absent for the system, and for an event server code sends with `{ as: claims }`.
