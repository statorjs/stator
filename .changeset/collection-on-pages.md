---
'@statorjs/stator': minor
---

A page reads a collection. `read(collection.entry(key), selector)` binds one record: it is run again when that key changes and for no other change, and a key that is not there yet reads as `undefined`. `each(collection, (entry) => …)` renders a row per member, where each row is an entry read with `read(entry, selector)`. A member added or removed is one insert or one remove, and a change to a record patches the fields of its row alone. A row can be handed to a component, which reads it the same way.

Inside a `when` or `match` arm in a row, an entry is read from a component the row is passed to. A `read` of the row written directly in the arm is still refused by the compiler, as it is for a row of any list.
