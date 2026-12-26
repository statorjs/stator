---
"@statorjs/stator": patch
---

A session is no longer written back after it has been moved or deleted.

`rotateSession()` and `clearSession()` called from middleware ran at once, with no regard for a request already in flight on the same session. That request then saved its machines under the old id, so a session that had just been cleared came back, and one that had been rotated left its newest state behind under the id the rotation was meant to retire. Both now wait for the request in flight, which saves first.

A request's claims were saved after its handler had let go of the session, where a rotation from another request could come between the two. They are now saved before the handler lets go, and under the same lock in a request that has no handler of its own.

A live connection that is the first to load a session machine now saves it and runs its entry effect, as a page request does. Before, the machine waited for the next request.
