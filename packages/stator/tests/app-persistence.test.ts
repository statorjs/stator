import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineFlow, to } from '../src/engine/flow.ts'
import { browser, defineMachine, events } from '../src/server/define-machine.ts'
import { wireAppEffects } from '../src/server/effects.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemorySharedStore } from '../src/server/shared-store.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { waitFor } from './helpers/mocks.ts'
import { payload } from './helpers/payload.ts'

type TallyEvents = { type: 'BUMP'; by: number } | { type: 'SETTLED'; total: number }

function makeTally(opts?: { persist?: boolean }) {
  return defineMachine({
    name: 'TallyMachine',
    lifecycle: 'shared',
    access: () => true,
    persist: opts?.persist ?? true,
    events: events({
      BUMP: browser(payload<{ by: number }>()),
      SETTLED: browser(payload<{ total: number }>()),
    }),
    context: { count: 0, settled: 0 },
    initial: 'ready',
    states: {
      ready: {
        on: {
          BUMP: (ctx, ev) => {
            ctx.count += ev.by
          },
          SETTLED: (ctx, ev) => {
            ctx.settled = ev.total
          },
        },
      },
    },
    selectors: { count: (ctx) => ctx.count },
  })
}

describe('shared-machine persistence', () => {
  it('rejects persist: true on a session machine at define time', () => {
    assert.throws(
      () =>
        defineMachine({
          name: 'Bad',
          lifecycle: 'session',
          persist: true,
          context: { n: 0 },
          initial: 'idle',
          states: { idle: {} },
          selectors: {},
        }),
      /persist: true but is session-lifecycle/,
    )
  })

  it('persists on dispatch and hydrates on the next boot', async () => {
    const sharedStore = new InMemorySharedStore()
    const Tally = makeTally()

    const store1 = new MachineStore([Tally], new InMemoryStore(), { sharedStore })
    await store1.bootSharedMachines()
    await dispatchShared(store1, Tally, { type: 'BUMP', by: 5 })
    await dispatchShared(store1, Tally, { type: 'BUMP', by: 2 })

    // "Restart": a fresh MachineStore over the same SharedStore.
    const store2 = new MachineStore([makeTally()], new InMemoryStore(), { sharedStore })
    await store2.bootSharedMachines()
    const snapshot = store2.sharedInstance('TallyMachine')!.actor.getSnapshot()
    assert.equal((snapshot.context as { count: number }).count, 7)
  })

  it('does not persist machines that did not opt in', async () => {
    const sharedStore = new InMemorySharedStore()
    const Tally = makeTally({ persist: false })

    const store1 = new MachineStore([Tally], new InMemoryStore(), { sharedStore })
    await store1.bootSharedMachines()
    await dispatchShared(store1, Tally, { type: 'BUMP', by: 5 })
    assert.equal(await sharedStore.loadAppMachine('TallyMachine'), null)

    const store2 = new MachineStore([makeTally({ persist: false })], new InMemoryStore(), {
      sharedStore,
    })
    await store2.bootSharedMachines()
    const snapshot = store2.sharedInstance('TallyMachine')!.actor.getSnapshot()
    assert.equal((snapshot.context as { count: number }).count, 0)
  })

  it('boots fresh (loudly) when the persisted snapshot is unusable', async () => {
    const sharedStore = new InMemorySharedStore()
    await sharedStore.saveAppMachine('TallyMachine', { corrupted: 'yes' })

    const store = new MachineStore([makeTally()], new InMemoryStore(), { sharedStore })
    await store.bootSharedMachines() // must not throw
    const snapshot = store.sharedInstance('TallyMachine')!.actor.getSnapshot()
    assert.equal((snapshot.context as { count: number }).count, 0)
  })

  it('persists shared machines touched via session→app subscriptions', async () => {
    const sharedStore = new InMemorySharedStore()
    const Tally = makeTally()
    const Clicker = defineMachine({
      name: 'ClickerMachine',
      lifecycle: 'session',
      events: events({ CLICK: null }),
      emits: { clicked: null },
      context: { n: 0 },
      initial: 'idle',
      states: {
        idle: {
          on: {
            CLICK: {
              do: (ctx) => {
                ctx.n += 1
              },
              emit: 'clicked',
            },
          },
        },
      },
      selectors: {},
    })
    const TallyWithSub = defineMachine({
      name: 'TallyMachine',
      lifecycle: 'shared',
      access: () => true,
      persist: true,
      events: events({
        BUMP: browser(payload<{ by: number }>()),
        SETTLED: browser(payload<{ total: number }>()),
      }),
      context: { count: 0, settled: 0 },
      initial: 'ready',
      states: {
        ready: {
          on: {
            BUMP: (ctx, ev) => {
              ctx.count += ev.by
            },
          },
        },
      },
      selectors: {},
    })
    void Tally

    const bump = defineFlow({
      from: Clicker,
      event: 'clicked',
      send: () => to(TallyWithSub, { type: 'BUMP', by: 1 }),
    })
    const store = new MachineStore([Clicker, TallyWithSub], new InMemoryStore(), {
      sharedStore,
      flows: [{ name: 'test.bump', flow: bump }],
    })
    await store.bootSharedMachines()
    const runtime = new SessionRuntime('s1', store)
    try {
      await runtime.loadGraph([Clicker])
      const touched = runtime.processEvent('ClickerMachine', { type: 'CLICK' })
      await runtime.settleFlows(touched)
      assert.equal(touched.has('TallyMachine'), true)
      await runtime.persistTouched(touched)
    } finally {
      runtime.dispose()
    }

    const saved = (await sharedStore.loadAppMachine('TallyMachine')) as {
      context: { count: number }
    }
    assert.equal(saved.context.count, 1)
  })
})

