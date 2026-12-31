---
title: Live lists
description: "each renders a list a machine holds, one keyed row at a time, and every row is a handle its fields are read through."
sidebar:
  order: 11
---

`each` renders a list a machine holds and keeps it current. You give it a read of the list, a callback that renders one row, and a `key` that says what a row is known by:

```astro
{each(
  read(cart, (c) => c.lines),
  (line) => <CartLine line={line} cart={cart} />,
  { key: (l) => l.sku },
)}
```

A change to the list becomes per-row patches, computed by a diff on the server: `insert`, `remove` and `move`. A row that stays keeps its DOM, so a focused input, a CSS transition or an island inside it carries on through a reorder.

## The row is an entry

The callback is not given the item. It is given an **entry**: a handle with a `key` and nothing else. Every field is read through it, the same way a machine's state is:

```astro
---
import type { Entry } from '@statorjs/stator/collection'
import type { InstanceOf } from '@statorjs/stator/template'
import type CartMachine from '../machines/cart.ts'
import type { Line } from '../machines/cart.ts'

const { line, cart } = Stator.props<{
  line: Entry<Line>
  cart: InstanceOf<typeof CartMachine>
}>()
---
<li>
  <span read:text={line.name}></span>
  <span class="qty" read:text={line.qty}></span>
  <button on:click={() => cart.send({ type: 'REMOVE', sku: line.key })}>Remove</button>
</li>
```

`read:text={line.qty}` is short for `read(line, (l) => l.qty)`. Both are live: when that line's quantity changes, that one cell is patched and no other row is touched.

Because a field can only be reached through a read, a row cannot go stale by accident. There is no plain `{line.qty}` to write and forget about. The type says so, and so does the page: state that is live in the machine is live in the row, whether or not anything changes it today.

An entry is an ordinary value. Pass it to a component, read it inside a `when()` arm, use it as one source of a read of several, or read it in a list nested inside the row. It is live in all of them.

## The key

- **The key is what a row is known by.** Use the item's id. Keys are unique within a list, and a duplicate throws at render.
- **`row.key` is a string.** A list keyed by a number writes `Number(row.key)` where an event wants the number.
- **A key in an event is a claim, not a permission.** The page wrote `row.key` into the event, and a request made by hand can carry any key. Whether this sender may change that row is for the machine's guard to say.
- **A row renders one root element of its own.** Patches address a list's rows by position, so a row with two roots would shift its siblings, and so would a row with none. A `when()` or `match()` goes inside the row's element, as `<li>{when(…)}</li>`, and not in place of it. The server checks this at render.
- **The callback is given the row alone.** There is no position argument, because a position is right at render and wrong after a row moves. A position an event needs is the key. A position that is shown is a field of the item, or a CSS counter.

A list whose rows have no identity of their own is keyed by position. Map the index onto each item in the selector and key by it:

```astro
{each(
  read(search, (s) => s.results.map((place, index) => ({ ...place, index }))),
  (r) => (
    <button on:click={() => search.send({ type: 'PICK', index: Number(r.key) })}>
      <span read:text={r.name}></span>
    </button>
  ),
  { key: (r) => r.index },
)}
```

## Shape the row in the selector

If a row shows a derived value, such as a percentage or a formatted price, compute it in the list's selector so it is a field of the item. Every live value in the row is then a plain read of the row:

```astro
{each(
  read(poll, (p) => p.options.map((o) => ({ ...o, pct: p.total ? (o.votes / p.total) * 100 : 0 }))),
  (option) => (
    <li>
      <span read:text={option.label}></span>
      <div class="bar" read:style={`width: ${option.pct}%`}></div>
    </li>
  ),
  { key: (o) => o.id },
)}
```

State that lives outside the item, such as which row is being edited, stays a read of its machine: `when(read(todos, (t) => t.editingId === row.key), …)`. The two sit in one row, each for what it is.

## A value a row starts from

Sometimes a row should take a value once and then leave it alone. The starting value of an edit field is the common case, since a live value would write over what the user is typing. Say so with `once`:

```astro
{when(read(todos, (t) => t.editingId === todo.key), () => (
  <input name="title" once:value={todo.title} />
))}
```

`once:` takes the value as it is when that part of the page renders and binds nothing. Inside an arm it is taken again each time the arm is rendered, so a field that opens later starts from the title as it is then. See [once](/guides/templates/#a-value-rendered-once).

One platform note on form controls: `checked` and `value` are attributes, and once the user has touched a control the browser keeps its own state. A live `read:checked` on a touched checkbox will not visibly toggle it. That is the [forms model](/guides/forms-and-inputs/): the control owns its draft, and the machine owns the commit.

## A list that is not live

`each` is only for lists a machine or a collection holds. An array that is a constant, or was loaded for the request, is rendered once with `map`:

```astro
{tags.map((tag) => <li>{tag}</li>)}
```

Rows of a mapped array are ordinary markup, so they can hold reads, arms and live lists of their own. Handing `each` a plain array is a type error that says to use `map`.

If the array came from a machine, `map` is the wrong tool: the rows would be rendered once and keep their values when the machine changes. `stator check` reports that as an error. Give `each` a read of the list.

## When the list is a collection

A list of records the app is told about, such as forecasts or devices, is better held in a [keyed collection](/guides/collections/) than in a machine's context. `each(collection, (row) => …)` is keyed by the record's key with no `key` to pass. Its rows are entries too, read the same way.

A list belongs in one machine when the machine decides it: a cart's lines, a queue the user reorders, rows with a workflow of their own. That is the list this page is about.

## What a change costs

A session's context is cloned on every transition, so a selector over it returns a fresh array after every event to that machine, including one that never touched the list. The list is compared by key and each row by content, so an event that changed nothing in the list sends nothing for it, and an event that changed one row runs that row's reads and no others.

Row ids are derived from the key and not the position (`s0:kp1:s0`), which is what lets a patch address the row for `p1` wherever it is now, and what keeps `on:` handlers, bound attributes and islands inside a row pointing at the right node across a reorder.

For a worked example of a live `<tbody>` with a row component and per-row workflows, see the [`stockroom` example](https://github.com/statorjs/stator/tree/main/examples/stockroom) and the [collections of workflows recipe](/recipes/collections-of-workflows/).
