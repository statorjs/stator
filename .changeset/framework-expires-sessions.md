---
"@statorjs/stator": major
---

The framework expires a session itself when its time comes, and a session store has four more methods to provide.

- **A session whose life runs out is deleted by the framework**, its live pages are disconnected, and `Sessions` announces `ended` with the reason `expired`. A flow can hear it, so a machine that tracks who is signed in learns of an expiry as it learns of a sign-out.
- **A session past its time is refused** by a request, an effect, a timer and a flow alike, whichever comes first.
- **Sessions that fell due while the server was not running** are expired when it starts.
- **The store keeps sessions in the order they fall due.** The server holds one timer, set for the first, and nothing for each session.

**A custom `Store` must now provide** `renameSession(from, to)`, `expiresAt(sessionId)`, `sessionIds()` and `sessionsDue(at, limit)`. An app whose store lacks one refuses to start and names it. The built-in stores have all four.

**A store no longer drops a session at its time.** It holds a due session, still readable, until the framework deletes it, which is what lets the framework say whose session ended. A store may drop one on its own a day past due. The Redis store keeps a sorted set at `<prefix>-due` beside its session keys.
