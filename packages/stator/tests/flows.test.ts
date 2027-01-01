import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  defineFlow,
  endSession,
  endSessions,
  type FlowDef,
  Sessions,
  to,
} from '../src/engine/flow.ts'
import {
  type AnyMachineDef,
  browserAllowed,
  defineMachine,
  events,
  type SessionRef,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'
import { scheduleSessionEffects, wireAppEffects } from '../src/server/effects.ts'
import {
  announceSessionEnded,
  beforeSessionEnds,
  MAX_FLOW_DEPTH,
  SESSION_REF_KEY,
} from '../src/server/flows.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import {
  anyRevocations,
  endIfRevoked,
  isRevoked,
  nextPause,
  revocationsSettled,
} from '../src/server/revocations.ts'
import { CLAIMS_KEY, CLAIMS_WRITTEN_KEY, sessionMoved } from '../src/server/session.ts'
import { withSessionLock } from '../src/server/session-lock.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemorySharedStore } from '../src/server/shared-store.ts'
import { InMemoryStore } from '../src/server/store.ts'

/**
 * A flow is the one thing between machines. It hears what a machine
 * announces, and what it sends reaches the instance it names and no other.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const Org: StandardSchemaV1<string, string> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (raw) =>
      typeof raw === 'string' && /^[a-z]+$/.test(raw)
        ? { value: raw }
        : { issues: [{ message: 'no such organisation' }] },
  },
}

type Claims = { name: string; org: string }

function machines() {
  const loads: string[] = []
  const Cart = defineMachine({
    name: 'Cart',
    lifecycle: 'session',
    events: events({ ADD: browserAllowed(), CLEAR: serverOnly() }),
    emits: { CHANGED: { payload: (ctx) => ({ count: ctx.count }) } },
    context: { count: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          ADD: {
            do: (ctx) => {
              ctx.count += 1
            },
            emit: 'CHANGED',
          },
          CLEAR: {
            do: (ctx) => {
              ctx.count = 0
            },
            emit: 'CHANGED',
          },
        },
      },
    },
    selectors: { count: (ctx) => ctx.count },
  })
  const Checkout = defineMachine({
    name: 'Checkout',
    lifecycle: 'session',
    events: events({
      PLACE: serverOnly<{ order: string }>(),
      APPROVED: serverOnly(),
      REFUSED: serverOnly(),
    }),
    emits: { PLACED: { payload: (ctx) => ({ order: ctx.order }) } },
    context: { order: '', outcome: '' },
    initial: 'open',
    states: {
      open: {
        on: {
          PLACE: {
            do: (ctx, ev) => {
              ctx.order = ev.order
            },
            emit: 'PLACED',
          },
          APPROVED: (ctx) => {
            ctx.outcome = 'approved'
          },
          REFUSED: (ctx) => {
            ctx.outcome = 'refused'
          },
        },
      },
    },
    selectors: { order: (ctx) => ctx.order, outcome: (ctx) => ctx.outcome },
  })
  /** One organisation's log. It is loaded, so reaching it is a wait. */
  const Audit = defineMachine({
    name: 'Audit',
    lifecycle: 'shared',
    key: Org,
    access: (claims: Claims | undefined, key: string) => claims?.org === key,
    load: async (org) => {
      loads.push(org)
      await sleep(15)
      return org === 'nowhere' ? undefined : { context: { notes: [] } }
    },
    events: events({ NOTED: serverOnly<{ what: string }>() }),
    emits: ['NOTED'],
    context: { notes: [] as string[] },
    initial: 'open',
    states: {
      open: {
        on: {
          NOTED: {
            do: (ctx, ev) => {
              ctx.notes.push(ev.what)
            },
            emit: 'NOTED',
          },
        },
      },
    },
    selectors: { notes: (ctx) => ctx.notes },
  })
  /** Keeps a count per organisation of what its log was told. */
  const Tally = defineMachine({
    name: 'Tally',
    lifecycle: 'shared',
    key: Org,
    access: (claims: Claims | undefined, key: string) => claims?.org === key,
    events: events({ COUNT: serverOnly() }),
    context: { count: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          COUNT: (ctx) => {
            ctx.count += 1
          },
        },
      },
    },
    selectors: { count: (ctx) => ctx.count },
  })
  /** Watches every cart. One instance, many sessions. */
  const Admin = defineMachine({
    name: 'Admin',
    lifecycle: 'shared',
    events: events({ CART: serverOnly<{ session: SessionRef; count: number }>() }),
    context: { carts: {} as Record<string, number> },
    initial: 'open',
    states: {
      open: {
        on: {
          CART: (ctx, ev) => {
            ctx.carts[ev.session] = ev.count
          },
        },
      },
    },
    selectors: { carts: (ctx) => ctx.carts },
  })
  const OrderEvents = events({
    REVIEW: serverOnly<{ count: number }>(),
    PASSED: serverOnly(),
    FAILED: serverOnly(),
  })
  /** One order while it is reviewed, which takes a moment. */
  const Orders = defineMachine({
    name: 'Orders',
    lifecycle: 'shared',
    key: Org,
    events: OrderEvents,
    emits: ['APPROVED', 'REFUSED'],
    context: { count: 0 },
    initial: 'new',
    states: {
      new: {
        on: {
          REVIEW: {
            to: 'reviewing',
            do: (ctx, ev) => {
              ctx.count = ev.count
            },
          },
        },
      },
      reviewing: {
        entry: async (ctx): Promise<typeof OrderEvents> => {
          await sleep(20)
          return ctx.count > 0 ? { type: 'PASSED' } : { type: 'FAILED' }
        },
        on: {
          PASSED: { to: 'approved', emit: 'APPROVED' },
          FAILED: { to: 'refused', emit: 'REFUSED' },
        },
      },
      approved: {},
      refused: {},
    },
    selectors: {},
  })
  return { Cart, Checkout, Audit, Tally, Admin, Orders, loads }
}

