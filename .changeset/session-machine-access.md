---
"@statorjs/stator": minor
---

A session machine can have an `access` rule, which takes the claims: `access: (claims) => claims?.role === 'admin'`. Only a session the rule lets in is handed the machine. A page asks `Stator.request.canReach(machine)` before it reads it, and an event sent to it from a session the rule refuses is answered with a 403, as for a shared machine. A machine for one role then carries no role checks of its own.
