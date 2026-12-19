---
'@statorjs/stator': minor
---

A keyed collection, the home for state an app learns and does not decide. `collection<V>({ name })` from `@statorjs/stator/collection` is a named set of records held in memory, with `set`, `delete`, `get`, `keys`, `markReady` and `markStale`. Writes are gathered and announced once per microtask to anything that called `subscribe`. Nothing in a page or a machine reads a collection yet.
