---
title: 'One each: the row of a list held in a machine is an entry'
status: draft
created: 2026-12-26
updated: 2026-12-26
area: template
---

## What and Why

A live list held in one machine is written `each(read(m, (s) => s.rows), (row) => …, { key })`. The row its callback is given is the item itself. That has two costs.

**A field read from the row goes stale and nothing says so.** `{row.name}` renders once. A live field is `read(row, (r) => r.name)`. The author has to know, field by field, which values can change after the first render, and a wrong guess is a page that quietly shows old data.

**The live read works in one place.** The compiler rewrites `read(row, …)` where it sits directly in the markup of its own `each` callback, and it is refused everywhere else. Checked on 3.7.0:

| Where the read sits | Today |
| --- | --- |
| In a component the row is passed to | throws at render, and `stator check` reports it |
| Inside a `when` or `match` arm in the row | compile error |
| As the condition of a `when` or `match` | compile error |
| As a live attribute of an island in the row | compile error |
| In a nested `each` row, reading the outer row | compile error |

Two examples carry the cost in comments. `examples/stockroom` keeps its whole table in one component because "an item read only works inline in its each, not across a component boundary". `examples/registration` gives an island its seat count with `read(roster, (r) => r.attendees.find((a) => a.id === attendee.id)?.seats ?? 0)`, a scan of the list in every row.

A collection's row has neither cost. It is an entry: a handle with a key, whose every field is read through `read`, wherever the handle is passed. This spec makes the row of a list held in a machine the same thing, and removes the older row. It is a breaking change and rides 4.0. It replaces the first lane of 3.4 in [`implementation-plan-keyed-collections-one-each-and-families`](./implementation-plan-keyed-collections-one-each-and-families.md), which planned a non-breaking form first.

## Success Criteria

- `(row) => <StockRow row={row} />` is the whole row callback, and the component reads its own row live.
- A row's field cannot be written in a way that goes stale. `row.name` does not typecheck.
- A row read works in an arm, as the condition of an arm, as an island's live attribute, in a read of several sources and from a nested list's rows.
- A row component takes `Entry<Row>` and cannot tell whether a collection or a machine is behind it.
- A change to one row re-runs the reads of that row and of no other.
- The compiler has no notion of a row. `read` has one meaning.

## Approach

### The surface

```ts
// A live list: a read, a key, and rows that are entries.
each(read(inventory, (i) => i.rows), (row) => <StockRow row={row} />, { key: (r) => r.id })

// A list that never updates is not `each`'s: a plain array is mapped.
tags.map((tag) => <li>{tag}</li>)
```

```astro
---
const { inventory, row } = Stator.props<{
  inventory: InstanceOf<typeof InventoryMachine>
  row: Entry<Row>
}>()
---
<tr>
  <td>{read(row, (r) => r.sku)}</td>
  <td>{read(row, (r) => r.onHand)}</td>
  <td><button on:click={() => inventory.send({ type: 'SAVE', id: row.key })}>Save</button></td>
</tr>
```

- **The row is `Entry<T>`.** It has `key` and nothing else. `T` is what a selector is given. The key is a string, as a collection entry's is: what the key function returned, as text. A list keyed by a number writes `Number(row.key)` where an event wants the number, and the event's type says so when it is left out.
- **Every field is read through `read`**, including one that never changes. A row's value is not taken by accident: the only way to it without a `read` is `once`, which says so. State that is live in a machine is live on the page whether or not the app changes it today, so a field cannot be found stale later because it was rendered plainly. The id is the exception in practice, because it is the key.
- **A live list has a key.** `each` over a read with no `key` is a type error and throws at render. A selector over a collection that returns its members needs none, as now, because a member carries its key.
- **A live list's callback is given the row alone.** A second argument for the position would be right at render and wrong after a row moves. A position that has to be shown is a field of the item or a CSS counter.
- **`each` is for live lists only.** It takes a read or a collection, and a plain array is a type error that names `map`. `each`, like `read`, then always means live. An array that is a constant or was loaded for the request is rendered once with `{tags.map((tag) => <li>{tag}</li>)}`, and a row of it can hold reads, arms and live lists like any other markup. Anything `read` is not given is not live, which is already the rule everywhere else in a template.
- **Items of any type.** The handle is never the item, so a list of strings, dates or class instances has rows like any other.

