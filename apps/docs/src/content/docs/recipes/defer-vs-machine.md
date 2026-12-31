---
title: "Fetching data: defer vs a machine"
description: "Two doors for async data. `defer` is the ephemeral, one-shot, per-view door, and a machine is the stateful, reactive, shared door. This is how to tell which one you need."
sidebar:
  order: 3
---

Stator gives you two ways to get async data onto a page. One question divides them.

## The one rule

> **If the value must change after first render, it's a machine. If it's fetched once for this view and then it's done, it's a `defer`.**

`defer` is the one-shot, per-request door: no name, no state chart, no persistence, gone after the response. A machine is the stateful, reactive door: a named thing the runtime persists and updates live.

Frontmatter stays synchronous, so `await` never belongs there. [`defer`](/guides/templates/) is where a per-request fetch lives:

```jsx
---
const { id } = Stator.request.params
---
<main>
  {defer(() => db.getProduct(id), {
    ready: (product) => <ProductView product={product} />,
    error: () => <NotFound />,
  })}
</main>
```

Every `defer` on a page runs in parallel, so the page waits as long as the slowest and not the sum, and is sent as complete HTML.

## A missing row is a 404

The response is not sent until every `defer` on the page has resolved, so the function a `defer` calls can still set the status. That is how a detail page on an async database answers 404 for an id that has no row.

```jsx
---
const id = Number(Stator.request.params.id)
const response = Stator.response

const load = async () => {
  const product = Number.isInteger(id) ? await db.getProduct(id) : undefined
  if (!product) response.status = 404
  return product
}
---
<main>
  {defer(load, {
    ready: (product) => product ? <ProductView product={product} /> : <p>No product has that id.</p>,
    error: () => <p role="alert">This product could not be loaded.</p>,
  })}
</main>
```

Three things to know:

- **Read `Stator.response` into a `const` in the frontmatter**, as above, and let the function close over it. Write it as a member read. `const { response } = Stator` is not supported.
- **It is a route 404 like any other.** With a [`routes/404.stator`](/guides/routing/) the visitor gets that page, and without one they get this route's own "No product has that id."
- **Only the response changes, not the page around the `defer`.** The frontmatter has already run by the time the row arrives, so a `<title>` or anything else outside the arm cannot use the row.

## The three-question test

When you are unsure, ask three things about the value:

1. **Liveness**: does it change while the view is open, and do you care?
2. **Identity and sharing**: is it a thing the app addresses, mutates, or shares across views or sessions?
3. **Persistence**: would keeping the snapshot help anyone (a faster next load, shared across users)?

Three **no**s mean `defer`. Any **yes** means a machine.

## Reach for `defer` when…

**A content or detail page keyed by a route param.**

```jsx
{defer(() => cms.getArticle(params.slug), {
  ready: (a) => <Article title={a.title} body={a.body} />,
  error: () => <NotFound />,
})}
```

The article does not change while you read it. As a machine it would be an instance per slug, held in memory to hold copy that never changes.

**Search or a query result set for this request.**

```jsx
{defer(() => catalog.search(query.q, query.page), {
  ready: (hits) => <Results hits={hits} />,
})}
```

Results are for this query. You do not live-update them, you search again.

**Read-only third-party enrichment.** A shipping quote, an FX rate at page load, weather for a shown location. Nothing to own or keep.

**An immutable artifact, like an order receipt.** It is fixed the moment it exists. The cart is a machine because it changes. The receipt is a `defer` because it never will.

## It's a machine when…

Cart, live catalog or inventory, presence, notifications, chat: anything collaborative, anything that mutates, anything another actor changes out of band. A machine models the loading delay as a state and delivers both the load and every later update through one binding:

```jsx
---
// @stator live
// The line above opens the SSE connection that live updates need.
const [catalog] = Stator.machines([Catalog])
---
{match(read(catalog, s => s.status), {
  loading: () => <GridSkeleton />,  // the delay, as a state
  ready:   () => <Grid products={read(catalog, s => s.products)} />,  // live
  error:   () => <RetryNotice />,
})}
```

The initial fetch runs in the machine's entry effect. When it resolves, the live connection swaps the skeleton for the grid, and every later change patches the same slot. A shared machine can skip the skeleton: its [`load`](/guides/shared-machines/) is awaited before the first page that reads it renders.

## They compose as siblings, not by nesting

A page often needs both: a **static** product description (`defer`) next to a **live** inventory badge (a machine). Write the live read as a sibling of the `defer` slot, never inside its arm:

```jsx
<div class="card">
  {/* live: patches as the catalog updates */}
  <span class="qty">{read(catalog, s => s.inventory[id])}</span>

  {/* static one-shot: this product's heavy CMS detail, fetched for this view */}
  {defer(() => cms.getProductDetail(id), {
    ready: (d) => <><h3>{d.name}</h3><p>{d.description}</p></>,
  })}
</div>
```

## The error you'll hit if you cross the streams

A machine read (`read()`, or a machine-bound `each` / `when` / `match`) placed **inside** a `defer` arm is a compile error:

```
stator: read() cannot appear inside a defer() arm — a defer slot is one-shot and
static, so the value would never update. For a live value, use a machine and place
the read in a sibling slot outside the defer.
```

It is caught at build time and as you type in the editor. A `defer` slot is never diffed again, so a live binding inside one could never update. Move the read to a sibling slot or, if the value is reactive, model it as a machine.

This applies only to machine reads. Iterating the resolved value itself with `orders.map(...)` is fine, since that data is static too.

The boundary holds the other way as well. A `defer` cannot sit inside an arm of a `when()` or `match()` that a read drives, or inside a row of `each()`. [Templates](/guides/templates/) has the rule.

## A tricky case: a cart backed by an external system

Take a per-user cart whose source of truth is a third-party commerce API. You fetch it on load, and it also changes out of band: a promo applies, a reservation expires. The out-of-band updates are the tell. It is a **session machine**, not a `defer`. The external API is where the machine's `entry` effect fetches from, and a state timeout (`after`) reconciles on a cadence:

```ts
states: {
  loading: {
    entry: async () => ({ type: 'LOADED', cart: await commerce.getCart() }),
    on: { LOADED: { to: 'ready', do: (c, e) => { c.items = e.cart.items } } },
  },
  ready: {
    after: [{ delay: 15_000, send: { type: 'SYNC' } }],   // pick up out-of-band changes
    on: { SYNC: { to: 'syncing' } },
  },
  syncing: { entry: async () => ({ type: 'LOADED', cart: await commerce.getCart() }), on: { /* … */ } },
}
```
