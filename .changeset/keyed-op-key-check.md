---
'@statorjs/stator': patch
---

A page that had fallen behind the server could remove or move the wrong row of a keyed `each`. A page that is not live hears nothing between its own events, so after the same visitor changed the list in a second tab, or another visitor changed shared state, the next answer's list patches were applied by index to rows that were no longer at those indexes. Each keyed row now carries its key in a `data-stator-key` attribute on its root element, and each `insert`, `remove` and `move` patch names the row it expects. A page that finds a different row there reloads instead of patching, and fires `stator:patch-diverged` on `window` first. The event that was sent is still committed, so the reloaded page shows it.
