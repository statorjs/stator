import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  browserAllowed,
  defineMachine,
  events,
  instanceId,
  keyOf,
  machineNameOf,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'
import { wireAppEffects } from '../src/server/effects.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemoryStore } from '../src/server/store.ts'

/**
 * A shared machine with a key has an instance per key. `Machine.at(key)`
 * names one, it starts when something first reaches it, and its effects and
 * timers are its own.
 */

const schema = <I, O>(check: (raw: unknown) => O | undefined): StandardSchemaV1<I, O> => ({
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (raw) => {
      const value = check(raw)
      return value === undefined ? { issues: [{ message: 'no such key' }] } : { value }
    },
  },
})
const OrgId = schema<string, string>((raw) =>
  typeof raw === 'string' && /^[a-z]+$/.test(raw) ? raw : undefined,
)
/** A numeric id, taken as the string a URL carries or as the number. */
const DocId = schema<string | number, number>((raw) =>
  /^\d+$/.test(String(raw)) ? Number(raw) : undefined,
)

const Orders = defineMachine({
  name: 'Orders',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: { org: string } | undefined, key: string) => claims?.org === key,
  events: events({
    ADD: browserAllowed(),
    LOADED: serverOnly<{ from: string }>(),
    CLOSE: serverOnly<Record<never, never>>(),
  }),
  context: { count: 0, loadedFor: '' },
  initial: 'loading',
  states: {
    loading: {
      entry: async (_ctx, meta) => ({ type: 'LOADED' as const, from: String(meta.key) }),
      on: {
        LOADED: {
          to: 'open',
          do: (ctx, ev) => {
            ctx.loadedFor = ev.from
          },
        },
      },
    },
    open: {
      after: [{ delay: 20, send: { type: 'CLOSE' as const } }],
      on: {
        ADD: (ctx) => {
          ctx.count += 1
        },
        CLOSE: { to: 'closed' },
      },
    },
    closed: {},
  },
  selectors: { count: (ctx) => ctx.count },
})

const Docs = defineMachine({
  name: 'Docs',
  lifecycle: 'shared',
  key: DocId,
  events: events({ TOUCH: serverOnly() }),
  context: { touches: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        TOUCH: (ctx) => {
          ctx.touches += 1
        },
      },
    },
  },
})

const Single = defineMachine({
  name: 'Single',
  lifecycle: 'shared',
  events: events({ PING: serverOnly() }),
  context: { pings: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        PING: (ctx) => {
          ctx.pings += 1
        },
      },
    },
  },
})

async function boot() {
  const store = new MachineStore([Orders, Docs, Single], new InMemoryStore())
  wireAppEffects(store)
  await store.bootSharedMachines()
  return store
}

const contextOf = (store: MachineStore, id: string) =>
  store.sharedInstance(id)?.actor.getSnapshot().context as Record<string, unknown> | undefined
const stateOf = (store: MachineStore, id: string) =>
  store.sharedInstance(id)?.actor.getSnapshot().value.at(-1)
const settle = (ms = 5) => new Promise((r) => setTimeout(r, ms))

describe('an instance id', () => {
  it('is the machine, and the key after it for a machine with one', () => {
    assert.equal(instanceId('Orders'), 'Orders')
    assert.equal(instanceId('Orders', 'acme'), 'Orders["acme"]')
    assert.equal(instanceId('Docs', 42), 'Docs[42]')
    assert.notEqual(instanceId('Docs', 42), instanceId('Docs', '42'))
  })

  it('comes apart again', () => {
    for (const [name, key] of [
      ['Orders', 'acme'],
      ['Docs', 42],
      ['Odd', 'a]["b'],
    ] as const) {
      const id = instanceId(name, key)
      assert.equal(machineNameOf(id), name)
      assert.equal(keyOf(id), key)
    }
    assert.equal(machineNameOf('Single'), 'Single')
    assert.equal(keyOf('Single'), undefined)
    assert.equal(keyOf('Docs[{"a":1}]'), undefined)
  })
})

