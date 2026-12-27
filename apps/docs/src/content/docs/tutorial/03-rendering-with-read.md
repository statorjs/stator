---
title: 3. Rendering with read()
description: "Render the catalog and cart from server state with read(), when, each, and match."
sidebar:
  order: 3
---

Now we put the machines on screen. A `.stator` file is a server-rendered component; a route is just a `.stator` file in `routes/`.

## The .stator file

A `.stator` file has up to four regions. For a page you need two: the **frontmatter** (between `---` fences) for imports and machine access, and the **body** for markup. Create `routes/index.stator`:

```astro title="routes/index.stator"
---
import ProductsMachine from '../machines/products.ts'
import CartMachine from '../machines/cart.ts'

const [products, cart] = Stator.machines([ProductsMachine, CartMachine])
---
<main class="catalog">
  <h1>Goods for the desk and home</h1>
  <p>Cart: {read(cart, c => c.itemCount)} items</p>
</main>
```

### Stator.machines([...]) and props

`Stator.machines([ProductsMachine, CartMachine])` is how a **route** gets live machine instances — it returns them in the order you asked. (Reusable components in `templates/` receive machines as props via `Stator.props<...>()` instead; we'll see that below.)

You've now met the constructs that read machine state: the route's `Stator.machines`, the template's `read()` below, and chapter 2's machine option `peers:`. They're distinct mechanisms with a family resemblance; the [read family table](/concepts/reactivity-and-reads/#four-altitudes-the-read-family) puts them side by side.

## read(machine, selector)

`read(machine, selector)` is the heart of rendering. It runs the selector and registers a **binding** on the surrounding node:

```astro
<p>Cart: {read(cart, c => c.itemCount)} items</p>
```

That `<p>`'s count is now bound to the cart's `itemCount`. When the cart changes, the server recomputes this binding and patches just this slot. A bare `{expr}` without `read()` renders once and never updates. That is right for a constant or a prop, and `stator check` refuses it for a machine's state, so a value that should be live cannot be left behind by accident.

Let's render the actual catalog. Pull the product grid into a reusable component, `templates/product-list.stator`, which takes the machines as props:

```astro title="templates/product-list.stator"
---
import type { InstanceOf } from '@statorjs/stator/template'
import type ProductsMachine from '../machines/products.ts'
import type CartMachine from '../machines/cart.ts'
import type { Product } from '../machines/products.ts'

const { products, cart } = Stator.props<{
  products: InstanceOf<typeof ProductsMachine>
  cart: InstanceOf<typeof CartMachine>
}>()
---
<ul class="product-grid">
  {each(
    read(products, (p) => p.all),
    (product) => (
      <li class="product-card">
        <h3 read:text={product.name}></h3>
        <span class="price" read:text={`$${product.price.toFixed(2)}`}></span>
      </li>
    ),
    { key: (p: Product) => p.id },
  )}
</ul>
```

`each` renders a list a machine holds. The `key` says what a row is known by, and the row the callback is given is a handle on that product: its fields are read through it. `read:text={product.name}` is short for `{read(product, (p) => p.name)}`, written on the element it fills.

Note the imports are **type-only** (`import type`): a template references a machine's *shape* via `InstanceOf<typeof ProductsMachine>`, never its runtime value. The route passes the real instances down.

Wire it into the page:

```astro title="routes/index.stator"
---
import ProductsMachine from '../machines/products.ts'
import CartMachine from '../machines/cart.ts'
import ProductList from '../templates/product-list.stator'

const [products, cart] = Stator.machines([ProductsMachine, CartMachine])
---
<main class="catalog">
  <h1>Goods for the desk and home</h1>
  <ProductList products={products} cart={cart} />
</main>
```

A capitalized tag (`<ProductList>`) invokes a component; lowercase tags are plain HTML.

## The cart page

Now the cart. Create `routes/cart.stator` — here's the **whole file**; we'll unpack the new pieces right after:

```astro title="routes/cart.stator"
---
import CartMachine from '../machines/cart.ts'

const [cart] = Stator.machines([CartMachine])
---
<main class="cart">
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
              <span read:text={`${item.quantity} ×`}></span>
              <span read:text={`$${item.unitPrice.toFixed(2)}`}></span>
            </li>
          ),
          { key: (i) => i.productId },
        )}
      </ul>
      <p class="cart-total">Total: ${read(cart, c => c.total.toFixed(2))}</p>
    </div>
  )}
</main>
```

That's the complete route. It uses two of Stator's three control-flow helpers — `when` and `each`. Let's look at each.

### when()

`when(condition, body)` renders a region only when the condition holds. It's a callback, not a `<When>` component — the body isn't evaluated unless the condition is true (so a hidden branch costs nothing). The cart page uses it twice, for the two mutually-exclusive states: one `when(isEmpty)` for the empty message, one `when(!isEmpty)` for the populated view.

### each()

`each(read(…), (row) => …, { key })` renders a live list. You saw it for the product grid, and here it renders the cart lines. Each row is a handle on its line, so `read:text` on a field keeps that one cell current: when you add events in the next step, a changed quantity patches its own row and no other. A line added or removed inserts or removes one row. The [live lists guide](/guides/keyed-lists/) has the rest.

### match()

The third helper, `match`, picks one of several branches by value rather than a true/false condition. Desksmith doesn't need it, but for example — if a machine tracked an order's status — it would read:

```astro
{match(read(order, o => o.status), {
  pending: () => <span class="pill">Pending</span>,
  shipped: () => <span class="pill">Shipped</span>,
  cancelled: () => <span class="pill">Cancelled</span>,
})}
```

So: `when` for one condition, `match` for many, `each` for lists.

## What you built · next

The catalog and cart both render from server state, and you've seen the three control-flow callbacks. They're still bare fragments, though — no document shell, no shared chrome. In [step 4](/tutorial/04-layouts/) we wrap them in a layout, then [step 5](/tutorial/05-handling-events/) makes them interactive.
