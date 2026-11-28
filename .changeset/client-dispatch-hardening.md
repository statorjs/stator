---
'@statorjs/stator': minor
---

A patch that throws no longer drops the rest of its batch: it is skipped, logged, and reported by a new `stator:patch-error` window event. Island `dispatch()` never rejects, and island sends appear in the inspector.
