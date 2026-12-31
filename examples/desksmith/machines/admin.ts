import { defineMachine, events, type SessionRef, serverOnly } from '@statorjs/stator/machine'
import { activeConnectionCount } from '@statorjs/stator/server'
import type { CartItem } from './cart.ts'

export type SessionRow = SessionCartSnapshot & { sid: string }

type SessionCartSnapshot = {
  items: CartItem[]
  itemCount: number
  total: number
  lastUpdate: number
}

type AdminContext = {
  // Each session's cart as it last was, by the session's reference.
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
  // Sent by a flow for every cart that changes, never by a browser.
  events: events({
    SESSION_CART_CHANGED: serverOnly<{
      items: CartItem[]
      itemCount: number
      total: number
      session: SessionRef
    }>(),
  }),

  context: { sessions: {}, metrics: sampleMetrics() } as AdminContext,

  initial: 'ready',
  states: {
    ready: {
      on: {
        SESSION_CART_CHANGED: (ctx, ev) => {
          const sid = ev.session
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
