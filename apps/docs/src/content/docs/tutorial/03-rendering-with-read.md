---
title: 3. Rendering with read()
description: "Render the catalog and cart from server state with read(), when, each, and match."
sidebar:
  order: 3
---

In this step you put the machines on screen. A `.stator` file is a component rendered on the server, and a route is a `.stator` file in `routes/`.

## The .stator file

A `.stator` file has up to four regions. A page needs two: the **frontmatter** (between `---` fences) for imports and machines, and the **body** for markup. Create `routes/index.stator`:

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

`Stator.machines([ProductsMachine, CartMachine])` is how a route gets live machine instances. It returns them in the order you asked for. A reusable component in `templates/` receives machines as props through `Stator.props<...>()`, which you use below.

That makes three ways to read machine state: the route's `Stator.machines`, the template's `read()` below, and the machine option `peers:` from step 2. They are separate mechanisms that resemble each other. The [read family table](/concepts/reactivity-and-reads/#four-altitudes-the-read-family) puts them side by side.

## read(machine, selector)

`read(machine, selector)` is how a page shows machine state. It runs the selector and registers a **binding** on the surrounding node:

```astro
<p>Cart: {read(cart, c => c.itemCount)} items</p>
```

The count in that `<p>` is bound to the cart's `itemCount`. When the cart changes, the server recomputes this binding and patches this one slot. A bare `{expr}` without `read()` renders once and never updates. That is right for a constant or a prop, and `stator check` refuses it for a machine's state, so a value that should be live cannot be left behind by accident.

Next, render the catalog. The product grid goes in a reusable component that takes the machines as props. Create `templates/product-list.stator`:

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

The imports are type-only (`import type`). A template refers to a machine's shape through `InstanceOf<typeof ProductsMachine>` and never to its runtime value. The route passes the real instances down.

Use the component in the page:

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

A capitalized tag (`<ProductList>`) renders a component. Lowercase tags are plain HTML.

## The cart page

Next comes the cart. Create `routes/cart.stator`. This is the whole file, and the new pieces are explained after it:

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

The route uses two of Stator's three control-flow helpers, `when` and `each`.

### when()

`when(condition, body)` renders a region only when the condition holds. It is a callback, not a `<When>` component. The body is not evaluated unless the condition is true, so a hidden branch costs nothing. The cart page uses it twice, for two states that exclude each other: one `when(isEmpty)` for the empty message, and one `when(!isEmpty)` for the cart's lines.

### each()

`each(read(…), (row) => …, { key })` renders a live list. You saw it for the product grid, and here it renders the cart lines. Each row is a handle on its line, so `read:text` on a field keeps that one cell current: when you add events in the next step, a changed quantity patches its own row and no other. A line added or removed inserts or removes one row. The [live lists guide](/guides/keyed-lists/) has the rest.

### match()

The third helper, `match`, picks one of several branches by value. The catalog and cart do not need it. If a machine tracked an order's status, it would read:

```astro
{match(read(order, o => o.status), {
  pending: () => <span class="pill">Pending</span>,
  shipped: () => <span class="pill">Shipped</span>,
  cancelled: () => <span class="pill">Cancelled</span>,
})}
```

Use `when` for one condition, `match` for many, and `each` for lists.

## What you built · next

The catalog and the cart both render from server state, and you have seen the three control-flow helpers. The pages are still bare fragments, with no document around them and no shared header. In [step 4](/tutorial/04-layouts/) you wrap them in a layout, and in [step 5](/tutorial/05-handling-events/) you make them interactive.
