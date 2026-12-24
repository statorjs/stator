---
"@statorjs/stator": minor
---

A live page's connection is closed when its session ends or its claims change, and a session can be ended from outside it.

A connection renders with the claims and session state it was opened with, and only `rotateSession` and `clearSession` closed it. A session that expired in the store, or whose claims were set or cleared with no rotation, left the connection open, so a signed-in page left on screen went on receiving its updates. The connection is now closed in both cases and the browser reconnects to be checked afresh, as it does after a rotation. Writing the same claims again closes nothing. A session with nothing stored has nothing to expire and is left alone.

`sessions.revoke(sessionId)` ends a session by its id: everything stored for it is deleted and its live pages are disconnected. It is on `app.sessions` and on the `boot.ts` context, and a command route and a middleware have it as `revokeSession(sessionId)`. It is for a "sign out everywhere" button, a disabled account or a leaked credential. To have an id to revoke, a command route now has its session id as `sid`, and `rotateSession()` returns the id the session moves to, so a login can record it against the account.

`Store` gains an optional `expiresAt(sessionId)`, which the built-in stores implement. A custom store without it still has its connections closed on time when one process makes every write that extends a session.
