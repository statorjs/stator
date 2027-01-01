import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import { LOW_WATER, REFILL_LEVEL, RESTOCK_ETA_MS, seedStock } from '../lib/stock.ts'

// Orders and restock requests are sent by flows (`flows/orders.ts`), and the
// rest are this machine's own effect and timer. No browser sends any of them, so each
// is `serverOnly`: typed, with no validator to run.
type Items = Array<{ sku: string; qty: number }>

const InventoryEvents = events({
  RESERVE: serverOnly<{ items: Items }>(),
  RELEASE: serverOnly<{ items: Items }>(),
  RESTOCK_ORDERED: serverOnly<{ sku: string }>(),
  RESTOCK_ARRIVED: serverOnly<{ skus: string[] }>(),
  TIDE_RESET: serverOnly(),
})
// Named so an effect's return type can say it.
type InventoryEvent = typeof InventoryEvents

/** The items there is not enough of, by SKU. */
const shortOf = (stock: Record<string, number>, items: Items): string[] =>
  items.filter((item) => item.qty > (stock[item.sku] ?? 0)).map((item) => item.sku)

/**
 * Shared, persisted stock — one instance for every session, hydrated from
 * the SharedStore across restarts. The count is this machine's to give: a
 * cart asks for its items to be held, and the guard on `RESERVE` decides.
 * Replenishment is this machine's own restock effect (the supplier
 * simulation).
 *
 * The stock lives here, in a persisted machine, because this is a demo that
 * is reset every night. A shop that must not lose its stock keeps it in a
 * table. See the README.
 */
export default defineMachine({
  name: 'InventoryMachine',
  lifecycle: 'shared',
  // Stock is shown on every product page.
  access: () => true,
  persist: true,
  events: InventoryEvents,
  emits: {
    reserved: null,
    reserveRefused: {
      payload: (ctx, ev: { items: Items }) => ({ short: shortOf(ctx.stock, ev.items) }),
    },
  },
  context: { stock: seedStock(), pending: [] as string[] },
  initial: 'tracking',
  states: {
    tracking: {
      on: {
        // A cart asks for its items to be held before it charges. This
        // guard is the decision: the stock is this machine's, and two carts
        // after the last one are answered here, one after the other. What a
        // cart read of the stock a moment ago decides nothing.
        RESERVE: [
          {
            when: (ctx, ev) => shortOf(ctx.stock, ev.items).length === 0,
            do: (ctx, ev) => {
              for (const item of ev.items) ctx.stock[item.sku]! -= item.qty
            },
            emit: 'reserved',
            // The supplier sim: anything at/below low water gets a restock
            // order with a delivery delay. Refill SETS the level, so racing
            // chains converge harmlessly.
            effect: async (ctx, _ev, _meta): Promise<InventoryEvent | null> => {
              const lows = Object.keys(ctx.stock).filter((sku) => ctx.stock[sku]! <= LOW_WATER)
              if (lows.length === 0) return null
              await new Promise((r) => setTimeout(r, RESTOCK_ETA_MS))
              return { type: 'RESTOCK_ARRIVED', skus: lows }
            },
          },
          // Not enough of something. Nothing is held, and the cart is told what.
          { emit: 'reserveRefused' },
        ],
        // A charge was declined, so what was held for it goes back.
        RELEASE: {
          do: (ctx, ev) => {
            for (const item of ev.items) {
              if (ctx.stock[item.sku] !== undefined) ctx.stock[item.sku]! += item.qty
            }
          },
        },
        RESTOCK_ORDERED: {
          // Idempotent while in flight: a second click is guard-dropped.
          when: (ctx, ev) => !ctx.pending.includes(ev.sku),
          do: (ctx, ev) => {
            ctx.pending.push(ev.sku)
          },
          // The admin-triggered supplier order: same ETA, same converging
          // refill as the automatic low-water path.
          effect: async (_ctx, ev, _meta): Promise<InventoryEvent | null> => {
            await new Promise((r) => setTimeout(r, RESTOCK_ETA_MS))
            return { type: 'RESTOCK_ARRIVED', skus: [ev.sku] }
          },
        },
        RESTOCK_ARRIVED: {
          do: (ctx, ev) => {
            for (const sku of ev.skus) {
              ctx.stock[sku] = Math.max(ctx.stock[sku] ?? 0, REFILL_LEVEL)
              const i = ctx.pending.indexOf(sku)
              if (i !== -1) ctx.pending.splice(i, 1)
            }
          },
        },
        // The tide comes in: the public demo resets to seed state nightly
        // (see start.ts), undoing drift and vandalism alike.
        TIDE_RESET: {
          do: (ctx) => {
            ctx.stock = seedStock()
            ctx.pending.length = 0
          },
        },
      },
    },
  },
  selectors: {
    stock: (ctx) => ctx.stock,
    lowSkus: (ctx) => Object.keys(ctx.stock).filter((sku) => ctx.stock[sku]! <= LOW_WATER),
    isPending: (ctx) => (sku: string) => ctx.pending.includes(sku),
  },
})