type Machines = ReturnType<typeof machines>

function appOf(m: Machines, flows: Record<string, FlowDef>) {
  const persistence = new InMemoryStore()
  const defs = [m.Cart, m.Checkout, m.Audit, m.Tally, m.Admin, m.Orders] as AnyMachineDef[]
  const store = new MachineStore(defs, persistence, {
    flows: Object.entries(flows).map(([name, flow]) => ({ name: `test.${name}`, flow })),
  })
  wireAppEffects(store)

  /** One event from a session's page, as an entry point serves it. */
  const send = (
    sid: string,
    def: AnyMachineDef,
    event: { type: string; [k: string]: unknown },
    claims?: Claims,
  ) =>
    withSessionLock(sid, async () => {
      const runtime = new SessionRuntime(sid, store)
      try {
        await runtime.loadGraph([def])
        const origin = { sessionId: sid, clientId: 'page' }
        const sent = runtime.dispatchEvent(def.name, event, { system: false, claims }, origin)
        await runtime.settleFlows(sent.touched, origin)
        await runtime.persistTouched(new Set([...sent.touched, ...runtime.entryFiredMachines()]))
        scheduleSessionEffects(runtime, store, sid)
        return sent
      } finally {
        runtime.dispose()
      }
    })

  /** A selector of one session's machine, read afresh from what is stored. */
  const read = async <T>(sid: string, def: AnyMachineDef, selector: string): Promise<T> => {
    const runtime = new SessionRuntime(sid, store)
    try {
      await runtime.loadGraph([def])
      return (runtime.proxyFor(def.name) as Record<string, T>)[selector] as T
    } finally {
      runtime.dispose()
    }
  }

  const shared = <T>(id: string, selector: string): T | undefined =>
    (store.sharedInstance(id)?.proxy as Record<string, T> | undefined)?.[selector]

  return { store, persistence, send, read, shared }
}

