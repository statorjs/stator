// @env happy-dom
import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'
import { dispatch } from '../src/client/dispatch.ts'
import type { AnyMachineDef } from '../src/engine/index.ts'
import { advanceTimersAsync, stubGlobal, unstubAllGlobals, useFakeTimers } from './helpers/mocks.ts'

/** The identity stub a browser bundle sees for a server-machine import
 *  (see vite/stub.ts) — dispatch only reads `.name`. */
const Cart = { name: 'CartMachine' } as AnyMachineDef

afterEach(() => {
  unstubAllGlobals()
  mock.timers.reset()
})

function stubFetch(response: () => Promise<Response>) {
  const spy = mock.fn(response)
  stubGlobal('fetch', spy)
  return spy
}

describe('client dispatch (island → server wire)', () => {
  it('POSTs the machine name + event to /__events and applies returned patches', async () => {
    document.body.innerHTML = '<span data-slot="s0">old</span>'
    const spy = stubFetch(async () =>
      Response.json({
        patches: [{ target: { kind: 'slot', id: 's0' }, op: 'text', value: 'new' }],
      }),
    )

    const result = await dispatch(Cart, { type: 'ADD', productId: 'p1' } as never)
    assert.equal(result.ok, true)
    assert.equal(result.committed, true)

    const [url, init] = spy.mock.calls[0]!.arguments as unknown as [string, RequestInit]
    assert.equal(url, '/__events')
    assert.equal(init.method, 'POST')
    assert.ok((init.headers as Record<string, string>)['X-Stator-Route'])
    assert.match((init.headers as Record<string, string>)['X-Stator-Route']!, /^GET /)
    const body = JSON.parse(init.body as string)
    assert.partialDeepStrictEqual(body, {
      machine: 'CartMachine',
      event: { type: 'ADD', productId: 'p1' },
    })
    assert.equal(typeof body.eventId, 'string')
    assert.equal(document.querySelector('[data-slot="s0"]')!.textContent, 'new')
  })

  it('POSTs the key beside the machine name for Machine.at(key), as it was written', async () => {
    const spy = stubFetch(async () => Response.json({ patches: [], committed: true }))
    // What the browser bundle holds for a server machine with a key.
    const Orders = { name: 'Orders' } as AnyMachineDef & { at: (key: unknown) => never }
    Orders.at = (key) => ({ __statorMachineAt: true, def: Orders, key }) as never
    const result = await dispatch(Orders.at('42'), { type: 'ADD' } as never)
    assert.equal(result.committed, true)
    const [, init] = spy.mock.calls[0]!.arguments as unknown as [string, RequestInit]
    assert.partialDeepStrictEqual(JSON.parse(init.body as string), {
      machine: 'Orders',
      key: '42',
      event: { type: 'ADD' },
    })
  })

  it('applies directives from the response envelope', async () => {
    stubFetch(async () =>
      Response.json({
        patches: [],
        directives: [{ type: 'event', name: 'custom:done', detail: { x: 1 } }],
      }),
    )
    const seen: unknown[] = []
    window.addEventListener('custom:done', (e) => seen.push((e as CustomEvent).detail))

    await dispatch(Cart, { type: 'ADD' } as never)
    assert.deepStrictEqual(seen, [{ x: 1 }])
  })

  it('returns false on HTTP errors without throwing', async () => {
    stubFetch(async () => new Response('nope', { status: 500 }))
    const errSpy = mock.method(console, 'error', () => {})
    try {
      assert.partialDeepStrictEqual(await dispatch(Cart, { type: 'ADD' } as never), {
        ok: false,
        committed: false,
        error: { phase: 'http', status: 500 },
      })
    } finally {
      errSpy.mock.restore()
    }
  })

  it('returns false on network failures without throwing', async () => {
    stubFetch(async () => {
      throw new TypeError('network down')
    })
    const errSpy = mock.method(console, 'error', () => {})
    try {
      assert.partialDeepStrictEqual(await dispatch(Cart, { type: 'ADD' } as never), {
        ok: false,
        committed: false,
        error: { phase: 'network' },
      })
    } finally {
      errSpy.mock.restore()
    }
  })

  describe('reads the body of every answer', () => {
    function quiet<T>(fn: () => Promise<T>): Promise<T> {
      const errSpy = mock.method(console, 'error', () => {})
      return fn().finally(() => errSpy.mock.restore())
    }
    function listen(name: string): { seen: unknown[]; stop: () => void } {
      const seen: unknown[] = []
      const fn = (e: Event) => seen.push((e as CustomEvent).detail)
      window.addEventListener(name, fn)
      return { seen, stop: () => window.removeEventListener(name, fn) }
    }

    it("a 403 with a JSON error gives the server's sentence as error.message", async () => {
      stubFetch(async () =>
        Response.json({ error: 'event type "CHARGE_OK" is server-only' }, { status: 403 }),
      )
      const errors = listen('stator:dispatch-error')
      try {
        const result = await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
        assert.deepStrictEqual(result, {
          ok: false,
          committed: false,
          patchCount: 0,
          error: { phase: 'http', status: 403, message: 'event type "CHARGE_OK" is server-only' },
        })
        assert.partialDeepStrictEqual(errors.seen, [
          {
            machine: 'CartMachine',
            phase: 'http',
            status: 403,
            message: 'event type "CHARGE_OK" is server-only',
          },
        ])
      } finally {
        errors.stop()
      }
    })

    it('a 413 and a 400 carry their messages; the 400 detail stays out of the result', async () => {
      stubFetch(async () =>
        Response.json({ error: 'event body exceeds 65536 bytes' }, { status: 413 }),
      )
      const big = await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
      assert.deepStrictEqual(big.error, {
        phase: 'http',
        status: 413,
        message: 'event body exceeds 65536 bytes',
      })

      stubFetch(async () =>
        Response.json({ error: 'invalid event payload', detail: 'ZodError: …' }, { status: 400 }),
      )
      const bad = await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
      assert.deepStrictEqual(bad.error, {
        phase: 'http',
        status: 400,
        message: 'invalid event payload',
      })
    })

    it('a 500 with a text body gives no message', async () => {
      stubFetch(async () => new Response('Internal Server Error', { status: 500 }))
      const result = await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
      assert.deepStrictEqual(result.error, { phase: 'http', status: 500 })
    })

    it('a 200 whose body is not JSON resolves ok: false instead of rejecting', async () => {
      stubFetch(async () => new Response('<html>oops</html>', { status: 200 }))
      const errors = listen('stator:dispatch-error')
      try {
        const result = await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
        assert.deepStrictEqual(result, {
          ok: false,
          committed: false,
          patchCount: 0,
          error: { phase: 'http', status: 200, message: 'malformed response body' },
        })
        assert.equal(errors.seen.length, 1)
      } finally {
        errors.stop()
      }
    })

    it('a 200 whose JSON is not an object is malformed too', async () => {
      stubFetch(async () => Response.json([1, 2]))
      const result = await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
      assert.deepStrictEqual(result.error, {
        phase: 'http',
        status: 200,
        message: 'malformed response body',
      })
    })

    it('a 422 carrying a refusal is an answer: ok, not committed, no dispatch-error', async () => {
      const spy = stubFetch(async () =>
        Response.json(
          { patches: [], committed: false, refusal: { code: 'full', message: 'No seats left.' } },
          { status: 422 },
        ),
      )
      const errors = listen('stator:dispatch-error')
      const errSpy = mock.method(console, 'error', () => {})
      try {
        const result = await dispatch(Cart, { type: 'ADD' } as never)
        assert.deepStrictEqual(result, {
          ok: true,
          committed: false,
          patchCount: 0,
          refusal: { code: 'full', message: 'No seats left.' },
        })
        assert.deepStrictEqual(errors.seen, [])
        assert.equal(errSpy.mock.callCount(), 0)
        assert.equal(spy.mock.callCount(), 1)
      } finally {
        errSpy.mock.restore()
        errors.stop()
      }
    })

    it('a 422 with no refusal object is a failed request', async () => {
      stubFetch(async () => Response.json({ error: 'not admitted to this route' }, { status: 422 }))
      const errors = listen('stator:dispatch-error')
      try {
        const result = await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
        assert.deepStrictEqual(result.error, {
          phase: 'http',
          status: 422,
          message: 'not admitted to this route',
        })
        assert.equal(result.ok, false)
        assert.equal(errors.seen.length, 1)
      } finally {
        errors.stop()
      }
    })

    it('a 422 whose refusal has no string code is a failed request', async () => {
      stubFetch(async () =>
        Response.json({ committed: false, refusal: { code: 7 } }, { status: 422 }),
      )
      const result = await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
      assert.equal(result.ok, false)
      assert.deepStrictEqual(result.error, { phase: 'http', status: 422 })
    })

    it('does not retry a 4xx', async () => {
      const spy = stubFetch(async () => Response.json({ error: 'nope' }, { status: 404 }))
      await quiet(() => dispatch(Cart, { type: 'ADD' } as never))
      assert.equal(spy.mock.callCount(), 1)
    })
  })

  describe('hardening', () => {
    function listen(name: string): { seen: unknown[]; stop: () => void } {
      const seen: unknown[] = []
      const fn = (e: Event) => seen.push((e as CustomEvent).detail)
      window.addEventListener(name, fn)
      return { seen, stop: () => window.removeEventListener(name, fn) }
    }

    it('fires stator:event-sent and stator:patches-received for an island dispatch', async () => {
      document.body.innerHTML = '<span data-slot="s0">old</span>'
      const patches = [{ target: { kind: 'slot', id: 's0' }, op: 'text', value: 'new' }]
      stubFetch(async () => Response.json({ patches, committed: true }))
      const sent = listen('stator:event-sent')
      const received = listen('stator:patches-received')
      try {
        await dispatch(Cart, { type: 'ADD', productId: 'p1' } as never)
        assert.equal(sent.seen.length, 1)
        assert.partialDeepStrictEqual(sent.seen, [
          { machine: 'CartMachine', event: { type: 'ADD', productId: 'p1' } },
        ])
        assert.match((sent.seen[0] as { routeKey: string }).routeKey, /^GET \//)
        assert.equal(received.seen.length, 1)
        assert.partialDeepStrictEqual(received.seen, [{ patches, source: 'post' }])
        assert.equal(typeof (received.seen[0] as { durationMs: number }).durationMs, 'number')
      } finally {
        sent.stop()
        received.stop()
      }
    })

    it('a failed island dispatch still shows its send, and no patches-received', async () => {
      stubFetch(async () => Response.json({ error: 'nope' }, { status: 403 }))
      const sent = listen('stator:event-sent')
      const received = listen('stator:patches-received')
      const errSpy = mock.method(console, 'error', () => {})
      try {
        await dispatch(Cart, { type: 'ADD' } as never)
        assert.equal(sent.seen.length, 1)
        assert.deepStrictEqual(received.seen, [])
      } finally {
        errSpy.mock.restore()
        sent.stop()
        received.stop()
      }
    })

    it('a throwing patch is reported and the rest of the batch and the directives still apply', async () => {
      document.body.innerHTML =
        '<span data-slot="s0">a</span><span data-slot="s1">b</span><span data-slot="s2">c</span>'
      Object.defineProperty(document.querySelector('[data-slot="s1"]')!, 'textContent', {
        set() {
          throw new Error('boom')
        },
      })
      const patches = [
        { target: { kind: 'slot', id: 's0' }, op: 'text', value: 'A' },
        { target: { kind: 'slot', id: 's1' }, op: 'text', value: 'B' },
        { target: { kind: 'slot', id: 's2' }, op: 'text', value: 'C' },
      ]
      stubFetch(async () =>
        Response.json({
          patches,
          committed: true,
          directives: [{ type: 'event', name: 'custom:after', detail: 1 }],
        }),
      )
      const errors = listen('stator:patch-error')
      const applied = listen('stator:patch-applied')
      const after = listen('custom:after')
      const errSpy = mock.method(console, 'error', () => {})
      try {
        const result = await dispatch(Cart, { type: 'ADD' } as never)
        assert.deepStrictEqual(result, { ok: true, committed: true, patchCount: 3 })
        assert.equal(document.querySelector('[data-slot="s0"]')!.textContent, 'A')
        assert.equal(document.querySelector('[data-slot="s2"]')!.textContent, 'C')
        assert.equal(errors.seen.length, 1)
        const detail = errors.seen[0] as { patch: unknown; error: Error; timestamp: number }
        assert.deepStrictEqual(detail.patch, patches[1])
        assert.equal(detail.error.message, 'boom')
        assert.equal(typeof detail.timestamp, 'number')
        assert.equal(applied.seen.length, 2)
        assert.deepStrictEqual(after.seen, [1])
      } finally {
        errSpy.mock.restore()
        errors.stop()
        applied.stop()
        after.stop()
      }
    })

    it('a directive that throws does not reject dispatch()', async () => {
      stubFetch(async () =>
        Response.json({
          patches: [],
          committed: true,
          directives: [{ type: 'push-url', to: '/next' }],
        }),
      )
      const pushSpy = mock.method(history, 'pushState', () => {
        throw new Error('SecurityError')
      })
      const errSpy = mock.method(console, 'error', () => {})
      try {
        const result = await dispatch(Cart, { type: 'ADD' } as never)
        assert.deepStrictEqual(result, { ok: true, committed: true, patchCount: 0 })
        assert.equal(pushSpy.mock.callCount(), 1)
      } finally {
        pushSpy.mock.restore()
        errSpy.mock.restore()
      }
    })
  })

  it('an island dispatch fires its outcome events on window: there is no sending element', async () => {
    document.body.innerHTML = '<section></section>'
    const seen: Array<{ name: string; target: EventTarget | null; bubbled: boolean }> = []
    const section = document.querySelector('section')!
    const atWindow = (e: Event) => seen.push({ name: e.type, target: e.target, bubbled: false })
    const atSection = (e: Event) => seen.push({ name: e.type, target: e.target, bubbled: true })
    for (const name of ['stator:dispatch-refused', 'stator:dispatch-error']) {
      window.addEventListener(name, atWindow)
      section.addEventListener(name, atSection)
    }
    const errSpy = mock.method(console, 'error', () => {})
    try {
      stubFetch(async () =>
        Response.json({ committed: false, refusal: { code: 'full' } }, { status: 422 }),
      )
      await dispatch(Cart, { type: 'ADD' } as never)
      stubFetch(async () => Response.json({ error: 'nope' }, { status: 403 }))
      await dispatch(Cart, { type: 'ADD' } as never)
      assert.deepStrictEqual(seen, [
        { name: 'stator:dispatch-refused', target: window, bubbled: false },
        { name: 'stator:dispatch-error', target: window, bubbled: false },
      ])
    } finally {
      errSpy.mock.restore()
      for (const name of ['stator:dispatch-refused', 'stator:dispatch-error']) {
        window.removeEventListener(name, atWindow)
        section.removeEventListener(name, atSection)
      }
    }
  })

  /** The refusal spec's result table ("The client"), one test per row: the
   *  resolved result and which window event fires. */
  describe('the result table, row by row', () => {
    const issue = { path: ['email'], message: 'That email is already on the roster.' }

    /** Dispatch against a stubbed answer; collect both window events. */
    async function run(answer: (url?: string, init?: RequestInit) => Promise<Response>) {
      stubFetch(answer as () => Promise<Response>)
      const refused: unknown[] = []
      const errors: unknown[] = []
      const onRefused = (e: Event) => refused.push((e as CustomEvent).detail)
      const onError = (e: Event) => errors.push((e as CustomEvent).detail)
      window.addEventListener('stator:dispatch-refused', onRefused)
      window.addEventListener('stator:dispatch-error', onError)
      const errSpy = mock.method(console, 'error', () => {})
      const warnSpy = mock.method(console, 'warn', () => {})
      try {
        const result = await dispatch(Cart, { type: 'REGISTER', email: 'a@b.c' } as never)
        return { result, refused, errors }
      } finally {
        errSpy.mock.restore()
        warnSpy.mock.restore()
        window.removeEventListener('stator:dispatch-refused', onRefused)
        window.removeEventListener('stator:dispatch-error', onError)
      }
    }

    /** The detail fields a test can predict (the timestamp it cannot). */
    function withoutTimestamp(details: unknown[]): unknown[] {
      return details.map((d) => {
        const { timestamp, ...rest } = d as { timestamp: unknown }
        assert.equal(typeof timestamp, 'number')
        return rest
      })
    }

    it('200, committed: ok, committed, no refusal, no window event', async () => {
      const { result, refused, errors } = await run(async () =>
        Response.json({ patches: [], committed: true }),
      )
      assert.deepStrictEqual(result, { ok: true, committed: true, patchCount: 0 })
      assert.deepStrictEqual(refused, [])
      assert.deepStrictEqual(errors, [])
    })

    it('200, bare committed: false: ok, not committed, no refusal; dispatch-refused with no refusal', async () => {
      const { result, refused, errors } = await run(async () =>
        Response.json({ patches: [], committed: false }),
      )
      assert.deepStrictEqual(result, { ok: true, committed: false, patchCount: 0 })
      assert.equal('refusal' in result, false)
      assert.deepStrictEqual(withoutTimestamp(refused), [
        { machine: 'CartMachine', event: { type: 'REGISTER', email: 'a@b.c' } },
      ])
      assert.equal('refusal' in (refused[0] as object), false)
      assert.deepStrictEqual(errors, [])
    })

    it('a 200 never carries a refusal, even if its body has one', async () => {
      const { result, refused } = await run(async () =>
        Response.json({ patches: [], committed: false, refusal: { code: 'full' } }),
      )
      assert.deepStrictEqual(result, { ok: true, committed: false, patchCount: 0 })
      assert.equal('refusal' in (refused[0] as object), false)
    })

    it('422 with a refusal: ok, not committed, the refusal; dispatch-refused with it', async () => {
      const refusal = { code: 'duplicate', message: 'Already registered.', issues: [issue] }
      const { result, refused, errors } = await run(async () =>
        Response.json({ patches: [], directives: [], committed: false, refusal }, { status: 422 }),
      )
      assert.deepStrictEqual(result, { ok: true, committed: false, patchCount: 0, refusal })
      assert.deepStrictEqual(withoutTimestamp(refused), [
        { machine: 'CartMachine', event: { type: 'REGISTER', email: 'a@b.c' }, refusal },
      ])
      assert.deepStrictEqual(errors, [])
    })

    it('422 with a code only: the refusal is just the code', async () => {
      const { result, refused } = await run(async () =>
        Response.json(
          { patches: [], committed: false, refusal: { code: 'full' } },
          { status: 422 },
        ),
      )
      assert.deepStrictEqual(result.refusal, { code: 'full' })
      assert.partialDeepStrictEqual(refused, [{ refusal: { code: 'full' } }])
    })

    for (const status of [400, 403, 404, 413, 401]) {
      it(`${status} with a JSON error: not ok, error with the message; dispatch-error only`, async () => {
        const { result, refused, errors } = await run(async () =>
          Response.json({ error: `said ${status}` }, { status }),
        )
        assert.deepStrictEqual(result, {
          ok: false,
          committed: false,
          patchCount: 0,
          error: { phase: 'http', status, message: `said ${status}` },
        })
        assert.equal(result.refusal, undefined)
        assert.deepStrictEqual(refused, [])
        assert.partialDeepStrictEqual(errors, [
          { machine: 'CartMachine', phase: 'http', status, message: `said ${status}` },
        ])
      })
    }

    it('422 with no refusal in the body: not ok, error 422 with the message; dispatch-error only', async () => {
      const { result, refused, errors } = await run(async () =>
        Response.json({ error: 'not admitted to this route' }, { status: 422 }),
      )
      assert.deepStrictEqual(result, {
        ok: false,
        committed: false,
        patchCount: 0,
        error: { phase: 'http', status: 422, message: 'not admitted to this route' },
      })
      assert.deepStrictEqual(refused, [])
      assert.equal(errors.length, 1)
    })

    it('5xx, or a non-2xx with a non-JSON body: not ok, error with the status only; dispatch-error only', async () => {
      for (const res of [
        () => new Response('Internal Server Error', { status: 500 }),
        () => new Response('<html>Bad gateway</html>', { status: 502 }),
        () => new Response('<html>nope</html>', { status: 403 }),
      ]) {
        const { result, refused, errors } = await run(async () => res())
        const status = res().status
        assert.deepStrictEqual(result, {
          ok: false,
          committed: false,
          patchCount: 0,
          error: { phase: 'http', status },
        })
        assert.deepStrictEqual(refused, [])
        assert.equal(errors.length, 1)
      }
    })

    it('2xx with a body that is not a JSON object: malformed response body; dispatch-error only', async () => {
      const { result, refused, errors } = await run(async () => new Response('ok', { status: 200 }))
      assert.deepStrictEqual(result, {
        ok: false,
        committed: false,
        patchCount: 0,
        error: { phase: 'http', status: 200, message: 'malformed response body' },
      })
      assert.deepStrictEqual(refused, [])
      assert.equal(errors.length, 1)
    })

    it('network failure after two retries: phase network; dispatch-error only', async () => {
      useFakeTimers()
      const pending = run(async () => {
        throw new TypeError('network down')
      })
      await advanceTimersAsync(1_300)
      const { result, refused, errors } = await pending
      assert.deepStrictEqual(result, {
        ok: false,
        committed: false,
        patchCount: 0,
        error: { phase: 'network' },
      })
      assert.deepStrictEqual(refused, [])
      assert.equal(errors.length, 1)
    })

    it('timeout after two retries: phase timeout; dispatch-error only', async () => {
      useFakeTimers()
      const pending = run(
        (_url, init) =>
          new Promise<Response>((_res, rej) => {
            init?.signal?.addEventListener('abort', () => rej(new Error('aborted')))
          }),
      )
      await advanceTimersAsync(35_000)
      const { result, refused, errors } = await pending
      assert.deepStrictEqual(result, {
        ok: false,
        committed: false,
        patchCount: 0,
        error: { phase: 'timeout' },
      })
      assert.deepStrictEqual(refused, [])
      assert.equal(errors.length, 1)
    })

    it('refusal and error are never both present', async () => {
      const answers = [
        async () => Response.json({ committed: true }),
        async () => Response.json({ committed: false }),
        async () => Response.json({ committed: false, refusal: { code: 'x' } }, { status: 422 }),
        async () => Response.json({ error: 'no' }, { status: 403 }),
        async () => Response.json({ error: 'no' }, { status: 422 }),
      ]
      for (const answer of answers) {
        const { result } = await run(answer)
        assert.ok(result.refusal === undefined || result.error === undefined)
        if (result.refusal) assert.equal(result.committed, false)
      }
    })
  })
})
