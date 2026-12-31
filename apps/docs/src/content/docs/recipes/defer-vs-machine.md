---
title: "Fetching data: defer vs a machine"
description: "Two doors for async data. `defer` is the ephemeral, one-shot, per-view door, and a machine is the stateful, reactive, shared door. This is how to tell which one you need."
sidebar:
  order: 3
---

Stator gives you two ways to get async data onto a page, and picking the wrong one is the most common source of early confusion. One question divides them.

## The one rule

> **If the value must change after first render, it's a machine. If it's fetched once for this view and then it's done, it's a `defer`.**

Everything else follows from that. `defer` is the ephemeral, one-shot, per-request door: no name, no state chart, no persistence, gone after the response. A machine is the stateful, reactive, shared door: a named entity the runtime persists and live-updates over SSE.

Frontmatter stays synchronous, which is what keeps live diffing coherent, so `await` never belongs there. `defer` is where a per-request fetch lives:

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

The thunk runs outside the synchronous render, in parallel with every other `defer` on the page. The framework awaits them all, which takes as long as the slowest and not the sum, and renders complete HTML. Data that is already resolved or synchronous fills with no added latency and no placeholder.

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
- **It is a route 404 like any other.** With a [`routes/404.stator`](/guides/routing/#not-found-and-routes404stator) the visitor gets that page, and without one they get this route's own "No product has that id."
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

The article does not change while you read it. If it did, you would refresh. As a machine it would be an instance per slug, held in memory and watched for changes, to hold copy that never changes.

**Search or a query result set for this request.**

```jsx
{defer(() => catalog.search(query.q, query.page), {
  ready: (hits) => <Results hits={hits} />,
})}
```

Results are for this query. You do not live-update them, you search again.

**Read-only third-party enrichment.**

```jsx
{defer(() => shipping.estimate(zip, weight), { ready: (e) => <Estimate {...e} /> })}
```

A shipping quote, an FX rate at page load, weather for a shown location. Read-only, view-scoped, nothing to own or keep.

**An immutable artifact, like an order receipt.**

```jsx
{defer(() => orders.get(params.orderId), { ready: (o) => <Receipt order={o} /> })}
```

Fixed the moment it exists. The cart is a machine because it mutates. The receipt is a `defer` because it never will.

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

The initial fetch runs in the machine's entry effect. When it resolves, SSE swaps the skeleton for the grid, and every later change patches the same slot. A shared machine can skip the skeleton: its [`load`](/guides/shared-machines/) is awaited before the first page that reads it renders, so that page is sent already full. For a value that must live-update, this is strictly better than `defer`: it paints at once and streams, where `defer` would block first paint and still not update.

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

This is deliberate, and it is caught at build time and as you type in the editor. A `defer` slot is never re-diffed, which is what keeps its I/O off the session lock, so a live binding inside one could never update. The message names the fix: move the read to a sibling slot or, if the value is reactive, model it as a machine.

This applies only to machine reads. Iterating the resolved value itself with `orders.map(...)` is fine, since that data is static too. `each` is for live lists, so a plain array is rendered with `map`.

The boundary holds the other way as well. A `defer` cannot sit inside an arm of a `when()` or `match()` that a read drives, or inside a row of `each()`: a defer is filled once, as the page is first sent, so it would come back empty when the arm or row was rendered again. Move the defer outside, or load the data in a machine and show it with `read()`.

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

`defer` would be right for this cart only if it were a one-shot immutable snapshot. That is what an order receipt is, and a cart is not.
