import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { sendToShared } from '../src/server/shared-dispatch.ts'
import type { SharedStore } from '../src/server/shared-store.ts'
import { InMemoryStore } from '../src/server/store.ts'

/**
 * App→app subscription delivery: an emit from one shared machine sends an event
 * to another in the same synchronous pass. These pin the two properties the
 * session path already had — a cycle aborts with a trail instead of a stack
 * overflow, and a subscriber that does not commit is not treated as changed.
 */

function appCycle() {
  const A: any = defineMachine({
    name: 'AppCycleA',
    lifecycle: 'shared',
    access: () => true,
    events: events({ GO: null, PONGED: null }),
    emits: { ping: { payload: () => ({}) } },
    context: {},
    initial: 'idle',
    states: { idle: { on: { GO: { emit: 'ping' }, PONGED: { emit: 'ping' } } } },
    selectors: {},
  })
  const B = defineMachine({
    name: 'AppCycleB',
    lifecycle: 'shared',
    access: () => true,
    events: events({ PINGED: null }),
    emits: { pong: { payload: () => ({}) } },
    context: {},
    initial: 'idle',
    states: { idle: { on: { PINGED: { emit: 'pong' } } } },
    subscribes: [{ from: A, event: 'ping', dispatch: 'PINGED' }],
    selectors: {},
  })
  const AClosed = defineMachine({
    ...(A as object),
    subscribes: [{ from: B, event: 'pong', dispatch: 'PONGED' }],
  } as never)
  return { A: AClosed as unknown as typeof B, B }
}

/** An SharedStore that records which machines were saved. */
function recordingAppStore(): SharedStore & { saved: string[] } {
  const blobs = new Map<string, unknown>()
  const saved: string[] = []
  return {
    saved,
    async loadAppMachine(name) {
      return blobs.get(name) ?? null
    },
    async saveAppMachine(name, snapshot) {
      saved.push(name)
      blobs.set(name, snapshot)
    },
  } as SharedStore & { saved: string[] }
}

describe('app→app subscription delivery', () => {
  it('a cascade cycle aborts with a named trail, not a stack overflow', async () => {
    const { A, B } = appCycle()
    const store = new MachineStore([A, B] as never, new InMemoryStore())
    await store.bootSharedMachines()

    await assert.rejects(
      () => sendToShared(store, A as never, { type: 'GO' }),
      /emit cascade exceeded .* hops[\s\S]*AppCycleA —ping→ AppCycleB/,
    )
  })

  it('a later cascade is not charged for an aborted one', async () => {
    const { A, B } = appCycle()
    const store = new MachineStore([A, B] as never, new InMemoryStore())
    await store.bootSharedMachines()

    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        () => sendToShared(store, A as never, { type: 'GO' }),
        /emit cascade exceeded/,
      )
    }
  })

  it('a subscriber that refuses is not persisted', async () => {
    const Source = defineMachine({
      name: 'TouchSource',
      lifecycle: 'shared',
      access: () => true,
      persist: true,
      events: events({ GO: null }),
      emits: { went: { payload: () => ({}) } },
      context: { sent: 0 },
      initial: 'idle',
      states: {
        idle: {
          on: {
            GO: {
              do: (ctx) => {
                ctx.sent += 1
              },
              emit: 'went',
            },
          },
        },
      },
      selectors: {},
    })
    const Sink = defineMachine({
      name: 'TouchSink',
      lifecycle: 'shared',
      access: () => true,
      persist: true,
      events: events({ NOTED: null }),
      context: { seen: 0 },
      initial: 'idle',
      states: {
        idle: {
          on: {
            NOTED: {
              // Takes the first delivery, refuses every one after it.
              when: (ctx) => ctx.seen === 0,
              do: (ctx) => {
                ctx.seen += 1
              },
            },
          },
        },
      },
      subscribes: [{ from: Source, event: 'went', dispatch: 'NOTED' }],
      selectors: { seen: (ctx) => ctx.seen },
    })
    const sharedStore = recordingAppStore()
    const store = new MachineStore([Source, Sink] as never, new InMemoryStore(), { sharedStore })
    await store.bootSharedMachines()

    await sendToShared(store, Source as never, { type: 'GO' })
    assert.deepStrictEqual([...sharedStore.saved].sort(), ['TouchSink', 'TouchSource'])

    sharedStore.saved.length = 0
    await sendToShared(store, Source as never, { type: 'GO' })
    assert.deepStrictEqual(sharedStore.saved, ['TouchSource'])
  })
})
