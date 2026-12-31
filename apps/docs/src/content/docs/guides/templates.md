---
title: Writing templates
description: "The JSX-flavored body: text, reads and the read: shorthand, once, and the when/each/match control-flow callbacks."
sidebar:
  order: 1
---

A template body is JSX-flavored markup. This page covers the body itself; [directives](/guides/directives/) (`on:`, `ref:`, `class:list`) have their own page.

## Showing a machine's state

A machine's state is shown with `read(machine, selector)`, which renders the value and keeps it current through a live [binding](/concepts/reactivity-and-reads/):

```astro
<p>Total: {read(cart, (c) => c.total)}</p>
```

A plain `{expr}` renders once and is escaped. That is right for a constant, a prop or a value loaded for the request, and wrong for a machine's state, which would be shown as it was and never updated. `stator check` refuses a machine's value that reaches markup outside a `read`, whether it is written in place (`{cart.total}`) or through a name the frontmatter set from it (`const total = cart.total`).

`read()` goes in text, or is a whole attribute value. Mixing literal text with a `read()` in one attribute is a compile error. Put the whole value in the selector instead.

### The read: shorthand

A read of one source can be written on the element it fills:

```astro
<td read:text={line.name}></td>
<a read:href={`/p/${line.slug}`} read:text={line.name}></a>
<div class="plate" read:style={plateStyle(colorway)} read:html={plateSvg(silhouette)}></div>
<Plate read:silhouette={line.silhouette} />
```

`read:<name>={expr}` is `<name>={read(source, (source) => expr)}`. `read:text` and `read:html` set the element's own content, with no wrapper element around it, and `read:html` treats the value as trusted markup the way [`raw()`](#trusted-html-with-raw) does. On a component every `read:` is a prop.

The source is the one name in the expression that a field is read from. `read:text={formatPrice(cart.total)}` reads `cart`. Where no field is read from anything, it is the one prop or callback parameter the expression uses whole. A helper function, a constant and a JavaScript global are never the source, so a lookup table or a formatter can sit in the expression. An expression with two candidates is a compile error that asks for the long form, `read([a, b], (a, b) => …)`.

### A read of a read

A component that is handed a read as a prop can compute from it without knowing where it comes from:

```astro
---
const { colorway } = Stator.props<{ colorway: ReadResult<Colorway> }>()
---
<div read:style={plateStyle(colorway)}></div>
```

That is `read(colorway, (c) => plateStyle(c))`, and it is live on whatever `colorway` is live on. A route that shows one record can take a read of it in the frontmatter and build the page on that:

```astro
---
const [catalog] = Stator.machines([CatalogMachine])
const slug = String(Stator.request.params.slug)
const product = read(catalog, (c) => c.bySlug(slug)!)
---
<h1 read:text={product.name}></h1>
<p class="price" read:text={formatPrice(product.price)}></p>
```

### A value rendered once

Some values are meant to be taken once: the starting value of a field someone will type in, an island's first props, a page's metadata. `once` says so, as a directive and as a call:

```astro
<input name="title" once:value={todo.title} />
<RegForm once:name={attendee?.name} once:seats={attendee?.seats} />
<JsonLd json={once(product, (p) => ({ '@type': 'Product', name: p.name }))} />
```

`once(source, selector)` takes what `read` takes for one source and gives the plain value as it is when that part of the page renders. `once(value)` marks a value the frontmatter already took. Nothing is bound, so a later change sends no patch. Inside a `when()` arm the value is taken again each time the arm is rendered.

A machine's value in markup is in a `read` or a `once`. Anything else is the error above.