describe('a flow between machines', () => {
  it('sends to the session machine of the session behind the fact, and no other', async () => {
    const m = machines()
    const app = appOf(m, {
      clear: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        send: () => to(m.Cart, { type: 'CLEAR' }),
      }),
    })
    await app.store.bootSharedMachines()
    await app.send('one', m.Cart, { type: 'ADD' })
    await app.send('two', m.Cart, { type: 'ADD' })

    const sent = await app.send('one', m.Checkout, { type: 'PLACE', order: 'a' })

    assert.equal(await app.read('one', m.Cart, 'count'), 0)
    assert.equal(await app.read('two', m.Cart, 'count'), 1, 'another session is not told')
    assert.ok(sent.touched.has('Cart'), "what the flow changed is the request's to save")
  })

  it("sends to one instance by the session's claims, and starts no other", async () => {
    const m = machines()
    const app = appOf(m, {
      note: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        when: (_placed, { who }) => who.claims<Claims>(),
        send: (placed, _helpers, me) =>
          to(m.Audit.at(me.org), { type: 'NOTED', what: `${me.name} placed ${placed.order}` }),
      }),
    })
    await app.store.bootSharedMachines()

    await app.send('one', m.Checkout, { type: 'PLACE', order: 'a' }, { name: 'Ada', org: 'acme' })

    assert.deepEqual(app.shared('Audit["acme"]', 'notes'), ['Ada placed a'])
    assert.deepEqual(m.loads, ['acme'], 'the instance was loaded, then sent to')
    assert.equal(app.store.sharedInstance('Audit["globex"]'), undefined)
  })

  it('a when that finds nothing refuses, and a send that returns nothing sends nothing', async () => {
    const m = machines()
    let asked = 0
    const app = appOf(m, {
      guarded: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        when: (_placed, { who }) => who.claims<Claims>(),
        send: (_placed, _helpers, me) => {
          asked += 1
          return to(m.Audit.at(me.org), { type: 'NOTED', what: 'guarded' })
        },
      }),
      early: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        send: (_placed, { who }) => {
          const me = who.claims<Claims>()
          if (!me) return
          return to(m.Audit.at(me.org), { type: 'NOTED', what: 'early' })
        },
      }),
    })
    await app.store.bootSharedMachines()

    const sent = await app.send('anon', m.Checkout, { type: 'PLACE', order: 'a' })

    assert.equal(asked, 0)
    assert.deepEqual(m.loads, [])
    assert.deepEqual([...sent.touched], ['Checkout'])
  })

  it('an instance announces under its own key, and the same key is all a flow is given', async () => {
    const m = machines()
    const app = appOf(m, {
      note: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        send: (_placed, { who }) => {
          const me = who.claims<Claims>()
          if (!me) return
          return to(m.Audit.at(me.org), { type: 'NOTED', what: 'placed' })
        },
      }),
      count: defineFlow({
        from: m.Audit,
        event: 'NOTED',
        send: (_noted, { who }) => to(m.Tally.at(who.key), { type: 'COUNT' }),
      }),
    })
    await app.store.bootSharedMachines()

    await app.send('one', m.Checkout, { type: 'PLACE', order: 'a' }, { name: 'Ada', org: 'acme' })
    await app.send('two', m.Checkout, { type: 'PLACE', order: 'b' }, { name: 'Bo', org: 'globex' })
    await app.send('one', m.Checkout, { type: 'PLACE', order: 'c' }, { name: 'Ada', org: 'acme' })

    assert.equal(app.shared('Tally["acme"]', 'count'), 2)
    assert.equal(app.shared('Tally["globex"]', 'count'), 1)
    assert.deepEqual(app.shared('Audit["globex"]', 'notes'), ['placed'])
  })

  it('keeps the order of what it sends to one instance, through the wait for its load', async () => {
    const m = machines()
    const app = appOf(m, {
      note: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        send: () => [
          to(m.Audit.at('acme'), { type: 'NOTED', what: 'first' }),
          to(m.Audit.at('acme'), { type: 'NOTED', what: 'second' }),
          to(m.Audit.at('globex'), { type: 'NOTED', what: 'elsewhere' }),
        ],
      }),
    })
    await app.store.bootSharedMachines()

    await app.send('one', m.Checkout, { type: 'PLACE', order: 'a' })

    assert.deepEqual(app.shared('Audit["acme"]', 'notes'), ['first', 'second'])
    assert.deepEqual(app.shared('Audit["globex"]', 'notes'), ['elsewhere'])
  })

  it('does not deliver to a key that names nothing, and the source keeps what it did', async () => {
    const m = machines()
    const app = appOf(m, {
      note: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        send: () => [
          to(m.Audit.at('nowhere'), { type: 'NOTED', what: 'lost' }),
          to(m.Audit.at('NOT-A-KEY'), { type: 'NOTED', what: 'lost' }),
          to(m.Audit.at('acme'), { type: 'NOTED', what: 'kept' }),
        ],
      }),
    })
    await app.store.bootSharedMachines()

    await app.send('one', m.Checkout, { type: 'PLACE', order: 'a' })

    assert.equal(await app.read('one', m.Checkout, 'order'), 'a')
    assert.equal(app.store.sharedInstance('Audit["nowhere"]'), undefined)
    assert.deepEqual(app.shared('Audit["acme"]', 'notes'), ['kept'])
  })

  it('many sessions to one machine, each under a name that outlives its id', async () => {
    const m = machines()
    const app = appOf(m, {
      watch: defineFlow({
        from: m.Cart,
        event: 'CHANGED',
        when: (_cart, { who }) => who.session,
        send: (cart, _helpers, session) =>
          to(m.Admin, { type: 'CART', session, count: cart.count }),
      }),
    })
    await app.store.bootSharedMachines()

    await app.send('one', m.Cart, { type: 'ADD' })
    await app.send('two', m.Cart, { type: 'ADD' })
    await app.send('two', m.Cart, { type: 'ADD' })
    const refOne = (await app.persistence.get('one', SESSION_REF_KEY)) as string
    const refTwo = (await app.persistence.get('two', SESSION_REF_KEY)) as string
    assert.notEqual(refOne, 'one', 'the name is not the id')
    assert.deepEqual(app.shared('Admin', 'carts'), { [refOne]: 1, [refTwo]: 2 })

    // Signing in moves a session's state to a new id. The name moves with it.
    await app.persistence.renameSession('one', 'one-again')
    await app.send('one-again', m.Cart, { type: 'ADD' })

    assert.deepEqual(app.shared('Admin', 'carts'), { [refOne]: 2, [refTwo]: 2 })
  })

  it('reads its peers, made ready before when is asked: a session machine and an instance', async () => {
    const m = machines()
    const seen: unknown[] = []
    const app = appOf(m, {
      note: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        peers: (who) => [m.Cart, m.Audit.at(who.claims<Claims>()?.org)],
        when: (_placed, { peers }) => peers.Cart.count > 0,
        send: (_placed, { peers }) => {
          seen.push(peers.Cart.count, peers.Audit?.notes.length)
          return to(m.Cart, { type: 'CLEAR' })
        },
      }),
    })
    await app.store.bootSharedMachines()
    const ada = { name: 'Ada', org: 'acme' }

    await app.send('one', m.Checkout, { type: 'PLACE', order: 'empty' }, ada)
    assert.deepEqual(seen, [], 'an empty cart is refused by when')

    await app.send('one', m.Cart, { type: 'ADD' })
    await app.send('one', m.Checkout, { type: 'PLACE', order: 'a' }, ada)
    await app.send('two', m.Cart, { type: 'ADD' })
    await app.send('two', m.Checkout, { type: 'PLACE', order: 'b' })

    assert.deepEqual(seen, [1, 0, 1, undefined], 'no claims, so no instance to read')
    assert.equal(await app.read('one', m.Cart, 'count'), 0)
  })

  it('answers the session behind a fact that arrives after its request has ended', async () => {
    const m = machines()
    const app = appOf(m, {
      review: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        peers: () => [m.Cart],
        send: (placed, { peers }) =>
          to(m.Orders.at(placed.order), { type: 'REVIEW', count: peers.Cart.count }),
      }),
      accept: defineFlow({
        from: m.Orders,
        event: 'APPROVED',
        send: () => [to(m.Checkout, { type: 'APPROVED' }), to(m.Cart, { type: 'CLEAR' })],
      }),
      refuse: defineFlow({
        from: m.Orders,
        event: 'REFUSED',
        send: () => to(m.Checkout, { type: 'REFUSED' }),
      }),
    })
    await app.store.bootSharedMachines()
    await app.send('one', m.Cart, { type: 'ADD' })
    await app.send('two', m.Cart, { type: 'ADD' })

    await app.send('one', m.Checkout, { type: 'PLACE', order: 'good' })
    await app.send('three', m.Checkout, { type: 'PLACE', order: 'empty' })
    assert.equal(await app.read('one', m.Checkout, 'outcome'), '', 'the review is still running')
    await sleep(80)

    assert.equal(await app.read('one', m.Checkout, 'outcome'), 'approved')
    assert.equal(await app.read('one', m.Cart, 'count'), 0)
    assert.equal(await app.read('three', m.Checkout, 'outcome'), 'refused')
    assert.equal(
      await app.read('two', m.Cart, 'count'),
      1,
      'a session that placed nothing is not told',
    )
    assert.equal(await app.read('two', m.Checkout, 'outcome'), '')
  })

  it('does not send to a session machine when no session is behind the fact', async () => {
    const m = machines()
    const app = appOf(m, {
      clear: defineFlow({
        from: m.Audit,
        event: 'NOTED',
        send: () => to(m.Cart, { type: 'CLEAR' }),
      }),
    })
    await app.store.bootSharedMachines()
    await app.send('one', m.Cart, { type: 'ADD' })

    await dispatchShared(app.store, m.Audit.at('acme'), { type: 'NOTED', what: 'by the system' })

    assert.deepEqual(app.shared('Audit["acme"]', 'notes'), ['by the system'])
    assert.equal(await app.read('one', m.Cart, 'count'), 1)
  })

  it('refuses at the start a flow that hears what its machine does not announce', () => {
    const m = machines()
    assert.throws(
      () =>
        appOf(m, {
          // @ts-expect-error — the type refuses it, and so must the start
          wrong: defineFlow({ from: m.Cart, event: 'NOPE', send: () => undefined }),
        }),
      /hears "NOPE" from "Cart", which does not announce it/,
    )
  })

  it('stops flows that set one another off without end, by how deep the chain is', async () => {
    const m = machines()
    const app = appOf(m, {
      again: defineFlow({
        from: m.Audit,
        event: 'NOTED',
        send: (_noted, { who }) => to(m.Audit.at(who.key), { type: 'NOTED', what: 'again' }),
      }),
    })
    await app.store.bootSharedMachines()

    await dispatchShared(app.store, m.Audit.at('acme'), { type: 'NOTED', what: 'once' })

    // The event itself, and one more for each flow the chain was let run.
    assert.equal(app.shared<string[]>('Audit["acme"]', 'notes')?.length, MAX_FLOW_DEPTH + 1)
  })

  it('is not stopped for being wide: one flow may send to many instances', async () => {
    const m = machines()
    const orgs = Array.from(
      { length: 40 },
      (_, i) => `org${'abcdefghij'[i % 10]}${'klmn'[i % 4]}${'opqrstuvwx'[Math.floor(i / 4)]}`,
    )
    const app = appOf(m, {
      wide: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        send: () => orgs.map((org) => to(m.Tally.at(org), { type: 'COUNT' })),
      }),
    })
    await app.store.bootSharedMachines()

    await app.send('one', m.Checkout, { type: 'PLACE', order: 'a' })

    assert.equal(new Set(orgs).size, 40)
    for (const org of orgs) assert.equal(app.shared(`Tally["${org}"]`, 'count'), 1)
  })

  it('finds a session that was given a new id while the work it started was running', async () => {
    const m = machines()
    const app = appOf(m, {
      review: defineFlow({
        from: m.Checkout,
        event: 'PLACED',
        peers: () => [m.Cart],
        send: (placed, { peers }) =>
          to(m.Orders.at(placed.order), { type: 'REVIEW', count: peers.Cart.count }),
      }),
      accept: defineFlow({
        from: m.Orders,
        event: 'APPROVED',
        send: () => [to(m.Checkout, { type: 'APPROVED' }), to(m.Cart, { type: 'CLEAR' })],
      }),
    })
    await app.store.bootSharedMachines()
    await app.send('before', m.Cart, { type: 'ADD' })
    await app.send('before', m.Checkout, { type: 'PLACE', order: 'moved' })

    // Signing in, while the review runs: the same session, under a new id.
    await app.persistence.renameSession('before', 'after')
    sessionMoved('before', 'after')
    await sleep(80)

    assert.equal(await app.read('after', m.Checkout, 'outcome'), 'approved')
    assert.equal(await app.read('after', m.Cart, 'count'), 0)
  })

  it('tells of a session that ended, by the name it had', async () => {
    const m = machines()
    const app = appOf(m, {
      watch: defineFlow({
        from: m.Cart,
        event: 'CHANGED',
        when: (_cart, { who }) => who.session,
        send: (cart, _helpers, session) =>
          to(m.Admin, { type: 'CART', session, count: cart.count }),
      }),
      forget: defineFlow({
        from: Sessions,
        event: 'ended',
        when: (_ended, { who }) => who.session,
        send: (ended, _helpers, session) =>
          to(m.Admin, { type: 'CART', session, count: ended.reason === 'cleared' ? -1 : -2 }),
      }),
    })
    await app.store.bootSharedMachines()
    await app.send('one', m.Cart, { type: 'ADD' })
    const ref = (await app.persistence.get('one', SESSION_REF_KEY)) as string

    const was = await beforeSessionEnds(app.store, 'one')
    await app.persistence.deleteSession('one')
    await announceSessionEnded(app.store, was, 'cleared')

    assert.deepEqual(app.shared('Admin', 'carts'), { [ref]: -1 })
  })
})