### The read

`read(row, selector)` is an ordinary binding. It may be text, an attribute, the condition of a `when` or `match`, the list of a nested `each`, or one source among several. It is registered under the scope it renders in, so an arm that re-renders drops it and registers it again like any other read.

A row read is indexed under its list and key, in the index a collection's entries already use. On a change to the machine, the list:

1. runs its selector once,
2. settles which rows there are and in what order, as now, and removes the bindings of a row that left,
3. compares each row that stayed with the item it had before, by content,
4. re-runs the reads of the rows whose item changed.

So a change to one row costs one comparison for each row and the reads of one row. Today, and in the spike, it costs every read of every row. A read can never run on a row that is gone, because step 2 comes first.

The comparison in step 3 is still a walk, once for each connection that shows the list. Removing it needs the machine to say which keys an action changed. That belongs to [`generic-machines`](./generic-machines-one-kind-of-machine-with-a-key-an-access-rule-and-events-that-say-who-may-send-them.md), and it can land later with no change to a template.

### A read of a read

A component that is handed a value from a row is handed a read of it, since a row has nothing else to give. To compute from that value the component reads the read:

```astro
<!-- the caller -->
<Plate silhouette={read(line, (l) => l.silhouette)} colorway={read(line, (l) => l.colorway)} />

<!-- plate.stator, whose props are ReadResult<…> -->
<div class="plate" style={read(colorway, (c) => plateStyle(c))}>…</div>
```

- `read(aRead, selector)` gives the selector the value of that read. It is live on whatever that read is live on: a machine, a row, a record, or several.
- It is taken among several sources too: `read([qty, settings], (q, s) => …)`.
- It drives a `when`, a `match` and an `each` like any other read.
- The component does not know where the value comes from, and does not need to.

### A read that gives markup

Rendered content is state like any other, so it goes through `read` too: `{read(post, (p) => raw(renderContent(p.content)))}`.

- A read in text position whose selector returns `raw(…)` or a fragment renders that markup with no element around it. Comment markers bound it, as for a `when` arm, and a change replaces what is between them.
- Which of the two a read is, text or markup, is settled by what it returns at the first render. A markup read that later returns something else shows it as escaped text. A text read that later returns markup throws, and the message says to return `raw('')` where there is none.
- The markup is inert. A `read` inside it is not bound.

A component used by a live list and by a list rendered from a machine in frontmatter is the same case from the other side. The second list is a static render of machine state, so it becomes a keyed live list and the component takes an entry from both.

### A shorthand for one field

With every field a read, the commonest line in a row is `read(row, (r) => r.sku)`. A directive writes it shorter:

```astro
<td read:text={row.sku}></td>
<a read:href={row.url} read:text={row.title}></a>
```

