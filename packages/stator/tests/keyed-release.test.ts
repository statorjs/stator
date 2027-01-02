import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  browserAllowed,
  defineMachine,
  events,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'
import { wireAppEffects } from '../src/server/effects.ts'
import { buildHonoApp } from '../src/server/http.ts'
import { MAX_INSTANCES_PER_MACHINE, MachineStore } from '../src/server/machine-store.ts'
import { type DiscoveredRoute, sortRoutes } from '../src/server/route-discovery.ts'
import { defineRoute } from '../src/server/routing.ts'
import { appSecret } from '../src/server/secret.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemorySharedStore } from '../src/server/shared-store.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'

/**
 * An instance of a machine with a key is kept while it is needed and let go
 * after. What brings it back is its saved snapshot, or its `load`.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const Name: StandardSchemaV1<string, string> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (raw) =>
      typeof raw === 'string' && /^[a-z]+$/.test(raw)
        ? { value: raw }
        : { issues: [{ message: 'no such key' }] },
  },
}

const IDLE = 60

function fixture() {
  const loads: string[] = []
  const table: Record<string, number> = { acme: 10, globex: 20 }
  /** Brought back by `load`, from a table the machine writes through to. */
  const Stock = defineMachine({
    name: 'Stock',
    lifecycle: 'shared',
    key: Name,
    access: () => true,
    idle: IDLE,
    load: async (key) => {
      loads.push(key)
      return table[key] === undefined ? undefined : { context: { count: table[key] } }
    },
    events: events({
      ADD: browserAllowed(),
      SLOW: browserAllowed(),
      DONE: serverOnly(),
      NOTE: browserAllowed(),
    }),
    context: { count: 0, note: '' },
    initial: 'open',
    states: {
      open: {
        on: {
          ADD: {
            do: (ctx) => {
              ctx.count += 1
            },
            effect: async (ctx, _ev, meta) => {
              table[meta.key] = ctx.count
              return null
            },
          },
          NOTE: (ctx) => {
            ctx.note = 'kept in memory only'
          },
          SLOW: {
            effect: async () => {
              await sleep(IDLE * 3.5)
              return { type: 'DONE' } as const
            },
          },
          DONE: (ctx) => {
            ctx.note = 'done'
          },
        },
      },
    },
    selectors: { count: (ctx) => ctx.count },
  })
  /** Brought back from its snapshot. */
  const Tally = defineMachine({
    name: 'Tally',
    lifecycle: 'shared',
    key: Name,
    // The rule is given the key. These tests are about how long an instance
    // is kept, so it lets every key through.
    access: (claims: unknown, _key: string) => claims !== undefined,
    persist: true,
    idle: IDLE,
    events: events({ ADD: browserAllowed(), WAIT: browserAllowed(), RANG: serverOnly() }),
    context: { count: 0, rang: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          ADD: (ctx) => {
            ctx.count += 1
          },
          WAIT: { to: 'waiting' },
        },
      },
      waiting: {
        after: [{ delay: IDLE * 3, send: { type: 'RANG' } }],
        on: {
          RANG: {
            to: 'open',
            do: (ctx) => {
              ctx.rang += 1
            },
          },
        },
      },
    },
  })
  const polls: string[] = []
  /** Polls on a timer shorter than its idle time, each poll an effect. */
  const Poll = defineMachine({
    name: 'Poll',
    lifecycle: 'shared',
    key: Name,
    access: () => true,
    idle: IDLE,
    load: async () => ({ context: { polled: 0 } }),
    events: events({ NOTE: browserAllowed(), POLL: serverOnly(), POLLED: serverOnly() }),
    context: { polled: 0 },
    initial: 'waiting',
    states: {
      waiting: {
        after: [{ delay: IDLE / 4, send: { type: 'POLL' } }],
        on: {
          NOTE: () => {},
          POLL: {
            to: 'polling',
            effect: async (_ctx, _ev, meta) => {
              polls.push(meta.key)
              return { type: 'POLLED' } as const
            },
          },
        },
      },
      polling: {
        on: {
          POLLED: {
            to: 'waiting',
            do: (ctx) => {
              ctx.polled += 1
            },
          },
        },
      },
    },
  })
  /** Nothing could bring one of these back, so they are never let go. */
  const Scratch = defineMachine({
    name: 'Scratch',
    lifecycle: 'shared',
    key: Name,
    // The rule is given the key. These tests are about how long an instance
    // is kept, so it lets every key through.
    access: (claims: unknown, _key: string) => claims !== undefined,
    events: events({ ADD: browserAllowed() }),
    context: { count: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          ADD: (ctx) => {
            ctx.count += 1
          },
        },
      },
    },
  })
  const shared = new InMemorySharedStore()
  const store = new MachineStore([Stock, Tally, Scratch, Poll], new InMemoryStore(), {
    sharedStore: shared,
  })
  wireAppEffects(store)
  return { Stock, Tally, Scratch, Poll, polls, store, shared, loads, table }
}

