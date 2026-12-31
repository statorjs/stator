---
title: 8. Going live with SSE
description: "Opt a route into live updates and fan changes out across sessions."
sidebar:
  order: 8
---

So far every update has answered an event your own page sent. In this step you make a page update when state changes anywhere else, such as another tab, another visitor or a background process. The transport is server-sent events (SSE).

## The default is request/response

Most pages need nothing beyond what you have already built. When a page POSTs an event, the response patches that page, and that covers most interactivity with no extra moving parts. Use live updates only when a page must show changes it did not cause.

## Opting into live

A route opts into live updates with one pragma in its frontmatter. Add `// @stator live` to the catalog route, `routes/index.stator`:

```astro
---
// @stator live
import ProductsMachine from '../machines/products.ts'
import CartMachine from '../machines/cart.ts'
import CustomerLayout from '../templates/customer-layout.stator'
import ProductList from '../templates/product-list.stator'

const [products, cart] = Stator.machines([ProductsMachine, CartMachine])
---
<CustomerLayout cart={cart}>
  <h1>Goods for the desk and home</h1>
  <ProductList products={products} cart={cart} />
</CustomerLayout>
```

The pragma tells Stator to put a small live marker in the page, and the client opens one `EventSource` back to the server for that route. There is no client code to write. The runtime handles the connection and applies the patches.

## Cross-session fan-out

When any session changes a machine this route reads, the server recomputes the affected bindings and pushes the patches to every open connection watching that route, not only to the session that caused the change.

Picture a shared `inventory` machine with a `remaining` count, shown with `read(inventory, i => i.remaining)`. When one shopper checks out and stock goes down, every other shopper with the catalog open sees the number drop. The patches have the same shape you have seen all along, delivered over SSE and not in a POST response. The render model does not change, only the transport.

## Showing the connection state

A live route carries one more signal that the runtime owns: `data-stator-connection` on `<html>`, which is one of `connected`, `disconnected`, `stale`, or `idle`. Add a banner to `static/app.css` to show a dropped connection. It needs no markup:

```css title="static/app.css"
/* Bottom edge, so it never fights a sticky header. z-index high on purpose:
   body::before is the first box in <body>, so any later sibling with an
   equal z-index would paint right over it. */
html[data-stator-connection='disconnected'] body::before,
html[data-stator-connection='stale'] body::before {
  content: 'connection lost — reconnecting…';
  position: fixed;
  inset: auto 0 0 0;
  z-index: 1000;
  padding: 6px 12px;
  text-align: center;
  font-size: 13px;
  background: var(--surface);
  color: var(--text);
  border-top: 1px solid var(--border);
}
```

Stop the dev server while the catalog is open and the banner appears. Start it again and the banner clears, because the reconnected page is brought up to date in place. The next section says how.

The selector lists two states, and `idle` is not one of them. A live page gives up its connection 30 seconds after you switch away from its tab, and takes it up again when you switch back. That spares the browser's limit on connections per origin, and it is not a fault. If you style it like an outage, a "connection lost" banner appears every time someone changes tabs.

## What is / isn't realtime

Live updates come with three limits:

- **Opt-in only.** A route is plain request and response until you add `// @stator live`.
- **Reconnect means resync.** If the connection drops, goes stale, or is released while the tab is hidden, the client reopens it and the server's initial sync brings the page up to date in place, with no reload and no lost island state. Missed frames are never replayed one by one, because the channel carries state and the resync recovers it.
- **Single-replica fan-out.** The fan-out happens inside one process, so every connection lives on the same server instance.

:::caution[Single replica]
Multi-replica fan-out (a Redis pub/sub backplane), the durable inbox (reaching sessions with no open connection, and transitions of session machines that the server starts), and horizontal scaling are [deferred](/introduction/why-stator/#what-ships-and-whats-deferred). On a single replica, live display updates across sessions work, and server code can transition [shared machines](/guides/shared-machines/) directly with `app.dispatch`.
:::

## Next

Desksmith renders, reacts, persists, and updates live, but it cannot take an order. The last step adds a checkout with an async call, and with it the one pattern behind all I/O in Stator: [async effects](/tutorial/09-async-effects/).