- `read:text={expr}` is expanded by the compiler to the child `read(source, (source) => expr)`, and `read:<attribute>={expr}` to `<attribute>={read(source, (source) => expr)}`. So `read:text={formatCurrency(cart.total)}` is `read(cart, (cart) => formatCurrency(cart.total))`.
- **The source is found without types.** It is the one name in the expression that a field is read from: `row` in `row.sku`, `cart` in `formatCurrency(cart.total)`, `row` in `row.qty * row.price`. A name that is only called, like `formatCurrency`, is not a candidate.
- **Some names are never a source**, so they can sit beside one: a JavaScript global such as `Math` or `Intl`, a namespace import (`import * as fmt`), and a name the file's own frontmatter binds to something plainly inert. That is a function or class it declares, and a `const` whose value is a literal, a function, a built-in made with `new` from literals, or an object or array of those. So `labels[row.status]` and `since.format(row.created_at)` work when `labels` and `since` are declared in the same file.
- **Two candidates are a compile error** that names both and asks for the long form: `LABELS[row.status]` with an imported table, `row.qty * rates.usd`, `row.qty > settings.min`. A named import cannot be ruled out, because a collection is one. The compiler does not guess. A read of several sources is always the long form.
- **An imported table or formatter goes behind a function**, in the frontmatter or a module: `const statusLabel = (s: string) => LABELS[s] ?? s`, then `read:text={statusLabel(row.status)}`. It keeps the template short and is the pattern the guide teaches.
- **Refused outright**: an expression with no field read from any name (`row`, `label(row)`, a literal), one that is already a `read`, markup or a `when`, a `send` or `submit`, and anything that assigns, deletes or awaits.
- **A wrong source is loud.** `read:text={config.title}` on a plain object expands to a `read` of it, which is a type error in `stator check` and throws at render. This holds because `read` no longer takes any value: with today's overload it would pass the check.
- The value's key is not a field of it. `read:text={row.key}` is a type error, and `{row.key}` is what is meant.
- The source is anything `read` takes: a row, a machine, a collection's entry, a read.
- **On a component it sets a prop.** `<Plate read:colorway={line.colorway} />` is `colorway={read(line, (line) => line.colorway)}`, checked against the component's declared props. Every `read:x` on a component is the prop `x`, `text` included.
- **A bare name is a source when it is a prop or a callback's parameter.** `read:style={plateStyle(colorway)}` in a component whose prop is `colorway` is `read(colorway, (colorway) => plateStyle(colorway))`. A frontmatter constant is still not one.
- The checker sees the expanded call, so a wrong field is the same error at the same place.
- **`read:html={expr}` is the same for markup.** It expands to the child `read(source, (source) => raw(expr))`, so `<div class="e-content" read:html={renderContent(post.content)}></div>` is the element's whole content, as markup. The expression gives a string, and the directive is what says it is trusted, as `raw` does in the long form.
- **It is an attribute, so it belongs to an element.** `read:text` is the element's whole content. A value inside a sentence needs an element of its own, or the long form in text position: `<p>Total: <b read:text={cart.total}></b></p>` or `<p>Total: {read(cart, (c) => c.total)}</p>`.
- The prefix is `read:` because it expands to `read` and goes one way. `bind:` reads as two-way, and stays the compile error it has been since 2.0.

### A selector that reaches a source it was not given

A read is run again when its own sources change. A selector that reaches into another machine or a collection, directly or through a function it calls, shows that other's value as it was at the last run. The shorthand makes this easier to write, because a helper hides what it touches:

```astro
---
const low = (qty: number) => qty <= settings.min   // settings is a machine
---
<td read:class={low(row.qty) ? 'low' : 'ok'}></td>
```

The compiler cannot see it, since a machine and a plain object look alike with no types. `stator check` can. For every `read`, written out or expanded from the shorthand, it walks the selector and the body of each function the selector calls that the app declares, in the file or imported, and warns when it meets a machine or a collection the read was not given. The warning names it, the chain of calls that reached it, and the form that takes both: `read([row, settings], (row, settings) => …)`.

It does not follow a method called on an object, a function passed in as a value, or code outside the app.

It is committed for 4.0. It is built after the examples are moved over to the long form, so that they are then rewritten once with it and show what it saves.

### A value rendered once

A machine's value that reaches markup outside a `read` is rendered once, and the page keeps it when the machine changes. That is nearly always a mistake, and it is silent: `{cart.total}`, or `const p = catalog.bySlug(slug)` in the frontmatter and `{p.name}` below it, type-check and look right until the value changes.

`stator check` reports each as an error that names the machine. It follows a value through the frontmatter: a name set from a machine, a name set from that name, and a function that reaches one. It leaves alone a machine handed on whole, anything inside a `read`, and an event a handler describes, which is read when it is sent. A frontmatter read used only to decide the response, such as a 404, never reaches markup and is not reported.

