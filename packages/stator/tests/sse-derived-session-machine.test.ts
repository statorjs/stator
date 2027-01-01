import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { defineRoute } from '../src/server/routing.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { fanOut, registerConnection, unregisterConnection } from '../src/server/sse.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import { waitFor } from './helpers/mocks.ts'
import { payload } from './helpers/payload.ts'

const Units = defineMachine({
  name: 'UnitsMachine',
  lifecycle: 'session',
  events: events({ USE: browserAllowed(payload<{ unit: 'C' | 'F' }>()) }),
  context: { unit: 'C' as 'C' | 'F' },
  initial: 'ready',
  states: {
    ready: {
      on: {
        USE: (ctx, ev) => {
          ctx.unit = ev.unit
        },
      },
    },
  },
  selectors: { unit: (ctx) => ctx.unit },
})

// Holds no state of its own that changes: what it shows derives from its peer.
const Label = defineMachine({
  name: 'LabelMachine',
  lifecycle: 'session',
  events: events({ NOOP: browserAllowed() }),
  peers: [Units],
  context: { degrees: 20 },
  initial: 'ready',
  states: { ready: {} },
  selectors: {
    text: (ctx, { peers }) =>
      peers.UnitsMachine.unit === 'C' ? `${ctx.degrees}°C` : `${ctx.degrees * 1.8 + 32}°F`,
  },
})

describe('SSE: a live page bound only to a machine that derives from a session machine', () => {
  it('is patched when the machine it derives from changes', async () => {
    const store = new MachineStore([Units, Label] as never, new InMemoryStore())
    await store.bootSharedMachines()

    // The page's long-lived connection: it binds LabelMachine and nothing else.
    const pageRuntime = new SessionRuntime('s1', store)
    await pageRuntime.loadGraph([Label] as never)
    const label = pageRuntime.proxyFor('LabelMachine') as never
    const renderState = createRenderState('s1', 'GET /label')
    runInRender(
      renderState,
      () => html`<p>${read(label, (m) => (m as unknown as { text: string }).text)}</p>`,
    )
    const sent: string[] = []
    const conn = registerConnection({
      sessionId: 's1',
      routeKey: 'GET /label',
      route: defineRoute({ machines: [Label] as never, live: true, render: () => html`<p></p>` }),
      request: {} as never,
      runtime: pageRuntime,
      renderState,
      send: async (data) => {
        sent.push(data)
      },
    })

    try {
      // An event POST runs in its own runtime, persists, then fans out.
      const postRuntime = new SessionRuntime('s1', store)
      await postRuntime.loadGraph([Units] as never)
      const touched = postRuntime.processEvent('UnitsMachine', { type: 'USE', unit: 'F' })
      await postRuntime.persistTouched(touched)
      postRuntime.dispose()
      await fanOut(touched, { sessionId: 's1' })

      await waitFor(() => assert.ok(sent.length > 0), { timeout: 300 }).catch(() => {})
      assert.equal(sent.length, 1, 'the page was sent nothing')
      assert.match(sent[0]!, /68°F/)
    } finally {
      unregisterConnection(conn.id)
      pageRuntime.dispose()
    }
  })
})
