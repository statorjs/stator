import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineFlow, type FlowDef, Sessions, to } from '../src/engine/flow.ts'
import type { SessionRef } from '../src/engine/index.ts'
import {
  type AnyMachineDef,
  browserAllowed,
  defineMachine,
  events,
  serverOnly,
} from '../src/server/define-machine.ts'
import { reenterSessionEvent } from '../src/server/effects.ts'
import { SESSION_REF_KEY } from '../src/server/flows.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { RedisStore } from '../src/server/redis-store.ts'
import { withSessionLock } from '../src/server/session-lock.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { expireIfDue, resumeExpiry } from '../src/server/sessions.ts'
import { InMemorySharedStore } from '../src/server/shared-store.ts'
import { InMemoryStore, STORE_GRACE_SECONDS, type Store } from '../src/server/store.ts'

/**
 * The framework expires a session itself when its time comes: what is stored
 * for it is deleted, and the session source says it ended.
 */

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

const Admin = defineMachine({
  name: 'Admin',
  lifecycle: 'shared',
  persist: true,
  events: events({
    SEEN: serverOnly<{ session: SessionRef }>(),
    GONE: serverOnly<{ session: SessionRef; reason: string }>(),
  }),
  context: { open: {} as Record<string, true>, gone: [] as string[] },
  initial: 'watching',
  states: {
    watching: {
      on: {
        SEEN: (ctx, ev) => {
          ctx.open[ev.session] = true
        },
        GONE: (ctx, ev) => {
          delete ctx.open[ev.session]
          ctx.gone.push(ev.reason)
        },
      },
    },
  },
  selectors: { open: (ctx) => Object.keys(ctx.open), gone: (ctx) => ctx.gone },
})

const flows: Record<string, FlowDef> = {
  seen: defineFlow({
    from: Cart,
    event: 'ADDED',
    when: (_added, { who }) => who.session,
    send: (_added, _helpers, session) => to(Admin, { type: 'SEEN', session }),
  }),
  gone: defineFlow({
    from: Sessions,
    event: 'ended',
    when: (_ended, { who }) => who.session,
    send: (ended, _helpers, session) => to(Admin, { type: 'GONE', session, reason: ended.reason }),
  }),
}

