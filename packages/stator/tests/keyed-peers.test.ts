import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  type AnyMachineDef,
  browserAllowed,
  defineMachine,
  events,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'
import { wireAppEffects } from '../src/server/effects.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { withSessionLock } from '../src/server/session-lock.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemorySharedStore } from '../src/server/shared-store.ts'
import { InMemoryStore } from '../src/server/store.ts'

/**
 * A machine reads one instance of a machine with a key. Which instance is
 * worked out from who the reader is: a session machine's claims, or the key
 * of a machine that has one.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const Org: StandardSchemaV1<string, string> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (raw) =>
      typeof raw === 'string' && /^[a-z]+$/.test(raw)
        ? { value: raw }
        : { issues: [{ message: 'no such organisation' }] },
  },
}

type Claims = { org: string }

function machines() {
  const loads: string[] = []
  const seats: Record<string, number> = { acme: 1, globex: 5 }
  /** An organisation's plan, loaded from a table. */
  const Plan = defineMachine({
    name: 'Plan',
    lifecycle: 'shared',
    key: Org,
    access: (claims: Claims | undefined, key: string) => claims?.org === key,
    idle: 40,
    load: async (org) => {
      loads.push(org)
      await sleep(10)
      return org in seats ? { context: { seats: seats[org] ?? 0 } } : undefined
    },
    events: events({ GROW: serverOnly() }),
    context: { seats: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          GROW: (ctx) => {
            ctx.seats += 1
          },
        },
      },
    },
    selectors: { seats: (ctx) => ctx.seats },
  })
  /** A session's invitations, limited by its organisation's plan. */
  const Invites = defineMachine({
    name: 'Invites',
    lifecycle: 'session',
    peers: (who) => [Plan.at(who.claims<Claims>()?.org)],
    events: events({ INVITE: browserAllowed() }),
    context: { sent: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          INVITE: {
            when: (ctx, _ev, { peers }) => ctx.sent < (peers.Plan?.seats ?? 0),
            do: (ctx) => {
              ctx.sent += 1
            },
          },
        },
      },
    },
    selectors: {
      sent: (ctx) => ctx.sent,
      left: (ctx, { peers }) => (peers.Plan ? peers.Plan.seats - ctx.sent : null),
    },
  })
  /** An organisation's team, which reads the same organisation's plan. */
  const Team = defineMachine({
    name: 'Team',
    lifecycle: 'shared',
    key: Org,
    access: (claims: Claims | undefined, key: string) => claims?.org === key,
    idle: 40,
    load: async () => ({ context: { members: 0 } }),
    peers: (who) => [Plan.at(who.key)],
    events: events({ JOIN: serverOnly() }),
    context: { members: 0 },
    initial: 'open',
    states: {
      open: {
        on: {
          JOIN: {
            when: (ctx, _ev, { peers }) => ctx.members < (peers.Plan?.seats ?? 0),
            do: (ctx) => {
              ctx.members += 1
            },
          },
        },
      },
    },
    selectors: { members: (ctx) => ctx.members },
  })
  return { Plan, Invites, Team, loads }
}

function appOf(m: ReturnType<typeof machines>) {
  const store = new MachineStore(
    [m.Plan, m.Invites, m.Team] as AnyMachineDef[],
    new InMemoryStore(),
    { sharedStore: new InMemorySharedStore() },
  )
  wireAppEffects(store)
  const invite = (sid: string, claims?: Claims) =>
    withSessionLock(sid, async () => {
      const runtime = new SessionRuntime(sid, store, () => claims)
      try {
        await runtime.loadGraph([m.Invites])
        const sent = runtime.dispatchEvent('Invites', { type: 'INVITE' }, { system: false, claims })
        await runtime.persistTouched(sent.touched)
        const proxy = runtime.proxyFor('Invites') as { sent: number; left: number | null }
        return { committed: sent.touched.has('Invites'), sent: proxy.sent, left: proxy.left }
      } finally {
        runtime.dispose()
      }
    })
  return { store, invite }
}

