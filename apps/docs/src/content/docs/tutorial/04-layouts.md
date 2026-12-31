---
title: 4. Layouts and styling
description: "Wrap pages in a layout that provides the HTML document and a shared header through <children>, and style components with scoped and global CSS."
sidebar:
  order: 4
---

So far each route renders a bare `<main>` fragment. A page needs a full HTML document, with `<!doctype html>`, `<head>` and `<body>`, and you do not want to repeat that or a shared header in every route. A **layout** is a component that provides the document and places your page inside it. In this step you build the layout, then style the whole app.

## Why a document shell

Every page needs a full document for two reasons:

- The browser needs `<head>` (title, styles) and `<body>` to render properly.
- Stator injects its client runtime into the document's `<body>`. That is the script that turns `on:click` into a round trip to the server. A bare fragment has no `<body>`, so events would not work. You do not add the runtime yourself, but the framework needs a document to put it in.

## The base layout

A layout is a `.stator` component. Create `templates/base-layout.stator`. It is the document shell, with a stylesheet link and two **slots** for content:

```astro title="templates/base-layout.stator"
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Desksmith</title>
    <link rel="stylesheet" href="/static/app.css" />
  </head>
  <body>
    <header class="site-header">
      <children name="header" />
    </header>
    <main>
      <children />
    </main>
  </body>
</html>
```

`<children />` marks where content goes. There are two kinds:

- `<children />` is the **default** slot, for the page body.
- `<children name="header" />` is a **named** slot, for content the caller marks with `child="header"`.

The compiler does this composition. It is not the browser's `<slot>` element, and there is no shadow DOM.

## Global styles

Some CSS belongs to the whole app: the color palette, a font, a CSS reset, and the dark theme that the theme toggle in step 6 switches on. That goes in a plain stylesheet, not scoped to any one component. Create `static/app.css`:

```css title="static/app.css"
:root {
  --bg: #faf9f7;
  --surface: #ffffff;
  --text: #1f1d1a;
  --muted: #6b6155;
  --border: #e6e2da;
  --accent: #2c5e3f;
}

[data-theme='dark'] {
  --bg: #16140f;
  --surface: #211e18;
  --text: #ece8df;
  --muted: #a39c8c;
  --border: #322e26;
  --accent: #6db98c;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  font-family: system-ui, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}

main { max-width: 60rem; margin: 0 auto; padding: 2rem 1rem; }
a { color: var(--accent); }
h1 { font-size: 1.6rem; }
```

The `[data-theme='dark']` block redefines the same variables, so setting `data-theme` on `<html>` (step 6) swaps the whole palette. Files under `static/` are served as they are, and `base-layout` links this one with `<link rel="stylesheet" href="/static/app.css" />`.

## The customer layout

The second layout fills the header once, with the shop's name and a live cart count. It passes the page through, and it carries its own scoped styles. Create `templates/customer-layout.stator`:

```astro title="templates/customer-layout.stator"
---
import type { InstanceOf } from '@statorjs/stator/template'
import type CartMachine from '../machines/cart.ts'
import BaseLayout from './base-layout.stator'

const { cart } = Stator.props<{ cart: InstanceOf<typeof CartMachine> }>()
---
<BaseLayout>
  <div child="header" class="brand-bar">
    <a href="/" class="brand">Desksmith</a>
    <a href="/cart">Cart ({read(cart, c => c.itemCount)})</a>
  </div>
  <children />
</BaseLayout>

<style>
  .brand-bar {
    display: flex;
    align-items: center;
    gap: 1rem;
    max-width: 60rem;
    margin: 0 auto;
    padding: 1rem;
    border-bottom: 1px solid var(--border);
  }
  .brand { font-weight: 600; margin-right: auto; }
</style>
```

Two things compose here:

- The `<div child="header">` fills `BaseLayout`'s `<children name="header" />`. `child="x"` targets the `<children>` named `x`.
- `<children />` inside `<BaseLayout>` forwards this layout's page content into BaseLayout's default `<children>`.

The `<style>` block is **scoped to this component**. Stator hashes the block and rewrites its selectors so `.brand-bar` matches only elements this file renders. It cannot leak into other components, and a `.brand-bar` in another component is not affected. Rules for the whole app (the reset, the theme tokens) stay in the linked `app.css`, and rules for one component live in its scoped `<style>`. Scoped CSS still reads the global tokens, such as `var(--border)`. See [Scoped styles](/guides/scoped-styles/) for the details.

## Style the catalog

Give the product grid from step 3 a scoped `<style>` as well. Add this to the bottom of `templates/product-list.stator`:

```astro title="templates/product-list.stator" side="none"
<style>
  .product-grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
    gap: 1rem;
  }
  .product-card {
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 1rem;
  }
  .product-card h3 { margin: 0 0 0.25rem; font-size: 1rem; }
  .price { color: var(--muted); }
</style>
```

The cards use `var(--surface)` and inherit `var(--text)`, so they follow the theme into dark mode.

## Wrap the pages

Update the routes to render through the layout. Start with `routes/index.stator`:

```astro title="routes/index.stator"
---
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

Do the same for `routes/cart.stator`: import `CustomerLayout` and wrap the page's contents in `<CustomerLayout cart={cart}>`. The layout already renders the page's `<main>`, so take out any `<main>` the cart page wrote for itself. Both pages render a full, styled document with the shared header.

## What you built · next

You have a reusable layout: a document shell and a customer header with a live cart count, composed with default and named `<children>`. You also have a global `app.css` for the theme tokens and the dark palette, and scoped `<style>` blocks for components. Desksmith looks like a shop. In [step 5](/tutorial/05-handling-events/) you make "Add to cart" work.
