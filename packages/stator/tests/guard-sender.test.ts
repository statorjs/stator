import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createActor, type Sender } from '../src/engine/index.ts'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { browserAllowed, defineMachine, events, serverOnly } from '../src/server/define-machine.ts'
import Hall from './fixtures/guard-sender/machines/hall.ts'

/** A guard reads who sent the event: the system, or a person. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/guard-sender')
const form = { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let app: StatorApp | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

async function start(): Promise<void> {
  app = await createApp({
    machinesDir: resolve(root, 'machines'),
    routesDir: resolve(root, 'routes'),
    events: { gate: 'off' },
  })
}

const req = (path: string, init: RequestInit = {}) =>
  app!.fetch(new Request(`http://localhost${path}`, init))

const cookieOf = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .at(-1)!

const post = (path: string, cookie?: string) =>
  req(path, {
    method: 'POST',
    headers: { ...form, ...(cookie ? { Cookie: cookie } : {}) },
    body: '',
  })

const signIn = async (role: string) => cookieOf(await post(`/claims?role=${role}`))

const browser = (cookie: string, event: object) =>
  req('/__events', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost',
      'X-Stator-Route': 'GET /',
      Cookie: cookie,
    },
    body: JSON.stringify({ machine: 'GateMachine', event }),
  })

/** One value the page shows, as `name=value`. */
const shown = async (cookie: string, name: string): Promise<string> => {
  const text = (await (await req('/', { headers: { Cookie: cookie } })).text()).replace(
    /<[^>]+>/g,
    '',
  )
  return new RegExp(`${name}=(\\S*) `).exec(text)![1]!
}

describe('the sender in a guard: the engine', () => {
  const Door = defineMachine({
    name: 'DoorMachine',
    lifecycle: 'session',
    events: events({ KNOCK: browserAllowed(), RING: browserAllowed(), RUNG: serverOnly() }),
    emits: { knocked: {} },
    context: { seen: [] as string[] },
    initial: 'shut',
    states: {
      shut: {
        on: {
          KNOCK: {
            when: (_ctx, _ev, { sender }) => {
              const who = sender<{ name: string }>()
              return who.system || who.claims?.name === 'ada'
            },
            do: (ctx) => {
              ctx.seen.push('knock')
            },
            emit: 'knocked',
          },
          RING: { effect: async () => ({ type: 'RUNG' }) as const },
          RUNG: {
            when: (_ctx, _ev, { sender }) => sender().system,
            do: (ctx) => {
              ctx.seen.push('rung')
            },
          },
        },
      },
    },
  })

  it('reads a person with no claims when the host names no sender', () => {
    const actor = createActor(Door)
    actor.start()
    assert.equal(actor.send({ type: 'KNOCK' }).committed, false)
  })

  it("reads a person with the actor's claims when the host names no sender", () => {
    const actor = createActor(Door, { claims: () => ({ name: 'ada' }) })
    actor.start()
    assert.equal(actor.send({ type: 'KNOCK' }).committed, true)
  })

  it('reads the sender the host names, over the claims of the actor', () => {
    const actor = createActor(Door, { claims: () => ({ name: 'ada' }) })
    actor.start()
    assert.equal(actor.send({ type: 'KNOCK' }, { system: true }).committed, true)
    assert.equal(
      actor.send({ type: 'KNOCK' }, { system: false, claims: { name: 'bob' } }).committed,
      false,
    )
    assert.equal(
      actor.send({ type: 'KNOCK' }, { system: false, claims: undefined }).committed,
      false,
    )
  })

  it('hands an emit listener the sender of the event that caused the emit', () => {
    const actor = createActor(Door)
    actor.start()
    const heard: Sender[] = []
    actor.on('knocked', (_event, sender) => heard.push(sender))
    actor.send({ type: 'KNOCK' }, { system: true })
    actor.send({ type: 'KNOCK' }, { system: false, claims: { name: 'ada' } })
    assert.deepEqual(heard, [{ system: true }, { system: false, claims: { name: 'ada' } }])
  })

  it("sends an effect's completion as the system", async () => {
    const actor = createActor(Door)
    actor.start()
    actor.send({ type: 'RING' })
    await sleep(5)
    assert.deepEqual(actor.getSnapshot().context.seen, ['rung'])
  })
})

describe('the sender in a guard: a session machine', () => {
  it('reads a browser as the person whose session it is', async () => {
    await start()
    const none = cookieOf(await req('/'))
    await browser(none, { type: 'TOUCH' })
    assert.equal(await shown(none, 'touched'), 'nobody')
    const viewer = await signIn('viewer')
    await browser(viewer, { type: 'TOUCH' })
    assert.equal(await shown(viewer, 'touched'), 'viewer')
  })

  it("reads a route's dispatch as the person whose request it is", async () => {
    await start()
    const viewer = await signIn('viewer')
    await post('/touch', viewer)
    assert.equal(await shown(viewer, 'touched'), 'viewer')
    const none = cookieOf(await req('/'))
    await post('/touch', none)
    assert.equal(await shown(none, 'touched'), 'nobody')
  })

  it('reads the claims a handler set before it sent', async () => {
    await start()
    const viewer = await signIn('viewer')
    await post('/touch?promote=admin', viewer)
    assert.equal(await shown(viewer, 'touched'), 'admin')
  })

  it('reads the system when the route says the event is its own', async () => {
    await start()
    const viewer = await signIn('viewer')
    await post('/touch?as=system', viewer)
    assert.equal(await shown(viewer, 'touched'), 'system')
  })

  it('reads the person a route names, and a visitor with no claims is not the system', async () => {
    await start()
    const viewer = await signIn('viewer')
    await post('/touch?as=admin', viewer)
    assert.equal(await shown(viewer, 'touched'), 'admin')
    await post('/touch?as=nobody', viewer)
    assert.equal(await shown(viewer, 'touched'), 'nobody')
  })

  it("reads the system for an effect's completion, whoever started the effect", async () => {
    await start()
    const viewer = await signIn('viewer')
    await browser(viewer, { type: 'FETCH' })
    await sleep(50)
    assert.equal(await shown(viewer, 'fetched'), 'system')
  })
})

