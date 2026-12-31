import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineFlow, to } from '../src/engine/flow.ts'
import { browserAllowed, defineMachine, events, serverOnly } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { sendToShared } from '../src/server/shared-dispatch.ts'
import type { SharedStore } from '../src/server/shared-store.ts'
import { InMemoryStore } from '../src/server/store.ts'

/**
 * A flow from one shared machine to another. A machine that does not commit
 * what a flow sent it is not treated as changed.
 */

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

describe('a flow between shared machines', () => {
  it('a machine that refuses what it was sent is not saved', async () => {
    const Source = defineMachine({
      name: 'TouchSource',
      lifecycle: 'shared',
      access: () => true,
      persist: true,
      events: events({ GO: browserAllowed() }),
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
      events: events({ NOTED: serverOnly() }),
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
      selectors: { seen: (ctx) => ctx.seen },
    })
    const sharedStore = recordingAppStore()
    const note = defineFlow({
      from: Source,
      event: 'went',
      send: () => to(Sink, { type: 'NOTED' }),
    })
    const store = new MachineStore([Source, Sink] as never, new InMemoryStore(), {
      sharedStore,
      flows: [{ name: 'test.note', flow: note }],
    })
    await store.bootSharedMachines()

    await sendToShared(store, Source as never, { type: 'GO' })
    assert.deepStrictEqual([...sharedStore.saved].sort(), ['TouchSink', 'TouchSource'])

    sharedStore.saved.length = 0
    await sendToShared(store, Source as never, { type: 'GO' })
    assert.deepStrictEqual(sharedStore.saved, ['TouchSource'])
  })
})