const contextOf = (store: MachineStore, id: string) =>
  store.sharedInstance(id)?.actor.getSnapshot().context as Record<string, unknown> | undefined

describe('an instance nobody needs', () => {
  it('is let go after its idle time, and load brings it back as the table has it', async () => {
    const f = fixture()
    await dispatchShared(f.store, f.Stock.at('acme'), { type: 'ADD' })
    await dispatchShared(f.store, f.Stock.at('acme'), { type: 'NOTE' })
    assert.equal(contextOf(f.store, 'Stock["acme"]')?.count, 11)
    await sleep(IDLE * 3)
    assert.equal(f.store.sharedInstance('Stock["acme"]'), undefined)
    await dispatchShared(f.store, f.Stock.at('acme'), { type: 'ADD' })
    assert.deepEqual(f.loads, ['acme', 'acme'])
    // What was written through is back. What only the instance held is not.
    assert.deepEqual(contextOf(f.store, 'Stock["acme"]'), { count: 12, note: '' })
  })

  it('is kept for as long as something keeps reaching it', async () => {
    const f = fixture()
    for (let i = 0; i < 6; i++) {
      await dispatchShared(f.store, f.Stock.at('acme'), { type: 'NOTE' })
      await sleep(IDLE / 2)
    }
    assert.ok(f.store.sharedInstance('Stock["acme"]'))
    assert.deepEqual(f.loads, ['acme'])
  })

  it('is kept while one of its effects is running', async () => {
    const f = fixture()
    await dispatchShared(f.store, f.Stock.at('acme'), { type: 'SLOW' })
    await sleep(IDLE * 3)
    assert.ok(f.store.sharedInstance('Stock["acme"]'), 'held past its idle time')
    // The completion is delivered to the instance while it is still held.
    await sleep(IDLE * 0.7)
    assert.equal(contextOf(f.store, 'Stock["acme"]')?.note, 'done')
    // Its own effect finishing is not somebody needing it.
    await sleep(IDLE * 1.5)
    assert.equal(f.store.sharedInstance('Stock["acme"]'), undefined)
  })

  it('is let go though a timer of its own keeps firing', async () => {
    const f = fixture()
    await dispatchShared(f.store, f.Poll.at('acme'), { type: 'NOTE' })
    await sleep(IDLE * 4)
    assert.equal(f.store.sharedInstance('Poll["acme"]'), undefined)
    const polled = f.polls.length
    assert.ok(polled >= 3, 'it polled while it was held')
    await sleep(IDLE * 2)
    assert.equal(f.polls.length, polled, 'and stopped when it was let go')
  })

  it('is kept while a live page that named it is open, and let go once the page has closed', async () => {
    const f = fixture()
    const page: DiscoveredRoute = {
      urlPath: '/stock/:id',
      paramNames: ['id'],
      filePath: '<test>/stock/:id',
      GET: defineRoute({
        live: true,
        machines: (request) => [f.Stock.at(request.params.id)],
        render: (_ctx, _request, [stock]) =>
          html`<!doctype html><html><body><p>${read(stock, (s: any) => s.count)}</p></body></html>`,
      }),
    }
    const app = await buildHonoApp({
      routes: sortRoutes([page]),
      store: f.store,
      secret: appSecret(undefined),
    })
    const abort = new AbortController()
    const res = await app.fetch(
      new Request(
        `http://localhost/__sse?route=${encodeURIComponent('GET /stock/acme')}&client=tab`,
        {
          signal: abort.signal,
        },
      ),
    )
    const reader = res.body!.getReader()
    await reader.read()
    await sleep(IDLE * 4)
    assert.ok(f.store.sharedInstance('Stock["acme"]'), 'held while the page is open')
    abort.abort()
    await reader.cancel().catch(() => {})
    await sleep(IDLE * 4)
    assert.equal(f.store.sharedInstance('Stock["acme"]'), undefined)
  })

  it('is never let go when nothing could bring it back', async () => {
    const f = fixture()
    await dispatchShared(f.store, f.Scratch.at('acme'), { type: 'ADD' })
    await sleep(IDLE * 3)
    assert.equal(contextOf(f.store, 'Scratch["acme"]')?.count, 1)
  })
})

