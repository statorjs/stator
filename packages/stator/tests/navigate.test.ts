import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import pino from 'pino'
import { defineFlow, to } from '../src/engine/flow.ts'
import {
  browserAllowed,
  createActor,
  defineMachine,
  events,
  serverOnly,
} from '../src/engine/index.ts'
import { wireAppEffects } from '../src/server/effects.ts'
import { buildHonoApp } from '../src/server/http.ts'
import { logger, setLogLevel } from '../src/server/logger.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { type DiscoveredRoute, sortRoutes } from '../src/server/route-discovery.ts'
import { defineRoute } from '../src/server/routing.ts'
import { appSecret } from '../src/server/secret.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'

/**
 * A transition can say where the page that asked goes once it has committed.
 * The page that asked is the one whose event led to the transition, straight
 * away or through an effect that completed later.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function fixture(lifecycle: 'session' | 'shared') {
  const DeskEvents = events({
    LEAVE: browserAllowed(),
    STAY: browserAllowed(),
    SAVE: browserAllowed(),
    SAVED: serverOnly<{ id: number }>(),
    CHAIN: browserAllowed(),
    CHAINED: serverOnly<Record<never, never>>(),
    HAND: browserAllowed(),
    HAND_AND_GO: browserAllowed(),
  })
  /** Told by a flow, and says where the page goes. */
  const Shelf = defineMachine({
    name: 'Shelf',
    lifecycle,
    events: events({ TAKE: serverOnly<Record<never, never>>() }),
    context: { taken: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          TAKE: {
            do: (ctx) => {
              ctx.taken += 1
            },
            navigate: '/shelf',
          },
        },
      },
    },
    selectors: {},
  })
  const Desk = defineMachine({
    name: 'Desk',
    lifecycle,
    ...(lifecycle === 'shared' ? { access: () => true } : {}),
    events: DeskEvents,
    emits: ['handed'],
    context: { saves: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          LEAVE: { navigate: '/elsewhere' },
          STAY: { navigate: () => undefined },
          SAVE: {
            do: (ctx) => {
              ctx.saves += 1
            },
            effect: async (ctx): Promise<typeof DeskEvents> => {
              await sleep(10)
              return { type: 'SAVED', id: ctx.saves }
            },
          },
          SAVED: { navigate: (_ctx, ev) => `/saved/${ev.id}` },
          // An effect whose completion starts another: the page that asked
          // first is still the one answered.
          CHAIN: { effect: async (): Promise<typeof DeskEvents> => ({ type: 'CHAINED' }) },
          CHAINED: { effect: async (): Promise<typeof DeskEvents> => ({ type: 'SAVED', id: 99 }) },
          HAND: { emit: 'handed' },
          HAND_AND_GO: { emit: 'handed', navigate: '/own' },
        },
      },
    },
    selectors: { saves: (ctx) => ctx.saves },
  })
  const handOver = defineFlow({
    from: Desk,
    event: 'handed',
    send: () => to(Shelf, { type: 'TAKE' }),
  })
  const store = new MachineStore([Desk, Shelf], new InMemoryStore(), {
    flows: [{ name: 'test.handOver', flow: handOver }],
  })
  wireAppEffects(store)
  const page: DiscoveredRoute = {
    urlPath: '/desk',
    paramNames: [],
    filePath: '<test>/desk',
    GET: defineRoute({
      live: true,
      machines: [Desk],
      render: (_ctx, _request, [desk]) =>
        html`<!doctype html><html><body><p>${read(desk, (d: any) => d.saves)}</p></body></html>`,
    }),
  }
  return { Desk, store, page }
}

async function appOf(f: ReturnType<typeof fixture>) {
  await f.store.bootSharedMachines()
  const app = await buildHonoApp({
    routes: sortRoutes([f.page]),
    store: f.store,
    secret: appSecret(undefined),
  })
  const first = await app.fetch(new Request('http://localhost/desk'))
  assert.equal(first.status, 200)
  // A page that reads only a shared machine is given no session. The browser
  // gets one from the first thing it sends, which here is an event.
  const opening =
    first.headers.getSetCookie().length > 0
      ? first
      : await app.fetch(
          new Request('http://localhost/__events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Stator-Route': 'GET /desk' },
            body: JSON.stringify({ machine: 'Desk', event: { type: 'STAY' } }),
          }),
        )
  const cookie = opening.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .at(-1)
  assert.ok(cookie, 'the browser holds a session')
  const send = async (type: string, client?: string) => {
    const res = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /desk',
          Cookie: cookie,
          ...(client ? { 'X-Stator-Client': client } : {}),
        },
        body: JSON.stringify({ machine: 'Desk', event: { type } }),
      }),
    )
    return (await res.json()) as {
      committed: boolean
      started?: boolean
      directives: { type: string; to?: string }[]
    }
  }
  /** A page's live connection, and what it has been sent so far. */
  const connect = async (client: string) => {
    const abort = new AbortController()
    const res = await app.fetch(
      new Request(
        `http://localhost/__sse?route=${encodeURIComponent('GET /desk')}&client=${client}`,
        {
          headers: { Cookie: cookie },
          signal: abort.signal,
        },
      ),
    )
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    // One read is asked for at a time and kept until it answers, so a chunk
    // that arrives after a wait gave up is not lost.
    let pending: ReturnType<typeof reader.read> | undefined
    const until = async (enough: (text: string) => boolean, ms = 1000) => {
      const deadline = Date.now() + ms
      while (!enough(buffer) && Date.now() < deadline) {
        pending ??= reader.read()
        const next = await Promise.race([pending, sleep(50).then(() => null)])
        if (!next) continue
        pending = undefined
        if (next.done) break
        buffer += decoder.decode(next.value, { stream: true })
      }
      return buffer
    }
    await until((text) => text.includes('data: '))
    return {
      until,
      close: () => {
        abort.abort()
        reader.cancel().catch(() => {})
      },
    }
  }
  return { app, send, connect }
}

