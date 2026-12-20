---
'@statorjs/stator': minor
---

A machine names a keyed collection in `peers`. A guard, an action and a selector read it as `peers.robots`, a view with `get`, `keys`, `ready` and `stale` and nothing that writes. A page that reads a machine whose selectors derive from the collection is re-run when the collection changes. A session machine may name a collection in `peers`.

`peers` keys a collection by its name, so the name is given as a type: `collection<Robot, 'robots'>({ name: 'robots' })`. A collection declared without it is a type error in `peers` that says so. The one-argument form is unchanged everywhere else.

A collection refuses a write made while a machine is handling an event. A guard, an action and a selector only read: write from an effect, from `boot.ts` or from a route, and let a machine react through `subscribes`.