`Stator.*` markers (`Stator.request`, `Stator.props()`, …) only work in the [frontmatter](/concepts/the-stator-file/#the-frontmatter-fence). Using one in the template is a compile error, so read it into a const there:

```astro
---
import SearchForm from '../templates/search-form.stator'
const q = Stator.request.query.q ?? ''
---
<SearchForm query={q} />
```

Attribute bindings understand **boolean semantics**: a selector returning `false`/`null`/`undefined` renders the attribute *absent* (and a change patches it away with `removeAttribute`), and `true` renders it present-and-empty. That's how presence-toggled attributes work end to end:

```astro
<button disabled={read(cart, (c) => c.count === 0)}>Begin checkout</button>
```

One platform caveat that is also the design: `checked`, `value`, and `selected` as *attributes* set defaults only — a form control the user has touched ignores them. That is precisely what pre-fill wants (state provides the start, the visitor owns the draft), and commits flow back as typed events. See [Forms and inputs](/guides/forms-and-inputs/).

## Conditionals: when and match

Both are callbacks, not components, so a branch's body isn't evaluated unless it's chosen.

```astro
{when(read(cart, c => c.isEmpty), () =>
  <p>Your cart is empty.</p>
)}

{match(read(order, o => o.status), {
  pending: () => <span>Pending</span>,
  shipped: () => <span>Shipped</span>,
})}
```

Use `when` for one condition, `match` to pick one of several by value.

## Lists: each and map

`each` renders a list a machine holds, by key. The row is an [entry](/guides/keyed-lists/): a handle with a `key`, whose fields are read like a machine's.

```astro
<ul>
  {each(
    read(cart, (c) => c.lines),
    (line) => (
      <li>
        <span read:text={line.qty}></span> × <span read:text={line.name}></span>
      </li>
    ),
    { key: (l) => l.sku },
  )}
</ul>
```

A change to the list becomes per-row `insert`, `remove` and `move` patches, and a change to one row runs that row's reads alone. See [Live lists](/guides/keyed-lists/).

An array that is not a machine's, such as a constant or rows loaded for the request, is rendered once with `map`:

```astro
<ul>{tags.map((tag) => <li>{tag}</li>)}</ul>
```

## Async data: defer

Frontmatter renders synchronously — an `await db.query()` has no home there. `defer()` is where request-scoped async data goes: pass a thunk and arms, and the framework runs the thunk in parallel with every other `defer` on the page, then renders the matching arm inline in the complete HTML response:

```astro
{defer(() => db.getProduct(id), {
  ready: (product) => <ProductView product={product} />,
  error: () => <NotFound />,
})}
```

A `defer` region is **one-shot**: it renders once per page load and never re-diffs, and the thunk is never re-run by later events on the page. For the same reason it cannot sit inside a part of the page that is rendered again, which is an arm of a `when()` or `match()` that a read drives, or a row of `each()`. The compiler says so. Data that must change after first render belongs in a machine instead — [Defer vs. machine](/recipes/defer-vs-machine/) is the decision guide. The `error` arm is optional; without it, a rejection bubbles to route-level error handling.

## Trusted HTML with raw()

`raw()` emits a string verbatim, bypassing escaping. Pass only markup you constructed or trust:

```astro
import { raw } from '@statorjs/stator/template'
<div>{raw(sanitizedHtml)}</div>
```

A read can give markup. In text position it is rendered with no element around it and replaced when it changes, and `read:html` does the same for an element's whole content:

```astro
<div class="e-content">{read(post, (p) => raw(renderContent(p.content)))}</div>
<div class="e-content" read:html={renderContent(post.content)}></div>
```

## Structured data with `<JsonLd>`

For a schema.org block, use the typed component rather than a hand-written `<script>`:

```astro
import { JsonLd } from '@statorjs/stator/components'
<JsonLd json={{ "@type": "Product", name: "Pocket Notebook" }} />
```

## Composing components

A capitalized tag invokes a component; lowercase is HTML. Pass machines and data as props:

```astro
<ProductList products={products} cart={cart} />
```

Layouts and named children (`<children>`) are covered in [Routing](/guides/routing/#layouts-via-composition).

### Attribute spread

`{...rest}` spreads a bag of attributes onto an element or a component — the usual shape for a wrapper that forwards native attributes it doesn't handle:

```astro
---
const { label, ...rest } = Stator.props<{ label: string } & HTMLAttributes<'button'>>()
---
<button {...rest}>{label}</button>
```

Machine reads inside the bag become live attribute bindings. Directives can't ride a spread — `on:`/`ref:` stay explicit attributes. `style` and `class` spread like any other attribute. Two kinds of name are refused, with an error: `srcdoc`, which is a whole document as markup, and the attributes the page runtime reads (`data-stator-*`, `data-event-*`, `data-slot`, `data-ref`), which Stator sets itself.

### Typed native attributes

`HTMLAttributes<Tag>` types a component's pass-through surface with the real per-element attribute set, so `<Button type="sbumit">` is a compile error at the call site. Per-element typing also backs plain elements: every intrinsic tag checks its own attributes.

### Forwarding events to a component

`on:*` on a component tag doesn't attach anywhere by itself — the component chooses the element that receives it with `Stator.forwarded(name)`, which returns that one directive's handler (or `undefined` when the caller didn't pass it — an absent handler renders no binding):

```astro
<Button on:click={() => cart.send({ type: 'CLEAR' })}>Reset</Button>
```

```astro
---
const { children } = Stator.props<{ children?: unknown }>()
const onClick = Stator.forwarded('on:click')
---
<button on:click={onClick}>{children}</button>
```

Only `on:*` forwards, and only in a server component — a route has no parent to forward from, and client islands wire their own handlers. `ref:` applies to elements directly.

The worked example of spread + forwarding together is the reference store's [`<Button>`](https://github.com/statorjs/stator/tree/main/apps/store) — one component rendering `<a>` or `<button>` off a discriminated union, native attributes through `{...rest}`, caller `class` folded into `class:list`, and `on:click` forwarded to the real element.
