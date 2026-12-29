---
title: 2. Your first machine
description: "Define the Products and Cart machines: context, events, transitions, and selectors."
sidebar:
  order: 2
---

Desksmith has two pieces of state: the **catalog** (the same for everyone, set once) and the **cart** (one per visitor). Each is a machine.

## defineMachine, the unit of state

A machine is defined with `defineMachine` and lives in its own file under `machines/`. Start with the catalog — `machines/products.ts`:

```ts title="machines/products.ts"
import { defineMachine } from '@statorjs/stator/machine'

export type Category = 'stationery' | 'office' | 'lifestyle'

export type Product = {
  id: string
  name: string
  price: number
  category: Category
}

const SEED_PRODUCTS: Product[] = [
  { id: 'p1', name: 'Pocket Notebook', price: 12.0, category: 'stationery' },
  { id: 'p2', name: 'Fountain Pen', price: 28.0, category: 'stationery' },
  { id: 'p5', name: 'Desk Lamp', price: 45.0, category: 'office' },
  { id: 'p9', name: 'Ceramic Mug', price: 14.0, category: 'lifestyle' },
]

export default defineMachine({
  name: 'ProductsMachine',
  lifecycle: 'shared',
  access: () => true,

  context: { products: SEED_PRODUCTS },
  initial: 'ready',
  states: { ready: {} },

  selectors: {
    all: (ctx) => ctx.products,
    byId: (ctx) => (id: string) => ctx.products.find((p) => p.id === id),
    byCategory: (ctx) => (cat: Category) =>
      ctx.products.filter((p) => p.category === cat),
  },
})
```

### Shared vs session lifetime

`lifecycle: 'shared'` means **one instance for the whole server**, which suits a catalog that is the same for every visitor. A shared machine says who may reach it from a browser, and `access: () => true` says anyone may. Without that line no page could show it. The cart, by contrast, is `lifecycle: 'session'`: each visitor gets their own, and nobody else reaches it.

More on the rule in [Shared machines](/guides/shared-machines/#who-may-reach-it-access).

A tiny fixed catalog is fine in a machine for this tutorial. A real catalog belongs in storage and is read where it is needed, because a machine's whole context is cloned on every transition. See [Where data lives](/recipes/where-data-lives/).

## Context & initial state

`context` is the machine's data. `initial` names the starting state, and `states` declares the state graph. The catalog never changes, so it has a single `ready` state with no transitions — it just holds data and exposes selectors.

## Events & transitions

The cart is where things happen. Create `machines/cart.ts`:

```ts title="machines/cart.ts"
import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import ProductsMachine from './products.ts'

type CartItem = { productId: string; quantity: number; unitPrice: number }
type CartContext = { items: CartItem[] }

const ByProduct = v.object({ productId: v.string() })

export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: events({
    ADD_ITEM: ByProduct,
    INCREMENT: ByProduct,
    DECREMENT: ByProduct,
    REMOVE_ITEM: ByProduct,
    CLEAR: null,
  }),
  peers: [ProductsMachine],

  context: { items: [] } as CartContext,
  initial: 'idle',
  states: {
    idle: {
      on: {
        ADD_ITEM: [
          {
            when: (ctx, ev) => !ctx.items.some((i) => i.productId === ev.productId),
            do: (ctx, ev, { peers }) => {
              const product = peers.ProductsMachine.byId(ev.productId)
              if (product) {
                ctx.items.push({ productId: ev.productId, quantity: 1, unitPrice: product.price })
              }
            },
          },
          {
            do: (ctx, ev) => {
              const existing = ctx.items.find((i) => i.productId === ev.productId)
              if (existing) existing.quantity += 1
            },
          },
        ],
        INCREMENT: {
          do: (ctx, ev) => {
            const it = ctx.items.find((i) => i.productId === ev.productId)
            if (it) it.quantity += 1
          },
        },
        DECREMENT: {
          do: (ctx, ev) => {
            const it = ctx.items.find((i) => i.productId === ev.productId)
            if (it && it.quantity > 1) it.quantity -= 1
          },
        },
        REMOVE_ITEM: {
          do: (ctx, ev) => { ctx.items = ctx.items.filter((i) => i.productId !== ev.productId) },
        },
        CLEAR: { do: (ctx) => { ctx.items = [] } },
      },
    },
  },

  selectors: {
    items: (ctx) => ctx.items,
    itemCount: (ctx) => ctx.items.reduce((s, i) => s + i.quantity, 0),
    total: (ctx) => ctx.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0),
    contains: (ctx) => (productId: string) =>
      ctx.items.some((i) => i.productId === productId),
    isEmpty: (ctx) => ctx.items.length === 0,
  },
})
```

A few things are doing real work here:

- **`events({ … })`** declares the cart's events, keyed by type. An entry is the schema of the event's payload, or `null` for an event with none. Every `send` and every transition is type-checked against the map, and when an event arrives from a browser the server checks its payload against the schema before any handler runs. The schemas here are [Valibot](https://valibot.dev)'s; Stator takes any [Standard Schema](https://standardschema.dev) validator and ships none, so add it to the app: `pnpm add valibot`.
- **`do(ctx, ev)`** mutates a draft of the context. You write plain mutations; the engine clones and commits.
- **Guarded branches.** `ADD_ITEM` is an array of candidates; the first whose `when` passes wins. A first-time add pushes a new line; a repeat add bumps the quantity.
- **`peers: [ProductsMachine]`** lets the cart pull the catalog. Inside `do`, `peers.ProductsMachine.byId(...)` resolves the product so the cart can capture its price.

## Selectors

`selectors` are pure derived views over `context` — they're the surface templates will read. `itemCount` and `total` aggregate; `contains` and `isEmpty` answer questions. A selector that takes an argument (like `contains`) returns a function.

## Discovery

Both files live in `machines/`, so they're registered automatically when the server boots. You never add them to a central registry — the only place you import a machine is where you actually use it (a route's frontmatter, or another machine's `peers`).

## What you built · next

Two machines: a shared catalog and a per-session cart. They hold state but nothing renders yet. In [step 3](/tutorial/03-rendering-with-read/) we put them on screen with `read()`.
