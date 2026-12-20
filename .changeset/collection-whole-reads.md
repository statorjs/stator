---
'@statorjs/stator': minor
---

A page reads a collection as a whole. `read(collection, selector)` gives the selector the collection's `ready`, `stale` and `members`, each member a key and a value. `ready` tells a collection that is empty from one that has not loaded, and a `when` can turn on either flag.

A sorted or filtered list is a selector: `each(read(places, (c) => c.members.filter(…).sort(…)), (place) => …)`. When the selector returns members, the rows are those records' entries, so a change to one record re-runs the reads on its row alone, and the selector is run again only to settle which rows there are and in what order. A list of the app's own objects takes a `key` and is an ordinary keyed list.
