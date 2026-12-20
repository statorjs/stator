---
'@statorjs/stator': minor
---

An app machine subscribes to a keyed collection. `subscribes: [{ from: robots, dispatch: 'ROBOTS_CHANGED' }]` delivers `{ type, changed, removed }` once per flush, each a list of keys, and the machine reads the records from the collection. `dispatch` may be a function from the change to an event, or to `null` to deliver nothing. There is no `event` field, since a collection has no emits.

A machine is told what the collection already holds when it is wired: every key present, as changed, once the collection is ready. Under `stator dev` that happens each time an edit rebuilds the machines, so a machine that derives its state from records gets it back after an edit.

A live page gets one message for a change: the record's own patches and the patches of every machine that moved because of it. A session machine that subscribes to a collection is an error at start.

This release resets every session once, as any change to how machines are wired does.