Some values are rendered once on purpose. The starting value of a field someone will type in is the main one, since a live value would write over the typing. An island's first props and a page's metadata are others. `once` says so, in the two forms `read` has:

```astro
<input once:value={todo.title} />
<RegForm once:name={attendee?.name} once:seats={attendee?.seats} />
<JsonLd json={once(product, (p) => ({ name: p.name }))} />
```

- `once:<name>={expr}` is `<name>={once(source, (source) => expr)}` where the expression has one source by the rule `read:` uses, and `<name>={once(expr)}` where it has none. `once:text` and `once:html` are the element's content.
- `once(source, selector)` takes a machine, an entry, a collection or a read and gives the plain value as it is when that part of the page renders. `once(value)` gives the value back and marks it.
- Nothing is bound. Inside an arm the value is taken again each time the arm is rendered, so an edit field that opens later starts from the title as it is then.

A warning was considered and not built. Every case the spike found was a stale value or a deliberate one, and a warning on the second kind is one people learn to ignore on the first.

A route that shows one record takes a read of it in the frontmatter and builds on that: `const product = read(catalog, (c) => c.bySlug(slug))`, then `read:text={product.name}` and `read(product, (p) => …)`.

### What is removed

- The rewrite of `read(row, …)` to `itemBind`, and `itemBind` itself.
- The position argument of the callback, and `each` over a plain array.
- Every placement rule for a row read in the compiler.
- The binding kind a row owns, and its handling in `html`, attribute spread, `class:list` and `style:list`, and the island shell.
- The overload of `read` that takes any value. A `read` of a plain object is then an ordinary type error, so the pass in `stator check` that looks for one goes too.
- The live list with no key, and its path that re-renders the whole list.

### Moving an app

Every live list changes. A list with no key gains one. `row.id` becomes `row.key`. `{row.name}` becomes `{read(row, (r) => r.name)}`. A row's markup can move into a component.

The compiler knows the row parameter of an `each` callback by name, so a rewrite of the second and third is mechanical for a field path used in markup. How much of it is a tool and how much a guide page is settled when the work starts, against the examples.

### What is built, in order

1. The entry with a key type, and the index by list and key, behind the new form of `each` and `read`.
2. The removals in the compiler and the template modules.
3. Every example and the lists guide moved over, with the rewrite written against them.
4. The two open findings from the November review in this area: a keyed row whose root is a `when` or `match` region, and `defer()` inside a machine-bound arm on a live re-render.
5. The `stator check` warning for a selector that reaches a source it was not given. It stands without the shorthand and can ship before 4.0.
6. The `read:` shorthand.

The breaking steps are tried in apps under the `next` tag before 4.0 is released. Apps with large live tables are the test for the index by key.

One fix does not wait for 4.0. The compiler refuses `read(entry, …)` inside an arm for the row of `each(collection, …)`, which the runtime has supported since 3.3. Lifting that for a collection's row is a patch.

## Out of scope

- A record chosen by other state, an entry whose key is a read.
- The machine announcing which keys an action changed.
- Lists in a client island.
- Families.

## Alternatives Considered

- **A non-breaking form first**: a row that is both the item and a handle, typed `T & Entry<T>`, with a warning on a direct field. This was the plan and the first draft of this spec, and the spike builds it. Dropped. It needs a proxy over the item, cannot wrap a string or a class instance, collides with an item that has a `key` field, and keeps the stale field writable for another major.
- **`{row.sku}` expanded to a read when `row` is an entry.** Rejected. The compiler parses a template on its own and has no types, so this would put a type check inside every compile, and what a line means would depend on inference succeeding. The same text would also be a value in one list and a live read in another.
- **`{@row.sku}`.** Not taken. It is not valid JSX, so the template would need a pass before the parser and every editor tool would need to learn it. A directive is already in the grammar.
- **`bind:text` as the shorthand's name.** Not taken. It meant two-way before 2.0 and means it in other template languages.
- **A handle whose fields are reads**, so `row.sku` is live with no compiler. Rejected. `row.active ? a : b` would always be true and a template string would print an object, and TypeScript reports neither.
- **Row reads indexed under the machine**, as the spike does. Replaced by the index by key. Under the machine, every read of every row runs on each change, and a read has to guard against its row being gone.
- **Keep row reads owned by the row, and teach arms and components to reach them.** Rejected. Each kind of binding would need a second form owned by the row.
- **A new `Row<T>` type beside `Entry<T>`.** Not needed. A row component would have to choose which kind of list it serves.

