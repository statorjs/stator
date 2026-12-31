---
title: 5. Handling events
description: "Wire up add-to-cart: dispatch events and watch only the affected DOM update."
sidebar:
  order: 5
---

The catalog renders inside a full document, with a cart count in the header. In this step you add the "Add to cart" button and watch how little of the page changes when you click it.

## on:click and send

The `on:` directive attaches an event handler. The handler sends a typed event to a machine. Add a button to each product card in `templates/product-list.stator`:

```astro title="templates/product-list.stator"
<button on:click={() => cart.send({ type: 'ADD_ITEM', productId: product.key })}>
  Add to cart
</button>
```

`cart.send(...)` dispatches to the cart machine. The cart declared its events (`events({ ADD_ITEM: ByProduct, … })`), so this call is type-checked: a wrong `type` or a missing `productId` is a compile error. Each event also has a schema, so a request that did not come from this button, with a `productId` that is not a string, is refused with a 422 before the machine sees it.

### payload events

Events carry data. `{ type: 'ADD_ITEM', productId: product.key }` is a **payload event**: the `type` selects the transition, and the rest is available as `ev` inside `do(ctx, ev)`. An event with no data, like `{ type: 'CLEAR' }`, is only the `type`.

## The round trip

When you click, three things happen:

1. The click POSTs the event to the server.
2. The server restores the cart from the store, runs the `ADD_ITEM` transition, and persists the result.
3. It recomputes the bindings that read the cart and sends back a patch list.

There is no fetch to write, no JSON endpoint to define, and no client store to update. The handler is the whole integration.

## When the network isn't instant

On localhost that round trip is too fast to see. Anywhere else it takes time, and the runtime shows it. While an event's POST is in flight, the element that dispatched it carries `data-stator-pending`. The attribute is set the instant you click and removed when the response is applied. Add one rule to `static/app.css` to turn that into feedback for every button in the app that sends a server event:

```css title="static/app.css"
/* A RETRY of the same event is idempotent (the server replays it), but a
   second click is a second event — block it while one is in flight. */
button[data-stator-pending] {
  opacity: 0.6;
  pointer-events: none;
  cursor: progress;
}
```

You never set a loading flag yourself. The runtime owns the attribute, counts it across rapid dispatches, and clears it on every failure path.

The runtime handles failures as well. A network drop or a timeout retries twice with backoff. Every dispatch carries an idempotency key, so a retry whose first attempt did land replays the original response and does not add to the cart twice. If the request still cannot get through, a `stator:dispatch-error` event fires from the button and bubbles up to `window`, and the dev inspector shows it as a row. An event the cart answered but did not commit, because a guard said no or its current state does not handle the event, fires `stator:dispatch-refused`. [When an event doesn't go through](/guides/event-failures/) shows how to turn both into a message.

Try it: set DevTools Network to "Slow 3G" and click "Add to cart."

## The wire patch

Open your browser's network panel and click "Add to cart." The response is not a new page. It is a small list of patches for the slots that changed: the header's cart count and the button's label. Everything else on the page is untouched. One event produces a handful of small updates.

## transitions → selectors → slots

One event can update two different places at once, because both are bound to selectors over the same context:

- `read(cart, c => c.itemCount)` in the layout header.
- `read(cart, c => c.contains(product.key))` on the button, which you add next.

The `ADD_ITEM` transition mutates `ctx.items`. On recompute, every selector that derives from `items` runs again, and each one whose value changed gets a patch. You never write "when items change, update the count", because the binding is that wiring. The cart page's `total` updates the same way the next time you visit it.

## class:list

Bindings are not only for text. `class:list` builds a class attribute that stays current. Update the button to show whether the product is already in the cart:

```astro title="templates/product-list.stator"
<button
  on:click={() => cart.send({ type: 'ADD_ITEM', productId: product.key })}
  class:list={{ 'add-btn': true, 'in-cart': read(cart, c => c.contains(product.key)) }}
>
  {read(cart, c => c.contains(product.key) ? 'In cart ✓' : 'Add to cart')}
</button>
```

`'add-btn'` is always on, and `'in-cart'` follows the `contains` read. Click the button and the class changes in the same response that updates the label and the header count.

Give the two states some style. Add these rules to the `<style>` block of `templates/product-list.stator`, the one from step 4:

```css title="templates/product-list.stator" side="none"
.add-btn {
  align-self: flex-start;
  margin-top: 0.75rem;
  padding: 0.4rem 0.8rem;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
  font: inherit;
}
.add-btn.in-cart {
  background: var(--accent);
  color: var(--surface);
}
```

The button fills in when the product is in the cart.

## The cart page actions

The cart page from step 3 only displays its lines. Next you send the rest of the cart's events: `INCREMENT`, `DECREMENT`, `REMOVE_ITEM`, and `CLEAR`. Each is another `on:click` that sends the matching event. This is the complete `routes/cart.stator`:

```astro title="routes/cart.stator"
---
import CartMachine from '../machines/cart.ts'
import CustomerLayout from '../templates/customer-layout.stator'

const [cart] = Stator.machines([CartMachine])
---
<CustomerLayout cart={cart}>
  <h1>Your cart</h1>

  {when(read(cart, c => c.isEmpty), () =>
    <div class="cart-empty">
      <p>Your cart is empty.</p>
      <a href="/">← Browse products</a>
    </div>
  )}

  {when(read(cart, c => !c.isEmpty), () =>
    <div>
      <ul class="cart-lines">
        {each(
          read(cart, (c) => c.items),
          (item) => (
            <li class="cart-line">
              <span class="qty">
                <button on:click={() => cart.send({ type: 'DECREMENT', productId: item.key })}>−</button>
                <span read:text={item.quantity}></span>
                <button on:click={() => cart.send({ type: 'INCREMENT', productId: item.key })}>+</button>
              </span>
              <span class="line-price" read:text={`$${item.unitPrice.toFixed(2)}`}></span>
              <button class="link" on:click={() => cart.send({ type: 'REMOVE_ITEM', productId: item.key })}>Remove</button>
            </li>
          ),
          { key: (i) => i.productId },
        )}
      </ul>
      <p class="cart-total">Total: ${read(cart, c => c.total.toFixed(2))}</p>
      <button on:click={() => cart.send({ type: 'CLEAR' })}>Clear cart</button>
    </div>
  )}
</CustomerLayout>

<style>
  .cart-lines { list-style: none; margin: 0; padding: 0; }
  .cart-line {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0.6rem 0;
    border-bottom: 1px solid var(--border);
  }
  .qty { display: flex; align-items: center; gap: 0.5rem; }
  .qty button {
    width: 1.6rem;
    height: 1.6rem;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface);
    color: var(--text);
    cursor: pointer;
  }
  .line-price { margin-left: auto; color: var(--muted); }
  .link {
    border: none;
    background: none;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
    padding: 0;
  }
  .cart-total { font-weight: 600; }
</style>
```

Each button follows the same pattern as "Add to cart": a typed event to `CartMachine`. The cart's whole behavior is five events. Increment a line, and only that line's quantity, the total, and the header count are patched. Remove the last item, and the empty-cart `when` appears, because `isEmpty` changed.

## What you built · next

You have a working store. You can add to the cart from the catalog, change quantities, remove lines, and clear the cart, each with a small patch, and the header count stays in sync. In [step 6](/tutorial/06-a-client-component/) you add an interaction that should not touch the server: a theme toggle.
