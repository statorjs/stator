---
'@statorjs/stator': minor
---

A guard can refuse with a reason: `helpers.refuse(code, { message?, issues? })` records it and returns `false`. `actor.send()` returns `{ committed, refusal? }` instead of `void`.