describe('the sender in a guard: a shared machine behind a subscription', () => {
  it('is sent what a session machine passes on as whoever sent the first event', async () => {
    await start()
    const viewer = await signIn('viewer')
    await browser(viewer, { type: 'ASK', name: 'by-viewer' })
    assert.equal(await shown(viewer, 'name'), 'hall')
    const none = cookieOf(await req('/'))
    await browser(none, { type: 'ASK', name: 'by-nobody' })
    assert.equal(await shown(none, 'name'), 'hall')
    const admin = await signIn('admin')
    await browser(admin, { type: 'ASK', name: 'by-admin' })
    assert.equal(await shown(admin, 'name'), 'by-admin')
  })

  it("refuses a route's send in a viewer's request and takes it in an admin's", async () => {
    await start()
    const viewer = await signIn('viewer')
    const admin = await signIn('admin')
    await post('/touch?ask=for-viewer', viewer)
    assert.equal(await shown(viewer, 'name'), 'hall')
    await post('/touch?ask=for-admin', admin)
    assert.equal(await shown(admin, 'name'), 'for-admin')
  })

  it("takes a route's send for anyone when the route says it is the system's", async () => {
    await start()
    const viewer = await signIn('viewer')
    await post('/touch?ask=webhook&as=system', viewer)
    assert.equal(await shown(viewer, 'name'), 'webhook')
  })

  it('keeps the sender across a second subscription, between two shared machines', async () => {
    await start()
    const admin = await signIn('admin')
    await browser(admin, { type: 'ASK', name: 'first' })
    assert.equal(await shown(admin, 'noted'), 'admin')
    await post('/touch?ask=second&as=system', admin)
    assert.equal(await shown(admin, 'noted'), 'system')
  })
})

describe('the sender in a guard: a shared machine sent to by the system', () => {
  it('reads the system for dispatch, and a person when one is named', async () => {
    await start()
    const rename = (name: string, opts?: { as?: unknown }) =>
      app!.dispatch(Hall, { type: 'RENAME', name }, opts)
    assert.equal((await rename('cron')).committed, true)
    assert.equal((await rename('x', { as: { role: 'viewer' } })).committed, false)
    assert.equal((await rename('x', { as: undefined })).committed, false)
    assert.equal((await rename('as-admin', { as: { role: 'admin' } })).committed, true)
  })

  it("reads the system for the machine's own timer", async () => {
    await start()
    const cookie = cookieOf(await req('/'))
    await sleep(60)
    assert.equal(await shown(cookie, 'swept'), '1')
  })

  it('has no claims of its own to read, whoever sends', async () => {
    await start()
    const byClaims = (opts?: { as?: unknown }) =>
      app!.dispatch(Hall, { type: 'BY_CLAIMS', name: 'x' }, opts)
    assert.equal((await byClaims()).committed, false)
    assert.equal((await byClaims({ as: { role: 'admin' } })).committed, false)
  })
})

describe('the sender in an action and in an effect', () => {
  type Who = { name: string }
  const nameOf = (who: Sender<Who>) => (who.system ? 'system' : (who.claims?.name ?? 'nobody'))
  const LogEvents = events({
    NOTE: browserAllowed(),
    FILE: browserAllowed(),
    FILED: serverOnly<{ by: string }>(),
  })
  const Log = defineMachine({
    name: 'LogMachine',
    lifecycle: 'session',
    events: LogEvents,
    context: { notes: [] as string[], filed: [] as string[] },
    initial: 'open',
    states: {
      open: {
        on: {
          NOTE: (ctx, _ev, { sender }) => {
            ctx.notes.push(nameOf(sender<Who>()))
          },
          FILE: {
            effect: async (_ctx, _ev, meta): Promise<typeof LogEvents> => ({
              type: 'FILED',
              by: nameOf(meta.sender<Who>()),
            }),
          },
          FILED: (ctx, ev, { sender }) => {
            ctx.filed.push(`${ev.by}, told by ${nameOf(sender<Who>())}`)
          },
        },
      },
    },
  })

  it('tells an action who sent the event, as it tells the guard', () => {
    const actor = createActor(Log, { claims: () => ({ name: 'ada' }) })
    actor.start()
    actor.send({ type: 'NOTE' })
    actor.send({ type: 'NOTE' }, { system: true })
    actor.send({ type: 'NOTE' }, { system: false, claims: { name: 'grace' } })
    assert.deepEqual(actor.getSnapshot().context.notes, ['ada', 'system', 'grace'])
  })

  it("tells a transition's effect who sent the event it follows, though its completion is the system's", async () => {
    const actor = createActor(Log)
    actor.start()
    actor.send({ type: 'FILE' }, { system: false, claims: { name: 'grace' } })
    actor.send({ type: 'FILE' }, { system: true })
    await sleep(5)
    assert.deepEqual(actor.getSnapshot().context.filed, [
      'grace, told by system',
      'system, told by system',
    ])
  })
})
