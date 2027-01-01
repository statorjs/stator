import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserAllowed, createActor, defineMachine, events } from '../src/engine/index.ts'
import { payload } from './helpers/payload.ts'

describe('engine: defineMachine + createActor', () => {
  it('runs inline actions with per-transition narrowing', () => {
    const M = defineMachine({
      name: 'Form',
      lifecycle: 'session',
      events: events({
        SET: browserAllowed(payload<{ field: 'name' | 'city'; value: string }>()),
        CLEAR: browserAllowed(),
      }),
      context: { name: '', city: '' },
      initial: 'editing',
      states: {
        editing: {
          on: {
            // ev is narrowed to the SET member — ev.field / ev.value are typed
            SET: (ctx, ev) => {
              ctx[ev.field] = ev.value
            },
            CLEAR: (ctx) => {
              ctx.name = ''
              ctx.city = ''
            },
          },
        },
      },
      selectors: {
        name: (ctx) => ctx.name,
        filled: (ctx) => ctx.name !== '' && ctx.city !== '',
      },
    })

    const a = createActor(M).start()
    a.send({ type: 'SET', field: 'name', value: 'Ada' })
    a.send({ type: 'SET', field: 'city', value: 'London' })

    assert.deepStrictEqual(a.getSnapshot().context, { name: 'Ada', city: 'London' })
    assert.equal(M.selectors.filled!(a.getSnapshot().context), true)

    a.send({ type: 'CLEAR' })
    assert.equal(M.selectors.filled!(a.getSnapshot().context), false)
  })

  it('honors guards and state transitions (checkout-shaped)', () => {
    const Checkout = defineMachine({
      name: 'Checkout',
      lifecycle: 'session',
      events: events({
        SET_FIELD: browserAllowed(payload<{ field: 'name' | 'card'; value: string }>()),
        SUBMIT_SHIPPING: browserAllowed(),
        SUBMIT_PAYMENT: browserAllowed(),
      }),
      context: { name: '', card: '' },
      initial: 'shipping',
      states: {
        shipping: {
          on: {
            SET_FIELD: (ctx, ev) => {
              ctx[ev.field] = ev.value
            },
            SUBMIT_SHIPPING: {
              to: 'payment',
              when: (ctx) => ctx.name.trim() !== '',
            },
          },
        },
        payment: {
          on: {
            SET_FIELD: (ctx, ev) => {
              ctx[ev.field] = ev.value
            },
            SUBMIT_PAYMENT: {
              to: 'complete',
              when: (ctx) => /^\d{4}$/.test(ctx.card),
            },
          },
        },
        complete: {},
      },
    })

    const a = createActor(Checkout).start()

    // Guard blocks: no name yet.
    a.send({ type: 'SUBMIT_SHIPPING' })
    assert.deepStrictEqual(a.getSnapshot().value, ['shipping'])

    a.send({ type: 'SET_FIELD', field: 'name', value: 'Ada' })
    a.send({ type: 'SUBMIT_SHIPPING' })
    assert.deepStrictEqual(a.getSnapshot().value, ['payment'])

    // Guard blocks: card not 4 digits.
    a.send({ type: 'SUBMIT_PAYMENT' })
    assert.deepStrictEqual(a.getSnapshot().value, ['payment'])

    a.send({ type: 'SET_FIELD', field: 'card', value: '4242' })
    a.send({ type: 'SUBMIT_PAYMENT' })
    assert.deepStrictEqual(a.getSnapshot().value, ['complete'])
  })

  it('picks the first matching candidate in a guarded transition array', () => {
    const Cart = defineMachine({
      name: 'Cart',
      lifecycle: 'session',
      events: events({ ADD: browserAllowed(payload<{ id: string }>()) }),
      emits: { ITEM_ADDED: null, QTY_CHANGED: null },
      context: { items: [] as Array<{ id: string; qty: number }> },
      initial: 'idle',
      states: {
        idle: {
          on: {
            ADD: [
              // first-time add → ITEM_ADDED; repeat → QTY_CHANGED
              {
                when: (ctx, ev) => !ctx.items.some((i) => i.id === ev.id),
                do: (ctx, ev) => {
                  ctx.items.push({ id: ev.id, qty: 1 })
                },
                emit: 'ITEM_ADDED',
              },
              {
                do: (ctx, ev) => {
                  const it = ctx.items.find((i) => i.id === ev.id)!
                  it.qty += 1
                },
                emit: 'QTY_CHANGED',
              },
            ],
          },
        },
      },
    })

    const a = createActor(Cart).start()
    const emits: string[] = []
    a.on('ITEM_ADDED', () => emits.push('ITEM_ADDED'))
    a.on('QTY_CHANGED', () => emits.push('QTY_CHANGED'))

    a.send({ type: 'ADD', id: 'p1' }) // new → ITEM_ADDED
    a.send({ type: 'ADD', id: 'p1' }) // repeat → QTY_CHANGED
    a.send({ type: 'ADD', id: 'p2' }) // new → ITEM_ADDED

    assert.deepStrictEqual(a.getSnapshot().context.items, [
      { id: 'p1', qty: 2 },
      { id: 'p2', qty: 1 },
    ])
    assert.deepStrictEqual(emits, ['ITEM_ADDED', 'QTY_CHANGED', 'ITEM_ADDED'])
  })

  it('fires declared emits with post-mutation payloads to on() listeners', () => {
    const Cart = defineMachine({
      name: 'Cart',
      lifecycle: 'session',
      events: events({ ADD: browserAllowed(payload<{ item: string }>()) }),
      emits: {
        ITEM_ADDED: { payload: (ctx) => ({ count: ctx.items.length }) },
      },
      context: { items: [] as string[] },
      initial: 'idle',
      states: {
        idle: {
          on: {
            ADD: {
              do: (ctx, ev) => {
                ctx.items.push(ev.item)
              },
              emit: 'ITEM_ADDED',
            },
          },
        },
      },
    })

    const a = createActor(Cart).start()
    const seen: any[] = []
    a.on('ITEM_ADDED', (e) => seen.push(e))

    a.send({ type: 'ADD', item: 'pen' })
    a.send({ type: 'ADD', item: 'pad' })

    // Payload reflects post-mutation context (count after push).
    assert.deepStrictEqual(seen, [
      { type: 'ITEM_ADDED', count: 1 },
      { type: 'ITEM_ADDED', count: 2 },
    ])
  })

  it('does not mutate the def context across actors (clone isolation)', () => {
    const M = defineMachine({
      name: 'Counter',
      lifecycle: 'session',
      events: events({ INC: browserAllowed() }),
      context: { n: 0 },
      initial: 'go',
      states: {
        go: {
          on: {
            INC: (ctx) => {
              ctx.n += 1
            },
          },
        },
      },
    })

    const a = createActor(M).start()
    a.send({ type: 'INC' })
    a.send({ type: 'INC' })

    const b = createActor(M).start() // fresh actor, untouched initial context
    assert.equal(a.getSnapshot().context.n, 2)
    assert.equal(b.getSnapshot().context.n, 0)
    assert.equal(M.context.n, 0)
  })

  it('round-trips through a persisted snapshot (hydration)', () => {
    const M = defineMachine({
      name: 'Counter',
      lifecycle: 'session',
      events: events({ INC: browserAllowed() }),
      context: { n: 0 },
      initial: 'go',
      states: {
        go: {
          on: {
            INC: (ctx) => {
              ctx.n += 1
            },
          },
        },
      },
    })

    const a = createActor(M).start()
    a.send({ type: 'INC' })
    a.send({ type: 'INC' })
    a.send({ type: 'INC' })
    const persisted = a.getPersistedSnapshot()

    // Re-hydrate a new actor (server: from Store; client: from seed).
    const b = createActor(M, { snapshot: persisted }).start()
    assert.equal(b.getSnapshot().context.n, 3)
    assert.deepStrictEqual(b.getSnapshot().value, ['go'])
  })

  it('types helpers.peers from the inferred peers tuple (selectors preserved), and resolves through the injected resolver', () => {
    type Product = { id: string; price: number }

    const Products = defineMachine({
      name: 'ProductsMachine',
      lifecycle: 'shared',
      access: () => true,
      context: { items: [{ id: 'p1', price: 12 }] as Product[] },
      initial: 'ready',
      states: { ready: {} },
      selectors: {
        byId:
          (ctx) =>
          (id: string): Product | undefined =>
            ctx.items.find((p) => p.id === id),
      },
    })

    const Cart = defineMachine({
      name: 'CartMachine',
      lifecycle: 'session',
      peers: [Products],
      events: events({ ADD: browserAllowed(payload<{ productId: string }>()) }),
      context: { lines: [] as Array<{ id: string; price: number }> },
      initial: 'idle',
      states: {
        idle: {
          on: {
            ADD: (ctx, ev, { peers }) => {
              // peers.ProductsMachine is typed; byId(id) returns Product|undefined.
              const p = peers.ProductsMachine.byId(ev.productId)
              if (p) ctx.lines.push({ id: p.id, price: p.price })

              // @ts-expect-error — unknown read machine is a compile error
              peers.NopeMachine
            },
          },
        },
      },
    })

    // Runtime proof: wire the read resolver the way the server glue will.
    const productsActor = createActor(Products).start()
    const cart = createActor(Cart, {
      resolveHelpers: () => ({
        peers: {
          ProductsMachine: {
            byId: (id: string) =>
              productsActor.getSnapshot().context.items.find((p: Product) => p.id === id),
          },
        },
      }),
    }).start()

    cart.send({ type: 'ADD', productId: 'p1' })
    assert.deepStrictEqual(cart.getSnapshot().context.lines, [{ id: 'p1', price: 12 }])
  })

  it('tags capabilities: reads-free is portable, reads make it server-pinned', () => {
    const Products = defineMachine({
      name: 'Products',
      lifecycle: 'shared',
      access: () => true,
      context: { items: [] as string[] },
      initial: 'ready',
      states: { ready: {} },
    })
    const Cart = defineMachine({
      name: 'Cart',
      lifecycle: 'session',
      peers: [Products],
      context: { lines: [] as string[] },
      initial: 'idle',
      states: { idle: {} },
    })

    assert.equal(Products.capabilities.serverPinned, false) // reads-free → portable
    assert.equal(Cart.capabilities.serverPinned, true)
    assert.ok(Cart.capabilities.reasons[0])
    assert.ok(Cart.capabilities.reasons[0]!.includes('Products'))
  })
})
