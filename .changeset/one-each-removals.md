---
"@statorjs/stator": major
---

A list is live or it is not. `each` over a read is a live list and takes a `key`, and its rows are entries. `each` over a plain array is rendered once, its rows are its items, and it takes no options. Each of the two is a type error in the other's form and throws at render.

Removed with the older row:

- `each(read(…), fn)` with no `key`. Give the list a key. A list whose rows have no identity of their own is keyed by position: map the index onto each item in the selector and key by it.
- The second argument of a live list's callback. A position that an event needs is the key, as `Number(row.key)`, and a position that is shown is a field of the item.
- `each(array, fn, { key })`. Drop the options, or hand `each` a read.
- `read(value, selector)` for any value. A read takes a machine, an entry, a collection, a read, or a list of them, and anything else is a type error. `stator check` no longer has a separate pass for it.
- Every placement rule for a row's read. An entry's read is an ordinary read, so the compiler has nothing to refuse.
- `itemBind` and `renderListBody` from `@statorjs/stator/template`.

An island's own machine is read with or without a fallback: `read(qty, (q) => q.count)` and `read(qty, (q) => q.count, 1)`.
