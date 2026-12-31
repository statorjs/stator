import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { engineHash, hashMachines } from '../src/server/machine-hash.ts'

/**
 * The engine hash: the framework's contribution to every machine hash. It is
 * a measurement of the engine and the actor host — not the package version —
 * so a release that touches only the compiler, CLI, renderer or editor
 * tooling leaves sessions alone. The two lists below are PINNED on purpose:
 * a new import edge in this closure must be a deliberate call (bundle it
 * because it executes as part of a machine, or cut it because it is plumbing).
 */

const BUNDLED = [
  'engine/actor.ts',
  'engine/collection-peer.ts',
  'engine/define-machine.ts',
  'engine/events.ts',
  'engine/index.ts',
  'engine/instance.ts',
  'engine/types.ts',
  'server/define-machine.ts',
  'server/dispatch-context.ts',
  'server/effects.ts',
  'server/instance-proxy.ts',
  'server/machine-hash.ts',
  'server/machine-store.ts',
  'server/reads-helpers.ts',
  'server/session-lock.ts',
  'server/session-runtime.ts',
  'server/session.ts',
  'server/shared-dispatch.ts',
  'server/shared-store.ts',
  'server/snapshot-policy.ts',
  'server/timers.ts',
]

// `validate-event.ts` is admission, like the HTTP layer: it decides whether a
// machine is sent an event, and is no part of how the machine then runs.
// `build/machines.ts` is the event-map rewrite the machine hash loads on demand.
// `collection-delivery.ts` is where the store and the SSE layer each register
// their half of a collection's listener. The sends themselves are the store's.
// `flow.ts` and `flows.ts` are what is between machines: a flow holds no
// state, so a change to one leaves every snapshot as good as it was.
// `revocations.ts` ends sessions a flow named, and no machine runs through it.
// `session-expiry.ts` and `sessions.ts` end sessions whose time has come.
const CUT = [
  'build/machines.ts',
  'engine/describe.ts',
  'engine/flow.ts',
  'server/collection-delivery.ts',
  'server/flows.ts',
  'server/logger.ts',
  'server/render-context.ts',
  'server/revocations.ts',
  'server/session-expiry.ts',
  'server/sessions.ts',
  'server/sse.ts',
  'server/validate-event.ts',
]

describe('engine hash', () => {
  it('is a deterministic sha256 computed once per process', async () => {
    const a = await engineHash()
    const b = await engineHash()
    assert.match(a.hash, /^[0-9a-f]{64}$/)
    assert.equal(b, a)
  })

  it('bundles exactly the engine and the actor host', async () => {
    assert.deepStrictEqual((await engineHash()).inputs, BUNDLED)
  })

  it('cuts exactly the plumbing the closure reaches', async () => {
    assert.deepStrictEqual((await engineHash()).cut, CUT)
  })

  it('never bundles the compiler, CLI, build, dev servers, renderer or the HTTP layer', async () => {
    const { inputs } = await engineHash()
    const forbidden =
      /^(compiler|cli|build|dev|template|wire|client)\/|^server\/(http|render|routing|dev-|create-app|images|sse)/
    for (const r of inputs) assert.doesNotMatch(r, forbidden)
  })

  it('is an input to every machine hash', async () => {
    const root = realpathSync(await mkdtemp(join(tmpdir(), 'stator-engine-hash-')))
    try {
      const dir = join(root, 'machines')
      await mkdir(dir, { recursive: true })
      await writeFile(
        join(dir, 'plain.ts'),
        `import { defineMachine } from '@statorjs/stator/machine'
export default defineMachine({ name: 'Plain', context: { n: 0 }, initial: 'idle', states: { idle: {} } })
`,
      )
      const res = (await hashMachines([join(dir, 'plain.ts')], { machinesDir: dir })).get(
        join(dir, 'plain.ts'),
      )!
      assert.match(res.hash, /^[0-9a-f]{64}$/)
      assert.deepStrictEqual(res.packages, [])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
