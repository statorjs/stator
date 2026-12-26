---
title: 'One each: the row of a list held in a machine is an entry'
status: draft
created: 2026-12-26
updated: 2026-12-26
area: template
---

## What and Why

A live list held in one machine is written `each(read(m, (s) => s.rows), (row) => …, { key })`. The row its callback is given is the item itself, and a live field of it is `read(row, selector)`. That read works in one place only: directly in the markup of its own `each` callback. The compiler rewrites it there, and anywhere else it is refused. Checked on 3.7.0:

| Where the read sits | Today |
| --- | --- |
| In a component the row is passed to | throws at render, and `stator check` reports it |
| Inside a `when` or `match` arm in the row | compile error |
| As the condition of a `when` or `match` | compile error |
| As a live attribute of an island in the row | compile error |
| In a nested `each` row, reading the outer row | compile error |

The same compile errors fire for the row of `each(collection, …)`, whose reads the runtime already supports in every one of those places.

Two examples carry the cost in comments. `examples/stockroom` keeps its whole table in one component because "an item read only works inline in its each, not across a component boundary". `examples/registration` gives an island its seat count with `read(roster, (r) => r.attendees.find((a) => a.id === attendee.id)?.seats ?? 0)`, a scan of the list in every row, because "an item read can't cross into the island".

A collection's row has none of these limits. It is an entry, a handle that `read` accepts wherever it is passed. This spec gives the row of a keyed list held in a machine the same handle. It is the first lane of 3.4 in [`implementation-plan-keyed-collections-one-each-and-families`](./implementation-plan-keyed-collections-one-each-and-families.md), now a minor of its own.

## Success Criteria

- `<StockRow row={row} />` reads its own row live, and a change to one row patches that row's changed cells and nothing else.
- A row read works in an arm, as the condition of an arm, as an island's live attribute, in a read of several sources and from a nested list's rows.
- A component declares the prop as `Entry<Row>` and cannot tell whether a collection or a machine is behind it.
- Nothing that compiles and runs on 3.7 changes behaviour. `row.field` still answers. No session is reset: the engine hash does not move.
- The list's selector runs once in a pass over the page's bindings, whatever the number of rows and reads.
- `stator check` warns on a live list with no key, and names the replacement.

## Approach

### The row is a handle

For a keyed list read from a machine or a collection, whose items are plain objects, the callback's row is a handle. It holds the list it came from and its key.

`read(row, selector)` on a handle is an ordinary binding on whatever the list's own read depends on. Its selector finds the row by key and runs on it. So every kind of binding works with no code of its own: text, attribute, the condition of a `when` or `match`, a nested `each`, and one source among several. It is registered under the scope it renders in, so an arm that re-renders drops and re-registers it like any other read.

The list and its rows share one run of the list's selector in a pass, indexed by key. A read whose row has left the list is skipped, and the list removes the row and its bindings in the same pass.

The walk stays. Every row read is re-run on each change to the machine, as every row's item bindings are today. What changes is where a read may sit, not how much work a change costs.

### The row's type

```ts
each<T extends object>(
  items: ReadResult<readonly T[]>,
  fn: (row: T & Entry<T>, index: number) => HtmlFragment,
  opts: { key: (item: T) => string | number },
): EachResult
```

- The row is `T & Entry<T>` through 3.x, so `row.field` still typechecks and `row` can be passed to a prop typed `Entry<T>`. At 4.0 it is `Entry<T>` alone.
- `Entry<T>` is the type a collection's row already has. A row component takes `row: Entry<Row>`, reads fields with `read(row, …)` and uses `row.key` for the id in an event or a link.
- `stator check` already accepts a `read` of an `Entry`. A component that types the prop as the plain item and reads it still gets the existing error, reworded to say "type the prop as `Entry<…>`".

### The compiler

- The placement rules for a row read go: inside an arm, as an arm's condition, as a component's prop, in a `class:list` or `style:list` spec, and an outer row read from a nested row.
- `read(row, …)` is no longer rewritten for a row that is a handle. For a list with no key the rewrite and its runtime errors stay as they are until 4.0.
- A row read passed as a component's prop follows the rule a machine read does: an island takes it as a live attribute.

### Deprecations