## Open Questions

Closed with the author on 2026-12-26: a live list's callback is given the row alone, a row's key is a string, a read takes a read, and a read gives markup in the long form and as `read:html`.

Closed on 2026-12-27: `each` does not take a plain array. The helpers for a machine's state are for a machine's state, and a constant array is mapped.

Closed on 2026-12-27, after a spike: a machine's value in markup goes through `read` or `once`, and `stator check` refuses anything else. A row's value can be taken once, by saying so. See "A value rendered once".

Still open:

- **A constant handed to a component that takes a read.** `<Plate silhouette="boot" />` has no form. Left until a real case turns up.

## Implementation Notes

Step 1 is on the branch `v4/one-each-entry`, off `next` (2026-12-26): the entry row, the index by row, a read of a read, and every example and the store moved to them. A change to one row of fifty runs that row's two reads and no others. Three things came out of moving the apps:

- Every read in text position is wrapped in `<span data-slot>`, so a field that was plain text gains an element. One markup assertion changed. `read:text` sets the element's own text and adds none.
- `with-auth`'s notice card lost its `board` prop and four lookups by id, and `registration` hands a row's read straight to its island.
- The unkeyed live `each` is marked deprecated in its type, which is enough for `stator check` to warn on each use.

The shorthand is on the branch `v4/read-shorthand`, stacked on that one:

- One pass, `compiler/read-directive.ts`, writes every directive out as its `read()` call. Lowering and the checker's view of a template both run it, and positions map back through it, so a wrong field is reported at the directive's expression.
- `read:text` and `read:html` stay on the element and lower to `ownContent(read(…))`. Text is patched on the element, which carries the slot. Markup is a region inside it.
- An element's attribute types gained `read:text` and `read:html`, since elements are typed.
- The compiled-shape contract moved to 2, for the two names compiled output now imports.
- An island compiles the shorthand to the wiring the long form gives. The client emitter rewrites the selector's parameter to the field it shadows (`(sel) => this.sel.x`), which reads the same instance. Not run in a browser.
- The store's card, plate and cart rows use it.

The removals are on the branch `v4/one-each-removals`, off `next`:

- Gone: the rewrite to `itemBind` and the function, the placement rules, the binding a row owns, the live list with no key, the position argument of the callback, `each` over a plain array, the any-value `read`, and the `stator check` pass that looked for one.
- A read with no key and a plain array are type errors, and each throws at render with the form to use. A mapped row was run with reads, an attribute, an arm and a nested live list in it, and each patched as it does anywhere else, so the positional scope `each` gave an array's rows was not needed.
- An island's own machine had been typed by the any-value `read` when it was read with no fallback. Its overload now takes the fallback as optional.
- The compiled-shape contract stays at 2, recorded again, since 2 has not been published.
- Six test files that covered the older row went, and the content comparison moved to keyed rows. `desksmith`, `weather`, `indie-blog` and the store's product page still used the removed forms through the deprecated overload and were moved.
- Two lists in `weather` have rows with no identity: the hourly strip and the search results, whose event takes a position. Both are keyed by position, with the index mapped onto the item in the selector. It is the answer the spec gives, and it is two of that example's four live lists, so it is the form to watch when the work apps move.

The two findings from the November review are on the branch `v4/keyed-row-findings`:

