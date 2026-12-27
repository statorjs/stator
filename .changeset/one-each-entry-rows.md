---
"@statorjs/stator": major
---

The row of a keyed live list is an entry. `each(read(cart, (c) => c.lines), (line) => …, { key: (l) => l.id })` hands its callback an `Entry<T>` that has `key` and nothing else, and every field is read with `read(line, (l) => l.field)`. The entry is live wherever it is passed, a component included, and in any placement: an arm, an arm's condition, a nested list, `class:list`, an island's attribute. A change to one row runs that row's reads and no other's.

To move a list over, change `row.id` to `row.key` and `{row.name}` to `{read(row, (r) => r.name)}`. The key is a string, as a collection entry's is, so a list keyed by a number writes `Number(row.key)` where an event wants the number. A row's markup can move into a component whose prop is `Entry<T>`.

`read` takes another read as its source: `read(colorway, (c) => plateStyle(c))`. A component that is handed a read as a prop computes from it this way, and the result is live on whatever that read is live on.

A read in text position can give markup: `{read(post, (p) => raw(renderContent(p.content)))}` renders it with no element around it and replaces it when it changes. Until now such a read printed `[object Object]`.

A list read from a machine with no `key` still renders, and `stator check` warns on it. It is removed before 4.0.