describe('a flow that ends a session', () => {
  /** An account machine that says who to cut off, and a cart per session to
   *  show which sessions are still there. */
  function world(
    flows: (m: ReturnType<typeof accounts>) => Record<string, FlowDef>,
    store = new InMemoryStore(),
  ) {
    const m = accounts()
    const machineStore = new MachineStore([m.Cart, m.Accounts, m.Admin] as AnyMachineDef[], store, {
      flows: Object.entries(flows(m)).map(([name, flow]) => ({ name: `test.${name}`, flow })),
    })
    wireAppEffects(machineStore)
    const signedIn = async (sid: string, claims?: Claims) => {
      if (claims) await store.set(sid, CLAIMS_KEY, claims, { ttlSeconds: 60 })
      await withSessionLock(sid, async () => {
        const runtime = new SessionRuntime(sid, machineStore, () => claims)
        try {
          await runtime.loadGraph([m.Cart])
          const sent = runtime.dispatchEvent('Cart', { type: 'ADD' }, { system: false, claims })
          await runtime.settleFlows(sent.touched)
          await runtime.persistTouched(sent.touched)
        } finally {
          runtime.dispose()
        }
      })
    }
    const alive = async (sid: string) => (await store.get(sid, 'Cart')) !== null
    const carts = (): Record<string, number> => {
      const admin = machineStore.sharedInstance('Admin')?.proxy as unknown as
        | { carts: Record<string, number> }
        | undefined
      return admin?.carts ?? {}
    }
    return { m, store, machineStore, signedIn, alive, carts }
  }

  function accounts() {
    const Cart = defineMachine({
      name: 'Cart',
      lifecycle: 'session',
      events: events({ ADD: browserAllowed() }),
      emits: ['ADDED'],
      context: { count: 0 },
      initial: 'open',
      states: {
        open: {
          on: {
            ADD: {
              do: (ctx) => {
                ctx.count += 1
              },
              emit: 'ADDED',
            },
          },
        },
      },
      selectors: {},
    })
    const Accounts = defineMachine({
      name: 'Accounts',
      lifecycle: 'shared',
      events: events({
        SUSPEND: serverOnly<{ org: string }>(),
        KICK: serverOnly<{ session: SessionRef }>(),
      }),
      emits: {
        SUSPENDED: { payload: (_ctx, ev: { org: string }) => ({ org: ev.org }) },
        KICKED: { payload: (_ctx, ev: { session: SessionRef }) => ({ session: ev.session }) },
      },
      context: {},
      initial: 'open',
      states: { open: { on: { SUSPEND: { emit: 'SUSPENDED' }, KICK: { emit: 'KICKED' } } } },
      selectors: {},
    })
    const Admin = defineMachine({
      name: 'Admin',
      lifecycle: 'shared',
      events: events({
        SEEN: serverOnly<{ session: SessionRef }>(),
        GONE: serverOnly<{ session: SessionRef }>(),
      }),
      context: { carts: {} as Record<string, number> },
      initial: 'open',
      states: {
        open: {
          on: {
            SEEN: (ctx, ev) => {
              ctx.carts[ev.session] = 1
            },
            GONE: (ctx, ev) => {
              delete ctx.carts[ev.session]
            },
          },
        },
      },
      selectors: { carts: (ctx) => ctx.carts },
    })
    return { Cart, Accounts, Admin }
  }

  const watching = (m: ReturnType<typeof accounts>) => ({
    seen: defineFlow({
      from: m.Cart,
      event: 'ADDED',
      when: (_added, { who }) => who.session,
      send: (_added, _helpers, session) => to(m.Admin, { type: 'SEEN', session }),
    }),
    gone: defineFlow({
      from: Sessions,
      event: 'ended',
      when: (ended, { who }) => ended.reason === 'ended' && who.session,
      send: (_ended, _helpers, session) => to(m.Admin, { type: 'GONE', session }),
    }),
  })

  it('ends every session whose claims a rule names, and tells of each', async () => {
    const app = world((m) => ({
      ...watching(m),
      cutOff: defineFlow({
        from: m.Accounts,
        event: 'SUSPENDED',
        send: (suspended) => endSessions<Claims>({ org: suspended.org }),
      }),
    }))
    await app.machineStore.bootSharedMachines()
    await app.signedIn('ada', { name: 'Ada', org: 'acme' })
    await app.signedIn('ann', { name: 'Ann', org: 'acme' })
    await app.signedIn('bo', { name: 'Bo', org: 'globex' })
    await app.signedIn('anon')
    assert.equal(Object.keys(app.carts()).length, 4)

    await dispatchShared(app.machineStore, app.m.Accounts, { type: 'SUSPEND', org: 'acme' })
    await revocationsSettled(app.machineStore)

    assert.deepEqual(
      [
        await app.alive('ada'),
        await app.alive('ann'),
        await app.alive('bo'),
        await app.alive('anon'),
      ],
      [false, false, true, true],
    )
    assert.equal(Object.keys(app.carts()).length, 2, 'the machine that kept a row was told')
  })

  it('ends one session by the reference a machine holds', async () => {
    const app = world((m) => ({
      ...watching(m),
      kick: defineFlow({
        from: m.Accounts,
        event: 'KICKED',
        send: (kicked) => endSession(kicked.session),
      }),
    }))
    await app.machineStore.bootSharedMachines()
    await app.signedIn('ada', { name: 'Ada', org: 'acme' })
    await app.signedIn('ann', { name: 'Ann', org: 'acme' })
    const ref = (await app.store.get('ann', SESSION_REF_KEY)) as SessionRef

    await dispatchShared(app.machineStore, app.m.Accounts, { type: 'KICK', session: ref })
    await revocationsSettled(app.machineStore)

    assert.deepEqual([await app.alive('ada'), await app.alive('ann')], [true, false])
    assert.deepEqual(Object.keys(app.carts()), [await app.store.get('ada', SESSION_REF_KEY)])

    // A reference nothing answers to ends nothing.
    await dispatchShared(app.machineStore, app.m.Accounts, { type: 'KICK', session: ref })
    await revocationsSettled(app.machineStore)
    assert.equal(await app.alive('ada'), true)
  })

  const cutOffOrg = (m: ReturnType<typeof accounts>) => ({
    cutOff: defineFlow({
      from: m.Accounts,
      event: 'SUSPENDED',
      send: (suspended) => endSessions<Claims>({ org: suspended.org }),
    }),
  })

  it('leaves a session whose claims were written after the rule was given', async () => {
    const app = world(cutOffOrg)
    await app.machineStore.bootSharedMachines()
    await app.signedIn('ada', { name: 'Ada', org: 'acme' })
    await app.signedIn('ann', { name: 'Ann', org: 'acme' })
    await app.store.set('ann', CLAIMS_WRITTEN_KEY, Date.now() + 60_000, { ttlSeconds: 60 })

    await dispatchShared(app.machineStore, app.m.Accounts, { type: 'SUSPEND', org: 'acme' })
    await revocationsSettled(app.machineStore)

    assert.deepEqual([await app.alive('ada'), await app.alive('ann')], [false, true])
  })

  it('matches a field as it stands, and not a session whose claims lack it', async () => {
    const app = world(cutOffOrg)
    await app.machineStore.bootSharedMachines()
    await app.signedIn('ada', { name: 'Ada', org: 'acme' })
    await app.signedIn('seven', { name: 'Seven', org: 7 as unknown as string })
    await app.signedIn('none', { name: 'None' } as Claims)
    await app.signedIn('anon')

    await dispatchShared(app.machineStore, app.m.Accounts, { type: 'SUSPEND', org: '7' })
    await revocationsSettled(app.machineStore)

    assert.deepEqual(
      [
        await app.alive('ada'),
        await app.alive('seven'),
        await app.alive('none'),
        await app.alive('anon'),
      ],
      [true, true, true, true],
    )
  })

  /** A store whose list of sessions is not given until it is let go, as a
   *  large store's is not while the search is on its way through it. */
  class SlowToList extends InMemoryStore {
    letGo!: () => void
    private readonly waiting = new Promise<void>((done) => {
      this.letGo = done
    })
    override async *sessionIds(): AsyncIterable<string> {
      await this.waiting
      yield* super.sessionIds()
    }
  }

  it('refuses a session the search has not reached, when it is next used', async () => {
    const store = new SlowToList()
    const app = world((m) => ({ ...watching(m), ...cutOffOrg(m) }), store)
    await app.machineStore.bootSharedMachines()
    await app.signedIn('ada', { name: 'Ada', org: 'acme' })
    await app.signedIn('bo', { name: 'Bo', org: 'globex' })

    await dispatchShared(app.machineStore, app.m.Accounts, { type: 'SUSPEND', org: 'acme' })
    assert.equal(await app.alive('ada'), true, 'the search has not come to it')

    assert.equal(anyRevocations(app.machineStore), true)
    assert.deepEqual(
      [await isRevoked(app.machineStore, 'ada'), await isRevoked(app.machineStore, 'bo')],
      [true, false],
    )
    assert.equal(await app.alive('ada'), true, 'asking ends nothing')
    assert.equal(await endIfRevoked(app.machineStore, 'bo'), false)
    assert.equal(await endIfRevoked(app.machineStore, 'ada'), true)
    assert.deepEqual([await app.alive('ada'), await app.alive('bo')], [false, true])
    assert.equal(Object.keys(app.carts()).length, 1, 'the machine that kept a row was told')

    // The search finishes, finds nothing left to end, and the rule is dropped.
    store.letGo()
    await revocationsSettled(app.machineStore)
    assert.equal(anyRevocations(app.machineStore), false)
    assert.equal(await app.alive('bo'), true)
  })

  it('still refuses the sessions after the server starts again', async () => {
    // Only the session store is kept from one start to the next. What is
    // still to be ended is saved with the sessions, and so is as durable as
    // they are, whatever holds the shared machines.
    const store = new SlowToList()
    const m = accounts()
    const started = () =>
      new MachineStore([m.Cart, m.Accounts, m.Admin] as AnyMachineDef[], store, {
        sharedStore: new InMemorySharedStore(),
        flows: Object.entries(cutOffOrg(m)).map(([name, flow]) => ({ name: `test.${name}`, flow })),
      })
    const first = started()
    await first.bootSharedMachines()
    await store.set('ada', CLAIMS_KEY, { name: 'Ada', org: 'acme' }, { ttlSeconds: 60 })
    await dispatchShared(first, m.Accounts, { type: 'SUSPEND', org: 'acme' })
    first.stopReleasing()

    const second = started()
    await second.bootSharedMachines()
    assert.equal(await endIfRevoked(second, 'ada'), true)
    assert.equal(await store.get('ada', CLAIMS_KEY), null)
  })

  it('refuses a rule that could name more sessions than was meant', () => {
    const where = endSessions as (match: unknown) => unknown
    assert.throws(() => where({}), /no fields, which would end every session/)
    assert.throws(() => where({ org: undefined }), /undefined for "org"/)
    assert.throws(() => where({ org: null }), /null for "org"/)
    assert.throws(() => where({ org: Number.NaN }), /NaN for "org"/)
    assert.throws(() => where({ org: { id: 1 } }), /object for "org"/)
    assert.throws(() => where({ org: () => true }), /function for "org"/)
    assert.throws(() => where(() => true), /as an object of fields and values/)
    assert.doesNotThrow(() => where({ org: '', seats: 0, admin: false }))
  })

  it('waits longer between batches while the server is busy, up to a limit', () => {
    assert.equal(nextPause(5, 0), 5)
    assert.equal(nextPause(5, 40), 10)
    assert.equal(nextPause(160, 40), 250)
    assert.equal(nextPause(250, 40), 250)
    assert.equal(nextPause(250, 1), 5)
  })

  it('does nothing when it is called anywhere but a flow', async () => {
    const app = world(() => ({}))
    await app.machineStore.bootSharedMachines()
    await app.signedIn('ada', { name: 'Ada', org: 'acme' })

    endSessions<Claims>({ org: 'acme' })
    endSession((await app.store.get('ada', SESSION_REF_KEY)) as SessionRef)
    await revocationsSettled(app.machineStore)

    assert.equal(await app.alive('ada'), true)
    assert.equal(await endIfRevoked(app.machineStore, 'ada'), false)
  })
})