describe('a machine with a key', () => {
  it('has no instance until something reaches one', async () => {
    const store = await boot()
    assert.equal(store.sharedInstance('Orders'), undefined)
    assert.equal(store.sharedInstance('Orders["acme"]'), undefined)
    assert.ok(store.sharedInstance('Single'))
  })

  it('starts an instance for the key an event is sent to, and keeps instances apart', async () => {
    const store = await boot()
    // Each instance opens once its entry effect has loaded it.
    await store.reachLoaded(Orders, 'acme')
    await store.reachLoaded(Orders, 'globex')
    await settle()
    await dispatchShared(store, Orders.at('acme'), { type: 'ADD' })
    await dispatchShared(store, Orders.at('acme'), { type: 'ADD' })
    await dispatchShared(store, Orders.at('globex'), { type: 'ADD' })
    assert.equal(contextOf(store, 'Orders["acme"]')?.count, 2)
    assert.equal(contextOf(store, 'Orders["globex"]')?.count, 1)
  })

  it('hands an effect the key of its instance, and delivers the completion to it', async () => {
    const store = await boot()
    await store.reachLoaded(Orders, 'acme')
    await store.reachLoaded(Orders, 'globex')
    await settle()
    assert.equal(contextOf(store, 'Orders["acme"]')?.loadedFor, 'acme')
    assert.equal(contextOf(store, 'Orders["globex"]')?.loadedFor, 'globex')
  })

  it('runs a timer for each instance on its own', async () => {
    const store = await boot()
    await store.reachLoaded(Orders, 'acme')
    await settle(15)
    await store.reachLoaded(Orders, 'globex')
    await settle(15)
    assert.equal(stateOf(store, 'Orders["acme"]'), 'closed')
    assert.equal(stateOf(store, 'Orders["globex"]'), 'open')
    await settle(25)
    assert.equal(stateOf(store, 'Orders["globex"]'), 'closed')
  })

  it('names an instance by the key its schema gives: a number stays a number', async () => {
    const store = await boot()
    await dispatchShared(store, Docs.at('42'), { type: 'TOUCH' })
    await dispatchShared(store, Docs.at(42), { type: 'TOUCH' })
    assert.equal(contextOf(store, 'Docs[42]')?.touches, 2)
    assert.equal(store.sharedInstance('Docs["42"]'), undefined)
  })

  it('refuses a key that does not fit, and starts nothing', async () => {
    const store = await boot()
    const result = await dispatchShared(store, Orders.at('Not An Org'), { type: 'ADD' })
    assert.deepStrictEqual(result, {
      committed: false,
      refusal: { code: 'invalid', source: 'schema', message: 'key: no such key' },
    })
    assert.deepStrictEqual(await store.reachLoaded(Orders, 7), { refused: 'no such key' })
  })

  it('is not sent to without a key', async () => {
    const store = await boot()
    await assert.rejects(
      dispatchShared(store, Orders as never, { type: 'ADD' } as never),
      /has a key, so an event goes to one of its instances: dispatch\(Machine\.at\(key\), event\)/,
    )
  })

  it('answers what the event did, as a machine with one instance does', async () => {
    const store = await boot()
    await dispatchShared(store, Orders.at('acme'), { type: 'ADD' })
    await settle()
    assert.deepStrictEqual(await dispatchShared(store, Orders.at('acme'), { type: 'ADD' }), {
      committed: true,
    })
    assert.deepStrictEqual(await dispatchShared(store, Single, { type: 'PING' }), {
      committed: true,
    })
  })
})

describe('declaring a key', () => {
  const base = { events: events({}), context: {}, initial: 'a', states: { a: {} } }

  it('gives the machine at(key), and a machine without one has none', () => {
    assert.equal(typeof Orders.at, 'function')
    assert.equal('at' in Single, false)
    const at = Orders.at('acme')
    assert.equal(at.def, Orders)
    assert.equal(at.key, 'acme')
  })

  it('is refused on a session machine', () => {
    assert.throws(
      () => defineMachine({ ...base, name: 'Mine', lifecycle: 'session', key: OrgId } as never),
      /declares a key but is session-lifecycle/,
    )
  })

  it('must be a schema', () => {
    assert.throws(
      () => defineMachine({ ...base, name: 'Odd', lifecycle: 'shared', key: 'org' } as never),
      /has a key that is not a schema/,
    )
  })

  it('refuses a [ in a machine name', () => {
    assert.throws(
      () => defineMachine({ ...base, name: 'A[b]', lifecycle: 'shared' } as never),
      /has a \[ in its name/,
    )
  })

  it('cannot be a peer or take part in a subscription yet', () => {
    const Reader = defineMachine({
      ...base,
      name: 'Reader',
      lifecycle: 'shared',
      peers: [Orders],
    } as never)
    assert.throws(
      () => new MachineStore([Orders, Reader], new InMemoryStore()),
      /names "Orders" in peers, and "Orders" has a key/,
    )
  })
})