describe('app-plane effects (stage 2)', () => {
  it('runs a shared-machine effect, dispatches its completion, and persists', async () => {
    const sharedStore = new InMemorySharedStore()
    const Settler = defineMachine({
      name: 'SettlerMachine',
      lifecycle: 'shared',
      access: () => true,
      persist: true,
      events: events({
        BUMP: browser(payload<{ by: number }>()),
        SETTLED: browser(payload<{ total: number }>()),
      }),
      context: { count: 0, settled: 0 },
      initial: 'ready',
      states: {
        ready: {
          on: {
            BUMP: {
              do: (ctx, ev) => {
                ctx.count += ev.by
              },
              effect: async (ctx): Promise<TallyEvents | null> => {
                await new Promise((r) => setTimeout(r, 5))
                return { type: 'SETTLED', total: ctx.count * 10 }
              },
            },
            SETTLED: (ctx, ev) => {
              ctx.settled = ev.total
            },
          },
        },
      },
      selectors: {},
    })

    const store = new MachineStore([Settler], new InMemoryStore(), { sharedStore })
    await store.bootSharedMachines()
    wireAppEffects(store)

    await dispatchShared(store, Settler, { type: 'BUMP', by: 3 })

    await waitFor(async () => {
      const snap = store.sharedInstance('SettlerMachine')!.actor.getSnapshot()
      assert.equal((snap.context as { settled: number }).settled, 30)
    })
    // The completion's state change was persisted too.
    const saved = (await sharedStore.loadAppMachine('SettlerMachine')) as {
      context: { settled: number }
    }
    assert.equal(saved.context.settled, 30)
  })

  it('dispatch rejects session machines and unknown machines', async () => {
    const Sess = defineMachine({
      name: 'SessMachine',
      lifecycle: 'session',
      events: events({ X: null }),
      context: { n: 0 },
      initial: 'idle',
      states: { idle: {} },
      selectors: {},
    })
    const store = new MachineStore([Sess], new InMemoryStore())
    await store.bootSharedMachines()

    await assert.rejects(dispatchShared(store, Sess, { type: 'X' }), /not shared-lifecycle/)
    const Ghost = { ...Sess, name: 'GhostMachine' }
    await assert.rejects(dispatchShared(store, Ghost, { type: 'X' }), /unknown machine/)
  })
})

describe('dispatch reports committed', () => {
  it('a handled event is committed: true; an unhandled one is false', async () => {
    const { defineMachine } = await import('../src/server/define-machine.ts')
    const { MachineStore } = await import('../src/server/machine-store.ts')
    const { InMemoryStore } = await import('../src/server/store.ts')
    const { dispatchShared } = await import('../src/server/shared-dispatch.ts')
    const Gate = defineMachine({
      name: 'GateAppMachine',
      lifecycle: 'shared',
      access: () => true,
      events: events({ OPEN: browser(payload<{ key: string }>()) }),
      context: { open: false },
      initial: 'ready',
      states: {
        ready: {
          on: {
            OPEN: {
              when: (_ctx, ev) => ev.key === 'sesame',
              do: (ctx) => {
                ctx.open = true
              },
            },
          },
        },
      },
      selectors: { open: (ctx) => ctx.open },
    })
    const store = new MachineStore([Gate], new InMemoryStore())
    await store.bootSharedMachines()

    const dropped = await dispatchShared(store, Gate, { type: 'OPEN', key: 'wrong' })
    assert.equal(dropped.committed, false)

    const opened = await dispatchShared(store, Gate, { type: 'OPEN', key: 'sesame' })
    assert.equal(opened.committed, true)
  })
})