describe('an instance of a machine with a key and persist', () => {
  it('is saved under its own id, and comes back from the snapshot with everything it held', async () => {
    const f = fixture()
    await dispatchShared(f.store, f.Tally.at('acme'), { type: 'ADD' })
    await dispatchShared(f.store, f.Tally.at('acme'), { type: 'ADD' })
    await dispatchShared(f.store, f.Tally.at('globex'), { type: 'ADD' })
    assert.ok(await f.shared.load('Tally["acme"]'))
    await sleep(IDLE * 3)
    assert.equal(f.store.sharedInstance('Tally["acme"]'), undefined)
    await dispatchShared(f.store, f.Tally.at('acme'), { type: 'ADD' })
    assert.equal(contextOf(f.store, 'Tally["acme"]')?.count, 3)
    assert.equal(contextOf(f.store, 'Tally["globex"]'), undefined)
  })

  it('is read from the snapshot by a process that starts later', async () => {
    const f = fixture()
    await dispatchShared(f.store, f.Tally.at('acme'), { type: 'ADD' })
    const later = new MachineStore([f.Tally], new InMemoryStore(), { sharedStore: f.shared })
    wireAppEffects(later)
    await dispatchShared(later, f.Tally.at('acme'), { type: 'ADD' })
    assert.equal(contextOf(later, 'Tally["acme"]')?.count, 2)
  })

  it('has its timer cancelled when it is let go, and armed again with the time served when it is back', async () => {
    const f = fixture()
    await dispatchShared(f.store, f.Tally.at('acme'), { type: 'WAIT' })
    await sleep(IDLE * 2.5)
    assert.equal(f.store.sharedInstance('Tally["acme"]'), undefined, 'let go while waiting')
    await sleep(IDLE * 2)
    // The timer's time has passed with nothing in memory to hear it.
    const saved = (await f.shared.load('Tally["acme"]')) as { context: { rang: number } }
    assert.equal(saved.context.rang, 0)
    // Reaching it again finds the deadline behind it, and it fires while
    // something goes on reaching the instance.
    for (let i = 0; i < 5; i++) {
      await f.store.reachLoaded(f.Tally, 'acme')
      await sleep(IDLE / 2)
    }
    assert.equal(contextOf(f.store, 'Tally["acme"]')?.rang, 1)
  })
})

describe('idle on a definition', () => {
  const base = {
    name: 'Bad',
    lifecycle: 'shared' as const,
    // The rule is given the key. These tests are about how long an instance
    // is kept, so it lets every key through.
    access: (claims: unknown, _key: string | undefined) => claims !== undefined,
    events: events({}),
    context: {},
    initial: 'on' as const,
    states: { on: {} },
  }
  it('is for a machine with a key that something can bring back', () => {
    assert.throws(() => defineMachine({ ...base, idle: 50, persist: true }), /has no key/)
    assert.throws(() => defineMachine({ ...base, key: Name, idle: 50 }), /neither persist nor load/)
    assert.throws(
      () => defineMachine({ ...base, key: Name, persist: true, idle: 0 }),
      /not a number of milliseconds above zero/,
    )
  })
})

describe('a machine that holds as many instances as it may', () => {
  /** A key of letters for a number: a, b, … z, ba, bb, … */
  const keyOf = (n: number): string => {
    let key = ''
    let left = n
    do {
      key = String.fromCharCode(97 + (left % 26)) + key
      left = Math.floor(left / 26)
    } while (left > 0)
    return key
  }

  it('lets go the one reached longest ago to make room, when something can bring it back', async () => {
    const Many = defineMachine({
      name: 'Many',
      lifecycle: 'shared',
      key: Name,
      access: () => true,
      load: () => ({}),
      events: events({}),
      context: {},
      initial: 'on',
      states: { on: {} },
    })
    const store = new MachineStore([Many], new InMemoryStore())
    for (let n = 0; n < MAX_INSTANCES_PER_MACHINE; n++) await store.reachLoaded(Many, keyOf(n))
    const reached = await store.reachLoaded(Many, 'onemore')
    assert.ok(!('refused' in reached) && !('missing' in reached))
    assert.equal(store.sharedInstance(`Many["${keyOf(0)}"]`), undefined, 'the first one made room')
    assert.ok(store.sharedInstance(`Many["${keyOf(1)}"]`))
    store.stopReleasing()
  })

  it('refuses a new key when nothing could bring an instance back', async () => {
    const Fixed = defineMachine({
      name: 'Fixed',
      lifecycle: 'shared',
      key: Name,
      // The rule is given the key. These tests are about how long an instance
      // is kept, so it lets every key through.
      access: (claims: unknown, _key: string) => claims !== undefined,
      events: events({}),
      context: {},
      initial: 'on',
      states: { on: {} },
    })
    const store = new MachineStore([Fixed], new InMemoryStore())
    for (let n = 0; n < MAX_INSTANCES_PER_MACHINE; n++) await store.reachLoaded(Fixed, keyOf(n))
    assert.deepEqual(await store.reachLoaded(Fixed, 'onemore'), { refused: 'too many instances' })
  })
})