async function started(
  ttlSeconds: number,
  stored: Store = new InMemoryStore(),
  sharedStore = new InMemorySharedStore(),
) {
  const store = new MachineStore([Cart, Admin] as AnyMachineDef[], stored, {
    sessionTtlSeconds: ttlSeconds,
    sharedStore,
    flows: Object.entries(flows).map(([name, flow]) => ({ name: `test.${name}`, flow })),
  })
  await store.bootSharedMachines()
  /** One event from a session's page, which extends the session. */
  const add = (sid: string) =>
    withSessionLock(sid, async () => {
      const runtime = new SessionRuntime(sid, store)
      try {
        await runtime.loadGraph([Cart])
        const sent = runtime.dispatchEvent(
          'Cart',
          { type: 'ADD' },
          { system: false, claims: undefined },
        )
        await runtime.settleFlows(sent.touched)
        await runtime.persistTouched(sent.touched)
      } finally {
        runtime.dispose()
      }
    })
  const admin = () =>
    store.sharedInstance('Admin')?.proxy as unknown as { open: string[]; gone: string[] }
  return { store, stored, sharedStore, add, admin }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

describe('a session whose time has come', () => {
  it('is deleted and said to have ended, with no request to notice', async () => {
    const app = await started(1)
    await app.add('one')
    const ref = (await app.store.persistence.get('one', SESSION_REF_KEY)) as string
    assert.deepEqual(app.admin().open, [ref])

    await sleep(1400)
    await app.store.persistence.settled()

    assert.equal(await app.stored.get('one', 'Cart'), null)
    assert.deepEqual(app.admin().open, [])
    assert.deepEqual(app.admin().gone, ['expired'])
    app.store.stopReleasing()
  })

  it('is kept for as long as it goes on being used', async () => {
    const app = await started(1)
    await app.add('one')
    await sleep(700)
    await app.add('one')
    await sleep(700)
    await app.store.persistence.settled()
    assert.notEqual(await app.stored.get('one', 'Cart'), null, 'expired 1.4s in, extended at 0.7s')
    assert.deepEqual(app.admin().gone, [])
    app.store.stopReleasing()
  })

  it('keeps nothing in the server for each session: the store says which is due', async () => {
    const app = await started(60)
    for (const sid of ['a', 'b', 'c']) await app.add(sid)
    const kept = Object.values(app.store.persistence).filter(
      (value) => value instanceof Map || value instanceof Set || Array.isArray(value),
    )
    assert.deepEqual(kept, [])
    assert.deepEqual(
      (await app.stored.sessionsDue(Number.POSITIVE_INFINITY, 1)).map((s) => s.id),
      ['a'],
    )
    app.store.stopReleasing()
  })
})

describe('a session that fell due while the server was not running', () => {
  /** A store as a server that stopped left it: one session past its time and
   *  one with time left, and the machine that keeps a row for each. */
  async function left() {
    const first = await started(60)
    await first.add('late')
    await first.add('fine')
    first.store.stopReleasing()
    // Written again with a life that ended five seconds ago.
    const cart = await first.stored.get('late', 'Cart')
    await first.stored.set('late', 'Cart', cart, { ttlSeconds: -5 })
    return first
  }

  it('is expired when the server starts, and said to have ended', async () => {
    const before = await left()
    const app = await started(60, before.stored, before.sharedStore)
    assert.equal(app.admin().open.length, 2)

    await resumeExpiry(app.store)

    assert.equal(await app.stored.get('late', 'Cart'), null)
    assert.notEqual(await app.stored.get('fine', 'Cart'), null)
    assert.equal(app.admin().open.length, 1)
    assert.deepEqual(app.admin().gone, ['expired'])
    app.store.stopReleasing()
  })

  it('is expired by the request that takes it up, if that comes first', async () => {
    const before = await left()
    const app = await started(60, before.stored, before.sharedStore)
    // As a server is from its start until it has caught up.
    app.store.persistence.catchingUp = true

    assert.equal(await expireIfDue(app.store, 'fine'), false)
    assert.equal(await expireIfDue(app.store, 'late'), true)
    assert.equal(await app.stored.get('late', 'Cart'), null)
    assert.deepEqual(app.admin().gone, ['expired'])
    // Once is all: there is nothing left to expire.
    assert.equal(await expireIfDue(app.store, 'late'), false)
    app.store.stopReleasing()
  })

  it('costs a request nothing once the server has caught up', async () => {
    const before = await left()
    const app = await started(60, before.stored, before.sharedStore)
    let asked = 0
    const stored = before.stored as InMemoryStore
    const expiresAt = stored.expiresAt.bind(stored)
    stored.expiresAt = (sid) => {
      asked += 1
      return expiresAt(sid)
    }
    await resumeExpiry(app.store)
    asked = 0
    assert.equal(await expireIfDue(app.store, 'fine'), false)
    assert.equal(asked, 0)
    app.store.stopReleasing()
  })

  it('is expired by a request that comes after its time and before the timer does', async () => {
    const app = await started(0.05)
    let asked = 0
    const stored = app.stored as InMemoryStore
    const expiresAt = stored.expiresAt.bind(stored)
    stored.expiresAt = (sid) => {
      asked += 1
      return expiresAt(sid)
    }
    await app.add('quick')
    // Before any session is due, nothing is read.
    assert.equal(await expireIfDue(app.store, 'quick'), false)
    assert.equal(asked, 0)

    await new Promise((r) => setTimeout(r, 80))
    assert.equal(await expireIfDue(app.store, 'quick'), true)
    assert.equal(await app.stored.get('quick', 'Cart'), null)
    assert.deepEqual(app.admin().gone, ['expired'])
    app.store.stopReleasing()
  })

  it('takes no event from its own machines after its time, before the timer comes', async () => {
    const app = await started(0.05)
    await app.add('quick')
    await new Promise((r) => setTimeout(r, 80))

    // As an effect that finishes or a timer that fires a moment too late.
    await reenterSessionEvent(app.store, 'quick', 'Cart', { type: 'ADD' })
    assert.equal(await app.stored.get('quick', 'Cart'), null)
    assert.deepEqual(app.admin().gone, ['expired'])
    app.store.stopReleasing()
  })

  it('leaves alone a session that was given no life', async () => {
    const stored = new InMemoryStore()
    await stored.set('old', 'Cart', { value: ['open'], context: { count: 1 } })
    const app = await started(60, stored)
    app.store.persistence.catchingUp = true
    assert.equal(await expireIfDue(app.store, 'old'), false)
    await resumeExpiry(app.store)
    assert.notEqual(await app.store.persistence.get('old', 'Cart'), null)
    app.store.stopReleasing()
  })
})

describe('the order a store keeps its sessions in', () => {
  const snapshot = { value: ['open'], context: {} }
  const ids = async (stored: InMemoryStore, at = Number.POSITIVE_INFINITY, limit = 10) =>
    (await stored.sessionsDue(at, limit)).map((session) => session.id)

  it('is the order they fall due, and a session that is extended goes last', async () => {
    const stored = new InMemoryStore()
    for (const sid of ['a', 'b', 'c']) {
      await stored.set(sid, 'Cart', snapshot, { ttlSeconds: 60 })
      await sleep(5)
    }
    assert.deepEqual(await ids(stored), ['a', 'b', 'c'])
    await stored.set('a', 'Cart', snapshot, { ttlSeconds: 60 })
    assert.deepEqual(await ids(stored), ['b', 'c', 'a'])
    assert.deepEqual(await ids(stored, Number.POSITIVE_INFINITY, 1), ['b'])
  })

  it('says only what is due by the time asked, and nothing of a session with no life', async () => {
    const stored = new InMemoryStore()
    await stored.set('soon', 'Cart', snapshot, { ttlSeconds: 1 })
    await stored.set('later', 'Cart', snapshot, { ttlSeconds: 600 })
    await stored.set('never', 'Cart', snapshot)
    assert.deepEqual(await ids(stored, Date.now() + 5000), ['soon'])
    assert.deepEqual(await ids(stored), ['soon', 'later'])
    assert.equal(await stored.expiresAt('never'), Number.POSITIVE_INFINITY)
  })

  it('is mended when a session is given a shorter life than the rest', async () => {
    const stored = new InMemoryStore()
    await stored.set('a', 'Cart', snapshot, { ttlSeconds: 600 })
    await stored.set('b', 'Cart', snapshot, { ttlSeconds: 600 })
    await stored.set('short', 'Cart', snapshot, { ttlSeconds: 10 })
    assert.deepEqual(await ids(stored), ['short', 'a', 'b'])
  })

  it('keeps a session that is due until it is deleted, and drops it a day later', async (t) => {
    t.mock.timers.enable({ apis: ['Date'] })
    const stored = new InMemoryStore()
    await stored.set('s', 'Cart', snapshot, { ttlSeconds: 60 })
    t.mock.timers.tick(61_000)
    assert.deepEqual(await stored.get('s', 'Cart'), snapshot)
    assert.deepEqual(await ids(stored, Date.now()), ['s'])
    t.mock.timers.tick(STORE_GRACE_SECONDS * 1000)
    assert.equal(await stored.get('s', 'Cart'), null)
    assert.deepEqual(await ids(stored), [])
  })

  it('moves a session to its new id with the time it was due', async () => {
    const stored = new InMemoryStore()
    await stored.set('old', 'Cart', snapshot, { ttlSeconds: 60 })
    const due = await stored.expiresAt('old')
    await stored.renameSession('old', 'new')
    assert.equal(await stored.expiresAt('new'), due)
    assert.deepEqual(await ids(stored), ['new'])
  })
})

describe('with sessions in Redis', { skip: !process.env.REDIS_URL }, () => {
  it('a session whose time comes is deleted and said to have ended', async () => {
    const prefix = `stator-test-expiry:${process.pid}:${Math.random().toString(36).slice(2, 8)}`
    const stored = new RedisStore(process.env.REDIS_URL ?? '', prefix)
    try {
      const app = await started(1, stored)
      await app.add('one')
      await app.add('two')
      assert.equal(app.admin().open.length, 2)
      await sleep(700)
      await app.add('two')

      await sleep(700)
      await app.store.persistence.settled()
      assert.equal(await stored.get('one', 'Cart'), null)
      assert.notEqual(await stored.get('two', 'Cart'), null)
      assert.deepEqual(app.admin().gone, ['expired'])
      assert.deepEqual(
        (await stored.sessionsDue(Number.POSITIVE_INFINITY, 10)).map((s) => s.id),
        ['two'],
      )
      app.store.stopReleasing()
      await stored.deleteSession('two')
    } finally {
      await stored.close()
    }
  })
})

describe('a session store', () => {
  it('is refused when it lacks something a session store must do', () => {
    for (const method of ['renameSession', 'expiresAt', 'sessionIds', 'sessionsDue'] as const) {
      const stored = new InMemoryStore()
      ;(stored as unknown as Record<string, unknown>)[method] = undefined
      assert.throws(
        () => new MachineStore([Cart] as AnyMachineDef[], stored),
        new RegExp(`the session store has no ${method}\\(\\) method`),
      )
    }
  })

  it('is taken as the app configured it, by a store built over another', () => {
    const stored = new InMemoryStore()
    const first = new MachineStore([Cart] as AnyMachineDef[], stored)
    const second = new MachineStore([Cart] as AnyMachineDef[], first.persistence)
    assert.equal(second.persistence.inner, stored)
    first.stopReleasing()
    second.stopReleasing()
  })
})