describe('navigate on a transition: the engine', () => {
  it('reports where the transition sends the page, and nothing when it names nowhere', () => {
    const actor = createActor(fixture('session').Desk)
    actor.start()
    assert.deepEqual(actor.send({ type: 'LEAVE' }), { committed: true, navigate: '/elsewhere' })
    assert.deepEqual(actor.send({ type: 'STAY' }), { committed: true })
  })
})

for (const lifecycle of ['session', 'shared'] as const) {
  describe(`navigate on a transition: a ${lifecycle} machine`, () => {
    it('answers the page that sent the event', async () => {
      const { send } = await appOf(fixture(lifecycle))
      const answer = await send('LEAVE', 'tab-a')
      assert.equal(answer.committed, true)
      // Nothing is still being done, so a form that sent it resets.
      assert.equal(answer.started, undefined)
      assert.deepEqual(answer.directives, [{ type: 'navigate', to: '/elsewhere' }])
      assert.deepEqual((await send('STAY', 'tab-a')).directives, [])
    })

    it('answers the page with where a transition a flow led to said to go', async () => {
      const { send } = await appOf(fixture(lifecycle))
      assert.deepEqual((await send('HAND')).directives, [{ type: 'navigate', to: '/shelf' }])
    })

    it("answers with the event's own transition when it and a flow's both name somewhere", async () => {
      const { send } = await appOf(fixture(lifecycle))
      assert.deepEqual((await send('HAND_AND_GO')).directives, [{ type: 'navigate', to: '/own' }])
    })

    it("sends the page that asked on when its event's effect completes, and no other page", async () => {
      const { send, connect } = await appOf(fixture(lifecycle))
      const asked = await connect('tab-a')
      const other = await connect('tab-b')
      try {
        const answer = await send('SAVE', 'tab-a')
        // The effect is still working, so a form that sent it keeps what was typed.
        assert.equal(answer.started, true)
        assert.deepEqual(answer.directives, [])
        assert.match(await asked.until((t) => t.includes('navigate')), /"to":"\/saved\/1"/)
        await sleep(40)
        assert.doesNotMatch(await other.until(() => false, 60), /navigate/)
      } finally {
        asked.close()
        other.close()
      }
    })

    it('still answers the page that asked first when one effect leads to another', async () => {
      const { send, connect } = await appOf(fixture(lifecycle))
      const asked = await connect('tab-a')
      try {
        await send('CHAIN', 'tab-a')
        assert.match(await asked.until((t) => t.includes('navigate')), /"to":"\/saved\/99"/)
      } finally {
        asked.close()
      }
    })

    it('sends nobody anywhere when the page that asked has gone, and says so in dev', async () => {
      const { send, connect } = await appOf(fixture(lifecycle))
      const other = await connect('tab-b')
      const lines: { msg?: string; machine?: string; event?: string }[] = []
      const stream = (logger as unknown as Record<symbol, { write: (s: string) => void }>)[
        pino.symbols.streamSym
      ]!
      mock.method(stream, 'write', (line: string) => {
        lines.push(JSON.parse(line))
        return true
      })
      setLogLevel('error')
      try {
        await send('SAVE', 'tab-a')
        await sleep(60)
        assert.doesNotMatch(await other.until(() => false, 60), /navigate/)
        const report = lines.find((l) => /holds no live connection/.test(l.msg ?? ''))
        assert.ok(report, JSON.stringify(lines))
        assert.match(report.msg!, /must be `\/\/ @stator live`/)
        assert.equal(report.event, 'SAVED')
      } finally {
        mock.restoreAll()
        setLogLevel('silent')
        other.close()
      }
    })
  })
}

describe('navigate on a transition: an event with no page behind it', () => {
  it('reports it to server code that dispatched, and moves no page', async () => {
    const f = fixture('shared')
    const { connect } = await appOf(f)
    const page = await connect('tab-a')
    try {
      const result = await dispatchShared(f.store, f.Desk, { type: 'LEAVE' })
      assert.equal(result.navigate, '/elsewhere')
      await dispatchShared(f.store, f.Desk, { type: 'SAVE' })
      await sleep(60)
      assert.doesNotMatch(await page.until(() => false, 60), /navigate/)
    } finally {
      page.close()
    }
  })
})
