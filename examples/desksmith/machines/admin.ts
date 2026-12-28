import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import { activeConnectionCount } from '@statorjs/stator/server'
import CartMachine, { type CartItem } from './cart.ts'

export type SessionRow = SessionCartSnapshot & { sid: string }

type SessionCartSnapshot = {
  items: CartItem[]
  itemCount: number
  total: number
  lastUpdate: number
}

type AdminContext = {
  // Denormalized per-session cart state. Keyed by sourceSessionId — the
  // framework injects this on cross-lifecycle dispatches automatically.
  sessions: Record<string, SessionCartSnapshot>
  /** Process metrics, sampled when a cart last changed. */
  metrics: RuntimeMetrics
}

type RuntimeMetrics = ReturnType<typeof sampleMetrics>

/** Reads live process state, so it runs in actions, never in a selector. */
function sampleMetrics() {
  const m = process.memoryUsage()
  const mb = (bytes: number) => +(bytes / 1024 / 1024).toFixed(2)
  return {
    heapUsedMB: mb(m.heapUsed),
    heapTotalMB: mb(m.heapTotal),
    rssMB: mb(m.rss),
    externalMB: mb(m.external),
    activeConnections: activeConnectionCount(),
    uptimeSeconds: Math.round(process.uptime()),
  }
}

export default defineMachine({
  name: 'AdminMachine',
  lifecycle: 'shared',
  // The demo's admin page is open to every visitor.
  access: () => true,
  // Delivered by the subscriptions below, never sent by a browser.
  events: events({
    SESSION_CART_CHANGED: serverOnly<{
      items: CartItem[]
      itemCount: number
      total: number
      sourceSessionId: string
    }>(),
  }),

  subscribes: [
    // Every cart-mutating event delivers a fresh snapshot here, with
    // sourceSessionId injected by the framework (cross-lifecycle). All four
    // dispatch to the same updater, which replaces the session's snapshot.
    {
      from: CartMachine,
      event: 'ITEM_ADDED',
      dispatch: 'SESSION_CART_CHANGED',
    },
    {
      from: CartMachine,
      event: 'ITEM_REMOVED',
      dispatch: 'SESSION_CART_CHANGED',
    },
    {
      from: CartMachine,
      event: 'ITEM_QUANTITY_CHANGED',
      dispatch: 'SESSION_CART_CHANGED',
    },
    {
      from: CartMachine,
      event: 'CART_CLEARED',
      dispatch: 'SESSION_CART_CHANGED',
    },
  ],

  context: { sessions: {}, metrics: sampleMetrics() } as AdminContext,

  initial: 'ready',
  states: {
    ready: {
      on: {
        // ev: { items, itemCount, total, sourceSessionId } — payload merged
        // from CartMachine's emit + framework-injected sourceSessionId.
        SESSION_CART_CHANGED: (ctx, ev) => {
          const sid = ev.sourceSessionId
          if (ev.items.length === 0) {
            delete ctx.sessions[sid]
          } else {
            ctx.sessions[sid] = {
              items: ev.items,
              itemCount: ev.itemCount,
              total: ev.total,
              lastUpdate: Date.now(),
            }
          }
          ctx.metrics = sampleMetrics()
        },
      },
    },
  },

  selectors: {
    sessions: (ctx) => ctx.sessions,
    sessionList: (ctx): SessionRow[] =>
      Object.entries(ctx.sessions)
        .map(([sid, snap]) => ({ sid, ...snap }))
        .sort((a, b) => b.lastUpdate - a.lastUpdate),
    activeCartCount: (ctx) => Object.keys(ctx.sessions).length,
    totalItemsInCarts: (ctx) => Object.values(ctx.sessions).reduce((s, c) => s + c.itemCount, 0),
    totalValueInCarts: (ctx) => Object.values(ctx.sessions).reduce((s, c) => s + c.total, 0),
    // Per-product aggregate: how many of each productId are currently
    // sitting in someone's cart, server-wide.
    countByProduct: (ctx) => {
      const counts: Record<string, number> = {}
      for (const session of Object.values(ctx.sessions)) {
        for (const item of session.items) {
          counts[item.productId] = (counts[item.productId] ?? 0) + item.quantity
        }
      }
      return counts
    },

    // Same aggregate as `countByProduct`, but shaped for direct rendering:
    // only productIds with at least one unit currently in some cart, sorted
    // by total count desc. Lets the admin dashboard render an N-row list
    // that grows/shrinks with real activity instead of showing every
    // product permanently with mostly-zero counts.
    inCartProducts: (ctx) => {
      const counts: Record<string, number> = {}
      for (const session of Object.values(ctx.sessions)) {
        for (const item of session.items) {
          counts[item.productId] = (counts[item.productId] ?? 0) + item.quantity
        }
      }
      return Object.entries(counts)
        .map(([productId, count]) => ({ productId, count }))
        .sort((a, b) => b.count - a.count)
    },

    runtimeMetrics: (ctx) => ctx.metrics,
  },
})