describe('an instance that reaches a final state', () => {
  function auctions() {
    const loads: string[] = []
    const Auction = defineMachine({
      name: 'Auction',
      lifecycle: 'shared',
      key: Name,
      // The rule is given the key. These tests are about how long an instance
      // is kept, so it lets every key through.
      access: (claims: unknown, _key: string) => claims !== undefined,
      persist: true,
      events: events({ BID: browserAllowed(), CLOSE: browserAllowed() }),
      context: { bids: 0 },
      initial: 'open',
      states: {
        open: {
          on: {
            BID: (ctx) => {
              ctx.bids += 1
            },
            CLOSE: { to: 'closed' },
          },
        },
        closed: { final: true },
      },
      selectors: { bids: (ctx) => ctx.bids },
    })
    /** One with neither `persist` nor `load`: a final state is the only way
     *  its instances are ever let go. */
    const Round = defineMachine({
      name: 'Round',
      lifecycle: 'shared',
      key: Name,
      // The rule is given the key. These tests are about how long an instance
      // is kept, so it lets every key through.
      access: (claims: unknown, _key: string) => claims !== undefined,
      events: events({ END: browserAllowed() }),
      context: {},
      initial: 'on',
      states: { on: { on: { END: { to: 'over' } } }, over: { final: true } },
    })
    const shared = new InMemorySharedStore()
    const store = new MachineStore([Auction, Round], new InMemoryStore(), { sharedStore: shared })
    wireAppEffects(store)
    return { Auction, Round, store, shared, loads }
  }
  const gone = () => sleep(400)

  it('has its snapshot deleted and leaves memory, and the next reach starts a new one', async () => {
    const f = auctions()
    await dispatchShared(f.store, f.Auction.at('vase'), { type: 'BID' })
    assert.ok(await f.shared.load('Auction["vase"]'))
    await dispatchShared(f.store, f.Auction.at('vase'), { type: 'CLOSE' })
    assert.equal(await f.shared.load('Auction["vase"]'), null)
    await gone()
    assert.equal(f.store.sharedInstance('Auction["vase"]'), undefined)
    await dispatchShared(f.store, f.Auction.at('vase'), { type: 'BID' })
    assert.deepEqual(contextOf(f.store, 'Auction["vase"]'), { bids: 1 })
  })

  it('takes nothing more while it is still held, and is not saved again', async () => {
    const f = auctions()
    await dispatchShared(f.store, f.Auction.at('vase'), { type: 'CLOSE' })
    const late = await dispatchShared(f.store, f.Auction.at('vase'), { type: 'BID' })
    assert.equal(late.committed, false)
    await gone()
    assert.equal(await f.shared.load('Auction["vase"]'), null)
  })

  it('lets go an instance of a machine that nothing else could', async () => {
    const f = auctions()
    await dispatchShared(f.store, f.Round.at('one'), { type: 'END' })
    await gone()
    assert.equal(f.store.sharedInstance('Round["one"]'), undefined)
  })

  it('is a rule of the definition: a key, and nothing more on the state', () => {
    const base = {
      name: 'Bad',
      lifecycle: 'shared' as const,
      // The rule is given the key. These tests are about how long an instance
      // is kept, so it lets every key through.
      access: (claims: unknown, _key: string | undefined) => claims !== undefined,
      events: events({ GO: browserAllowed() }),
      context: {},
      initial: 'on' as const,
    }
    assert.throws(
      () => defineMachine({ ...base, states: { on: {}, done: { final: true } } }),
      /final but has no key/,
    )
    assert.throws(
      () =>
        defineMachine({
          ...base,
          key: Name,
          states: { on: {}, done: { final: true, on: { GO: { to: 'on' } } } },
        }),
      /declares nothing more/,
    )
  })
})
