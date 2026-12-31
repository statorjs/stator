---
"@statorjs/stator": patch
---

A cookie from before a sign-in is no longer led to the signed-in session.

Signing in moves a session to a new id, and the framework remembers where it went so that work in flight can follow it. A later request that still carried the old cookie, and whose middleware called `rotateSession()` or `clearSession()`, was treated as such work: it was handed the signed-in session's cookie, or ended that session. Only a move made while the request is in flight is followed now. A request that arrives with an id its session has already left is given a new session of its own.