- A row whose root is a `when()` was run: with the arm closed the row has no element, and the next `remove` named a position one off, so the client refused it and the page kept a row the server had dropped. A row must have an element of its own, and one whose root is a region now throws at render. Rendering an empty row's place some other way was not tried: every op finds a row by position among elements, and a row with none has no position.
- A `defer()` in a live arm or a row came back empty on a later render because a re-render never runs the thunk, which would be I/O under the session lock. It is refused: a compile error where it is written inside the arm or row, and a throw at render where a component puts it there. A count on the render state says whether the part being rendered is one that is rendered again.

`once` and the check are on the branch `v4/once-and-plain-values`, off `next`:

- The check was a spike first, as a warning. Across the store and thirteen examples it reported 45 values, every one a machine's value rendered once and none a false report: 31 on the store's two static pages, 4 stale values in `live-poll` and `desksmith`, 7 starting values of a form in `registration` and `todomvc`, and 3 of a permission handed to a component in `backoffice`.
- The store's product page is a read of its record in the frontmatter and reads of that read below it. Its picker island's first props and its JSON-LD are `once`. The category page's count, facets and pager are reads, and its facets are keyed lists.
- `once:` is written out by the pass that writes `read:` out, so the compiler and the checker see the same call. `once` is a template name, so compiled output imports it and contract 2 was recorded again.
- `once(source, selector)` runs a read and keeps its value, so it resolves the source as a read does in a later render of an arm or a row. It allocates a slot id it does not use.
- An island has the same hole in a worse form. A machine it runs with `use()` exists only in the browser, and `{qty.count}` in its template compiled to a server render of the shell that names `qty`, which is not there. The compiler knows an island's machines by name, so it refuses one named outside a `read` or a handler, with no types needed. The same holds for any other member of the class: `{label}` for a field and `{total()}` for a method compiled the same way, and passed `stator check`, whose view of an island takes every member from `this`. Both are refused. No island in the repo did either. There is no `once` for these: the first render has no value to take, which is what a read's fallback is for.
- Not covered: a component that is handed a plain value cannot tell it came from a machine, so the error is at the parent that passed it.

Before that, a spike:

A spike is on the branch `spike/one-each` (2026-12-26). It builds the non-breaking form this spec no longer plans, so it stands as evidence for one claim: a row read as an ordinary binding works in every placement with no code for each.

- Ten tests in `tests/row-handles.test.ts` cover a component, an arm, an arm's condition, `match`, an arm another machine drives, a removed row, a nested keyed list, a read of several sources, and a moved row. The package suite passes with no other test changed.
- `examples/stockroom` was split into a table and a `stock-row.stator` typed `row: Entry<Row>`. Run through the dev app, an `ADJUST` on one row answered with two patches: the toolbar's count and that row's cell.
- The engine hash is the same with and without the spike. The modules this spec changes are the same ones, so no session is reset by it.
- The shorthand's expansion is prototyped as `compiler/read-directive.ts` on the same branch, as a function on its own and not yet called by the template compiler. About sixty forms were run through it, and every expansion it allows was type-checked against a machine, an `Entry` and a collection. Two faults were found and fixed: a comma expression leaked out of the selector, so the body is wrapped in parentheses, and `cart.send(…)` was accepted. The parser takes a hyphenated target (`read:aria-label`), refuses two colons (`read:class:list`), and says nothing about the same directive twice or an empty `{}`, which the compiler has to catch.
- The frontmatter rule is prototyped there as `notSourcesIn`. It leaves out a named import, a destructured binding, the result of a call, a spread and an object that holds another name.
- The check for a source a selector reaches is prototyped in `cli/commands/check.ts` as a warning. It finds a machine named in a selector, one reached through a frontmatter helper, one two helpers down, one handed to an imported helper, and a collection an imported helper reads. It reports nothing on any example in the repo.
- Not prototyped for the shorthand: an island, where a client `read` takes a fallback the shorthand has no place for, and the mapping of its errors back to the template in an editor.
- Not built or measured: the index by list and key, the key type on `Entry`, anything in the compiler, and a large list.