- **A live list with no key** gets a `stator check` warning: add `{ key }`. It is the form that re-renders whole when its length changes and whose rows are not handles.
- **A field read directly from a row**, `row.name`, in a keyed live list. The plan gives it a warning in this minor and removes it at 4.0. See *Open Questions*: nearly every list has one, most often the id in an event payload.

### What is built, in order

1. Rows as handles in the runtime, the row's type, and the reworded check error. No compiler change. This is the spike, rewritten with the legacy paths kept.
2. The compiler: the placement rules removed, and a row read as an island's live attribute and in a `class:list` spec.
3. The `stator check` warning for a live list with no key.
4. `examples/stockroom` with its row as a component, `examples/registration` passing `read(attendee, (a) => a.seats)` to its island, and the lists guide.
5. The direct-field warning, with whatever rewrites it.
6. The two open findings from the November review in this area: a keyed row whose root is a `when` or `match` region, and `defer()` inside a machine-bound arm on a live re-render.

Each is a PR of its own off `main`. 1 to 4 are the feature. 5 and 6 can follow in a patch or the next minor.

## Out of scope

- A record chosen by other state, an entry whose key is a read. One example has met it.
- Removing the walk. It needs the engine to know what an action wrote.
- Lists in a client island. Their rows stay as they are.
- A list with no key becoming handles by position.
- Families.

## Alternatives Considered

- **Keep row reads owned by the row, and teach arms and components to reach the row's collector.** Rejected. Each binding kind would need a second implementation owned by the row: a branch, a nested list, a read of several sources. As ordinary bindings they all work already.
- **Find the handle by the identity of the item object.** Rejected for the reason the plan gives for collections: a copied object loses its handle, and the same object in two lists has two rows.
- **A new `Row<T>` type beside `Entry<T>`.** Not needed. A row component would then have to choose which kind of list it serves.
- **Change the callback's type to `Entry<T>` now.** Breaking. Every `row.field` would stop typechecking in a minor.

## Open Questions

1. **The direct-field warning.** Options: warn in this minor as the plan says, or ship the handle first and hold this warning until a rewrite exists for it. Recommended: hold it for step 5. A warning on most lines of most lists, with no tool behind it, teaches people to ignore `stator check`.
2. **An item with a `key` field of its own.** `row.key` then answers the item's field, as it does today, and not the list's key. If that field is not a string, `T & Entry<T>` makes `row.key` unusable in types. Recommended: leave the row of such a list typed as `T` alone until 4.0, with a note in the guide.
3. **Items that are not plain objects**: strings, numbers, dates, class instances. They cannot be wrapped without changing how they behave, so through 3.x their rows are the items and their reads stay owned by the row. At 4.0 the handle is not the item and they work like any other. Recommended: accept.
4. **`row.key` is a string.** A list keyed by a number hands back `"7"`, and an event schema that wants a number needs `Number(row.key)` or a schema that coerces. Recommended: accept, and say so in the guide. A collection's entry already behaves this way.

## Implementation Notes

A spike is on the branch `spike/one-each` (2026-12-26), not for merging as it stands.

- `template/row.ts` holds the list as its rows read it and the handle. The handle is a proxy over the item that answers the item's fields, a hidden reference to its list and key, and `key` when the item has no such field.
- `read` and a read of several sources accept a handle. `itemBind` hands a handle's read to the same path, which is what makes a row read in its own callback and one in a component the same binding.
- `recompute` counts its passes, and skips a binding whose row is gone.
- Ten tests in `tests/row-handles.test.ts` cover a component, an arm, an arm's condition, `match`, an arm another machine drives, a removed row, a nested keyed list, a read of several sources, one selector run for 50 rows with three reads each, and a moved row. The package suite passes with no other test changed.
- `examples/stockroom` was split into a table and a `stock-row.stator` typed `row: Entry<Row>`. Run through the dev app, an `ADJUST` on one row answered with two patches: the toolbar's count and that row's cell. `stator check` passes on it and on every other example.
- The engine hash is the same with and without the spike, so no session resets.
- Not done in the spike: any compiler change, so the placements in the table above are still compile errors in a `.stator` file and were tested through hand-written templates. No measurement of a large list, where every row read is now a binding in the page's index and removing a row scans that index.
