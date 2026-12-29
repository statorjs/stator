/**
 * Spike: what an instance of a keyed machine would cost, measured on the
 * code that exists. Run one variant per process so the heap numbers are
 * clean:
 *
 *   node --expose-gc --max-old-space-size=8192 --import @statorjs/stator/register \
 *     scripts/spike-keyed-machines.ts <variant> <count>
 *
 * Variants:
 *   stored   a session machine per key: a snapshot in the store, rebuilt for
 *            each event. A distinct session id stands in for each key.
 *   timer    `stored`, where the state each instance rests in has an `after`.
 *   actor    a live actor per key, kept in memory.
 *   map      one machine holding every record in a context map (the
 *            collections-of-workflows recipe).
 */
import { createActor, defineMachine, events, serverOnly } from '../src/engine/index.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { withSessionLock } from '../src/server/session-lock.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'

type Flow = { account: string; due: string[]; reason: string; attempts: number; updatedAt: number }
const fresh = (account: string): Flow => ({
  account,
  due: [],
  reason: '',
  attempts: 0,
  updatedAt: 0,
})

const FlowEvents = events({
  START: serverOnly<{ account: string }>(),
  DETAILS_DUE: serverOnly<{ fields: string[] }>(),
  APPROVED: serverOnly<Record<never, never>>(),
})

const flow = (name: string, restsWithTimer: boolean) =>
  defineMachine({
    name,
    lifecycle: 'session',
    events: FlowEvents,
    context: fresh(''),
    initial: 'notStarted',
    states: {
      notStarted: {
        on: {
          START: {
            to: 'pending',
            do: (ctx, ev) => {
              ctx.account = ev.account
              ctx.updatedAt = Date.now()
            },
          },
        },
      },
      pending: {
        ...(restsWithTimer
          ? { after: [{ delay: 86_400_000, send: { type: 'APPROVED' as const } }] }
          : {}),
        on: {
          DETAILS_DUE: {
            to: 'pending',
            do: (ctx, ev) => {
              ctx.due = ev.fields
              ctx.attempts += 1
              ctx.updatedAt = Date.now()
            },
          },
          APPROVED: { to: 'approved' },
        },
      },
      approved: {},
    },
  })

const MapEvents = events({
  START: serverOnly<{ account: string }>(),
  DETAILS_DUE: serverOnly<{ account: string; fields: string[] }>(),
})
const MapMachine = defineMachine({
  name: 'FlowMap',
  lifecycle: 'shared',
  events: MapEvents,
  context: { flows: {} as Record<string, Flow & { phase: string }> },
  initial: 'open',
  states: { open: {} },
  on: {
    START: (ctx, ev) => {
      ctx.flows[ev.account] = { ...fresh(ev.account), phase: 'pending', updatedAt: Date.now() }
    },
    DETAILS_DUE: (ctx, ev) => {
      const f = ctx.flows[ev.account]
      if (!f) return
      f.due = ev.fields
      f.attempts += 1
      f.updatedAt = Date.now()
    },
  },
})

const [variant = 'stored', countArg = '10000'] = process.argv.slice(2)
const count = Number(countArg)
const key = (i: number) => `acct_${i.toString(36).padStart(8, '0')}`
const heap = () => {
  globalThis.gc?.()
  globalThis.gc?.()
  return process.memoryUsage().heapUsed
}
const EVENTS = 20_000
const due = { type: 'DETAILS_DUE' as const, fields: ['tax_id', 'bank_account'] }
const report = (row: Record<string, unknown>) =>
  console.log(JSON.stringify({ variant, count, ...row }))

const before = heap()
let t = performance.now()

if (variant === 'stored' || variant === 'timer') {
  const def = flow('BillingSetup', variant === 'timer')
  const persistence = new InMemoryStore()
  const store = new MachineStore([def], persistence)
  const send = (k: string, event: { type: string; [x: string]: unknown }) =>
    withSessionLock(k, async () => {
      const runtime = new SessionRuntime(k, store)
      try {
        await runtime.loadGraph([def])
        const { touched } = runtime.dispatchEvent(def.name, event, { system: true })
        await runtime.persistTouched(touched)
      } finally {
        runtime.dispose()
      }
    })
  for (let i = 0; i < count; i++) await send(key(i), { type: 'START', account: key(i) })
  const createMs = performance.now() - t
  const after = heap()
  t = performance.now()
  for (let i = 0; i < EVENTS; i++) await send(key((i * 7919) % count), due)
  const eventUs = ((performance.now() - t) / EVENTS) * 1000
  const snapshot = JSON.stringify(await persistence.get(key(0), def.name))
  report({
    bytesPerInstance: Math.round((after - before) / count),
    createUs: Math.round((createMs / count) * 1000),
    eventUs: Math.round(eventUs),
    snapshotJsonBytes: snapshot.length,
  })
  process.exit(0)
}

if (variant === 'actor') {
  const def = flow('BillingSetup', false)
  const live = () => createActor(def).start()
  const actors = new Map<string, ReturnType<typeof live>>()
  for (let i = 0; i < count; i++) {
    const actor = live()
    actor.send({ type: 'START', account: key(i) })
    actors.set(key(i), actor)
  }
  const createMs = performance.now() - t
  const after = heap()
  t = performance.now()
  for (let i = 0; i < EVENTS; i++) actors.get(key((i * 7919) % count))?.send(due)
  report({
    bytesPerInstance: Math.round((after - before) / count),
    createUs: Math.round((createMs / count) * 1000),
    eventUs: Math.round(((performance.now() - t) / EVENTS) * 1000),
  })
  process.exit(0)
}

if (variant === 'map') {
  // Filled directly: sending START once per record clones the whole map each
  // time, which is the cost this variant is here to show.
  const flows: Record<string, Flow & { phase: string }> = {}
  for (let i = 0; i < count; i++) flows[key(i)] = { ...fresh(key(i)), phase: 'pending' }
  const actor = createActor(MapMachine)
  actor.seed({ flows })
  actor.start()
  const after = heap()
  const n = Math.min(EVENTS, Math.max(50, Math.round(2_000_000 / count)))
  t = performance.now()
  for (let i = 0; i < n; i++) actor.send({ ...due, account: key((i * 7919) % count) })
  report({
    bytesPerInstance: Math.round((after - before) / count),
    eventUs: Math.round(((performance.now() - t) / n) * 1000),
    eventsTimed: n,
    snapshotJsonBytes: JSON.stringify(actor.getPersistedSnapshot()).length,
  })
  process.exit(0)
}

throw new Error(`unknown variant ${variant}`)
