---
"@statorjs/stator": major
---

`each` is for live lists only. It takes a read or a collection, its rows are entries, and a list of a machine's own items takes a `key`. A plain array is rendered once with `map`: `{tags.map((tag) => <li>{tag}</li>)}`. A row of a mapped array can hold reads, arms and live lists like any other markup.

Removed with the older row:

- `each(array, fn)` and `each(array, fn, { key })`. Use `array.map(fn)`, or hand `each` a read when the list is a machine's.
- `each(read(…), fn)` with no `key`. Give the list a key. A list whose rows have no identity of their own is keyed by position: map the index onto each item in the selector and key by it.
- The second argument of the callback. A position that an event needs is the key, as `Number(row.key)`, and a position that is shown is a field of the item.
- `read(value, selector)` for any value. A read takes a machine, an entry, a collection, a read, or a list of them, and anything else is a type error. `stator check` no longer has a separate pass for it.
- Every placement rule for a row's read. An entry's read is an ordinary read, so the compiler has nothing to refuse.
- `itemBind` and `renderListBody` from `@statorjs/stator/template`.

Each removed form is a type error, and `each` over an array or over a read with no key throws at render with the form to use.

An island's own machine is read with or without a fallback: `read(qty, (q) => q.count)` and `read(qty, (q) => q.count, 1)`.