describe('a peer that is one instance of a machine with a key', () => {
  it('a session machine reads the instance its claims name, loaded before its guard runs', async () => {
    const m = machines()
    const app = appOf(m)
    await app.store.bootSharedMachines()

    assert.deepEqual(await app.invite('ada', { org: 'acme' }), {
      committed: true,
      sent: 1,
      left: 0,
    })
    assert.deepEqual(m.loads, ['acme'])
    assert.equal(
      (await app.invite('ada', { org: 'acme' })).committed,
      false,
      'the plan has one seat',
    )

    // Another organisation's session reads another instance.
    assert.deepEqual(await app.invite('bo', { org: 'globex' }), {
      committed: true,
      sent: 1,
      left: 4,
    })
    assert.equal(app.store.sharedInstance('Plan["globex"]') !== undefined, true)
  })

  it('reads as absent with no claims, and for a key that names nothing', async () => {
    const m = machines()
    const app = appOf(m)
    await app.store.bootSharedMachines()

    assert.deepEqual(await app.invite('anon'), { committed: false, sent: 0, left: null })
    assert.deepEqual(await app.invite('lost', { org: 'nowhere' }), {
      committed: false,
      sent: 0,
      left: null,
    })
    assert.deepEqual(m.loads, ['nowhere'])
  })

  it('sees the instance as it is now, with nothing copied', async () => {
    const m = machines()
    const app = appOf(m)
    await app.store.bootSharedMachines()
    await app.invite('ada', { org: 'acme' })
    assert.equal((await app.invite('ada', { org: 'acme' })).committed, false)

    await dispatchShared(app.store, m.Plan.at('acme'), { type: 'GROW' })

    assert.deepEqual(await app.invite('ada', { org: 'acme' }), {
      committed: true,
      sent: 2,
      left: 0,
    })
  })

  it('a machine with a key reads the instance its own key names, and keeps it in memory', async () => {
    const m = machines()
    const app = appOf(m)
    await app.store.bootSharedMachines()

    assert.equal(
      (await dispatchShared(app.store, m.Team.at('acme'), { type: 'JOIN' })).committed,
      true,
    )
    assert.equal(
      (await dispatchShared(app.store, m.Team.at('acme'), { type: 'JOIN' })).committed,
      false,
    )
    assert.deepEqual(m.loads, ['acme'], 'its plan was loaded before it started')

    // The team is kept by being sent to. Its plan is kept by the team.
    for (let i = 0; i < 6; i++) {
      await sleep(25)
      await dispatchShared(app.store, m.Team.at('acme'), { type: 'JOIN' })
    }
    assert.ok(app.store.sharedInstance('Plan["acme"]'), 'a peer a reader holds is not let go')

    await sleep(200)
    assert.equal(app.store.sharedInstance('Team["acme"]'), undefined)
    assert.equal(
      app.store.sharedInstance('Plan["acme"]'),
      undefined,
      'nor kept once the reader is gone',
    )
    app.store.stopReleasing()
  })

  it('refuses peers that cannot be asked with no claims, when the app starts', () => {
    const m = machines()
    const Careless = defineMachine({
      name: 'Careless',
      lifecycle: 'session',
      // The mistake under test: a key that cannot be absent.
      peers: (who) => [m.Plan.at(who.claims<Claims>()!.org)],
      events: events({}),
      context: {},
      initial: 'on',
      states: { on: {} },
      selectors: {},
    })
    assert.throws(
      () => new MachineStore([m.Plan, Careless] as AnyMachineDef[], new InMemoryStore()),
      /machine "Careless" could not say which machines it reads\.\n {2}Its peers function threw[\s\S]*Let a key be absent/,
    )
  })

  it('refuses two machines that read each other, by name, when the app starts', async () => {
    // Two modules that import each other, as an app would have them.
    const dir = await mkdtemp(join(tmpdir(), 'stator-peer-circle-'))
    const engine = pathToFileURL(resolve(import.meta.dirname, '../src/engine/index.ts')).href
    const module = (name: string, other: string) => `
import { defineMachine, events } from '${engine}'
import Other from './${other}.ts'
const key = { '~standard': { version: 1, vendor: 't', validate: (v: unknown) => ({ value: v as string }) } } as const
export default defineMachine({
  name: '${name}', lifecycle: 'shared', key,
  peers: (who: { key: string }) => [Other.at(who.key)],
  events: events({}), context: {}, initial: 'on', states: { on: {} }, selectors: {},
})
`
    try {
      await writeFile(join(dir, 'plan.ts'), module('OrgPlan', 'team'))
      await writeFile(join(dir, 'team.ts'), module('OrgTeam', 'plan'))
      // Each is defined, though the other was not there for one of them.
      const Plan = (await import(pathToFileURL(join(dir, 'plan.ts')).href)).default
      const Team = (await import(pathToFileURL(join(dir, 'team.ts')).href)).default
      assert.throws(
        () => new MachineStore([Plan, Team], new InMemoryStore()),
        (err: Error) => {
          assert.equal(
            err.message,
            'stator: machines "OrgPlan" and "OrgTeam" read each other.\n' +
              '  "OrgPlan" names "OrgTeam" in peers, and "OrgTeam" names "OrgPlan".\n' +
              '  An instance is loaded before whatever reads it, so none of them could ever start.\n' +
              '  Fix: keep what they share in one of them, or move it to another machine that each of them reads.',
          )
          return true
        },
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses a machine that names itself, and a longer circle, by name', () => {
    const late: Record<string, AnyMachineDef & { at(key: string): never }> = {}
    const naming = (name: string, other: string) =>
      defineMachine({
        name,
        lifecycle: 'shared',
        key: Org,
        peers: (who) => [(late[other] as (typeof late)[string]).at(who.key)] as unknown as [],
        events: events({}),
        context: {},
        initial: 'on',
        states: { on: {} },
        selectors: {},
      })
    for (const [name, other] of [
      ['Folder', 'Folder'],
      ['A', 'B'],
      ['B', 'C'],
      ['C', 'A'],
    ] as const) {
      late[name] = naming(name, other) as never
    }
    assert.throws(
      () => new MachineStore([late.Folder] as AnyMachineDef[], new InMemoryStore()),
      /machine "Folder" names itself in peers\.\n[\s\S]*Fix: keep in one instance/,
    )
    assert.throws(
      () => new MachineStore([late.A, late.B, late.C] as AnyMachineDef[], new InMemoryStore()),
      /machines "A", "B", "C" read one another in a circle\.\n {2}A → B → C → A\n/,
    )
  })

  it('stops a circle that gets as far as loading, where it closes, and nothing waits', async () => {
    // The start refuses a circle, so one is made here after it: the last
    // line of defence against a wait that never ends.
    const late: { Right?: AnyMachineDef & { at(key: string): never } } = {}
    const side = (name: string, peers: (key: string) => unknown[]) =>
      defineMachine({
        name,
        lifecycle: 'shared',
        key: Org,
        load: async () => ({ context: {} }),
        peers: (who) => peers(who.key) as [],
        events: events({}),
        context: {},
        initial: 'on',
        states: { on: {} },
        selectors: {},
      })
    const Left = side('Left', (key) => (late.Right ? [late.Right.at(key)] : []))
    const Right = side('Right', (key) => [Left.at(key)])
    const store = new MachineStore([Left, Right] as AnyMachineDef[], new InMemoryStore())
    wireAppEffects(store)
    await store.bootSharedMachines()
    late.Right = Right as never
    ;(Left as unknown as { keyedPeers: unknown[] }).keyedPeers.push(Right)

    const started = Date.now()
    await assert.rejects(
      store.reachLoaded(Left, 'acme'),
      /read one another in a circle: Left\["acme"\] → Right\["acme"\] → Left\["acme"\]/,
    )
    assert.ok(Date.now() - started < 1_000, 'it is refused at once')
    assert.equal(store.sharedInstance('Left["acme"]'), undefined)
    assert.equal(store.sharedInstance('Right["acme"]'), undefined)
    await assert.rejects(store.reachLoaded(Right, 'acme'), /in a circle/)
  })
})
