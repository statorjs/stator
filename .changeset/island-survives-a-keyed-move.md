---
'@statorjs/stator': patch
---

An island in a keyed row survives the row being moved. A move takes the row out of the document and puts it straight back, which the island took as being removed and added: `setup()` ran a second time, listeners and bound text were duplicated, and its client machines were stopped and seeded again. An island now tears down only when it is still out of the document a microtask after it left, so a moved island keeps its wiring and its state.
