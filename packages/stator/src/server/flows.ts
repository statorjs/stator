import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import {
  collectionSourceName,
  type Delivery,
  type FlowDef,
  type FlowPeer,
  isFlow,
  SESSION_SOURCE,
  type SessionEnd,
  type SessionRef,
  type Who,
} from '../engine/flow.ts'
import type { AnyMachineDef, EventObject, Sender } from '../engine/index.ts'
import { instanceId, isMachineAt, keyOf } from '../engine/index.ts'
import { type ModuleLoader, nativeLoader } from './discovery.ts'
import {
  askedFrom,
  type DispatchContext,
  getDispatchContext,
  type Origin,
  withDispatchContext,
} from './dispatch-context.ts'
import { type InstanceHandle, idForProxy } from './instance-proxy.ts'
import { logSid, scopedLogger } from './logger.ts'
import type { MachineStore } from './machine-store.ts'
import { CLAIMS_KEY, currentSessionId, RESERVED_KEY_PREFIX } from './session.ts'
import { withSessionLock } from './session-lock.ts'
import { SessionRuntime } from './session-runtime.ts'

const flowLog = scopedLogger('flows')

/** Where a session's reference is kept, beside its claims. */
export const SESSION_REF_KEY = `${RESERVED_KEY_PREFIX}ref`

/** How deep one event's flows may go, each set off by the last one's send,
 *  before the chain is taken for a loop. Real processes are a few deep. */
export const MAX_FLOW_DEPTH = 16

/** How many flows one event may run in all, however wide it fans out. */
const MAX_FLOW_RUNS = 1000

/** A flow as the server knows it: the rule, and a name for a log. */
export interface NamedFlow {
  readonly name: string
  readonly flow: FlowDef
}

/** A fact that a flow hears, waiting for the dispatch that raised it to end. */
export interface FlowJob {
  readonly named: NamedFlow
  readonly fact: Record<string, unknown>
  readonly sender: Sender
  /** The id of the instance that announced it. */
  readonly source: string
  /** The flows whose sends led to this fact, outermost first. */
  readonly chain: readonly string[]
}

/** Every flow in a directory: each export of each file that is one, named by
 *  its file and its export. */
export async function discoverFlows(
  dir: string,
  load: ModuleLoader = nativeLoader,
): Promise<NamedFlow[]> {
  const entries = await readdir(resolve(dir), { withFileTypes: true }).catch(
    (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return []
      throw e
    },
  )
  const flows: NamedFlow[] = []
  for (const entry of entries) {
    const ext = extname(entry.name)
    if (!entry.isFile() || (ext !== '.ts' && ext !== '.js')) continue
    const mod = await load(resolve(dir, entry.name))
    for (const [exported, value] of Object.entries(mod)) {
      if (isFlow(value))
        flows.push({ name: `${basename(entry.name, ext)}.${exported}`, flow: value })
    }
  }
  return flows
}

/**
 * Listen for what one actor announces on behalf of every flow that hears its
 * machine. A fact is only noted here: the flow runs once the dispatch that
 * raised the fact has ended, where waiting for an instance to load is allowed.
 */
export function hearFlows(
  store: MachineStore,
  def: AnyMachineDef,
  actor: InstanceHandle['actor'],
  source: string,
): void {
  for (const named of store.flowsFrom(def.name)) {
    for (const event of named.flow.events) {
      actor.on(event as never, (emitted: { type?: string } | undefined, sender: Sender) => {
        const { type: _type, ...fact } = emitted ?? {}
        const ctx = getDispatchContext()
        const jobs = ctx?.flowJobs
        if (jobs) jobs.push({ named, fact, sender, source, chain: ctx.flowChain ?? [] })
        else flowLog.error({ flow: named.name, event }, 'a fact was announced outside a dispatch')
      })
    }
  }
}

/** What a settle works within: the dispatch whose facts it runs. */
export interface FlowScope {
  readonly jobs: FlowJob[]
  /** The ids of the instances that changed, for the caller to save and to
   *  tell their pages. */
  readonly touched: Set<string>
  readonly runtime: SessionRuntime
  /** The session behind the facts. `held` when `runtime` is that session's
   *  and its lock is this caller's, so its machines are sent to in place. */
  readonly session?: { id: string; held: boolean }
  readonly origin?: Origin
  /** The reference of a session that has just ended, which is no longer
   *  stored to be read. */
  readonly ended?: SessionRef
}

/**
 * Run every flow the dispatch set off, and the flows their sends set off, until
 * nothing is left. Each flow's peers are made ready before its `when` is asked,
 * and each instance it sends to is loaded before it is sent to, so this
 * waits where the dispatch could not.
 */
export async function settleFlows(
  store: MachineStore,
  scope: FlowScope,
): Promise<string | undefined> {
  if (scope.jobs.length === 0) return undefined
  // Where the first transition a flow led to said to go. The caller answers
  // its page with it when the event's own transition named nowhere.
  const went: { navigate?: string } = {}
  // A session that is not this caller's own may have a new id by now.
  if (scope.session && !scope.session.held) {
    scope = { ...scope, session: { id: currentSessionId(scope.session.id), held: false } }
  }
  const later: SessionDelivery[] = []
  let reader: SessionRuntime | undefined
  const sessionReader = async (): Promise<SessionRuntime | undefined> => {
    if (!scope.session) return undefined
    if (scope.session.held) return scope.runtime
    reader ??= new SessionRuntime(scope.session.id, store)
    return reader
  }
  try {
    for (let ran = 0; scope.jobs.length > 0; ran++) {
      if (ran >= MAX_FLOW_RUNS) {
        flowLog.error(
          { waiting: scope.jobs.length },
          `one event ran ${MAX_FLOW_RUNS} flows, and the rest were dropped`,
        )
        scope.jobs.length = 0
        break
      }
      const job = scope.jobs.shift() as FlowJob
      if (job.chain.length >= MAX_FLOW_DEPTH) {
        // What was sent stays sent: the machines committed. The chain stops here.
        flowLog.error(
          { flow: job.named.name, chain: job.chain.slice(-6).join(' → ') },
          `flows set one another off ${MAX_FLOW_DEPTH} deep, which is taken for a loop: ` +
            'the chain was stopped',
        )
        continue
      }
      try {
        await runFlow(store, scope, job, sessionReader, later, went)
      } catch (err) {
        flowLog.error({ flow: job.named.name, err: String(err) }, 'a flow failed and sent nothing')
      }
    }
  } finally {
    reader?.dispose()
  }
  if (later.length > 0 && scope.session) {
    await deliverToSession(store, scope.session.id, later, scope.origin)
  }
  return went.navigate
}

interface SessionDelivery {
  flow: string
  chain: readonly string[]
  def: AnyMachineDef
  event: EventObject
  sender: Sender
}

async function runFlow(
  store: MachineStore,
  scope: FlowScope,
  job: FlowJob,
  sessionReader: () => Promise<SessionRuntime | undefined>,
  later: SessionDelivery[],
  went: { navigate?: string },
): Promise<void> {
  const { flow, name } = job.named
  const sessionId = scope.session?.id
  const claims = job.sender.system
    ? sessionId
      ? ((await store.persistence.get(sessionId, CLAIMS_KEY)) ?? undefined)
      : undefined
    : job.sender.claims
  const who: Who = {
    claims: <T>() => claims as T | undefined,
    key: keyOf(job.source) as never,
    session: scope.ended ?? (scope.session ? await sessionRef(store, scope.session) : undefined),
  }
  // What the flow sends is sent for the same person, by the same session.
  const sentBy: Sender =
    !job.sender.system && job.sender.session === undefined && who.session !== undefined
      ? { ...job.sender, session: who.session }
      : job.sender

  // What the flow reads, each made ready before `when` can ask.
  const peers: Record<string, unknown> = {}
  for (const peer of flow.peers?.(who) ?? []) {
    const def = defOf(peer)
    if (isMachineAt(peer)) {
      const reached = peer.key == null ? undefined : await store.reachLoaded(def, peer.key)
      peers[def.name] = reached && 'proxy' in reached ? reached.proxy : undefined
    } else if (def.lifecycle === 'session') {
      const runtime = await sessionReader()
      if (!runtime) {
        throw new Error(
          `it reads "${def.name}", a session machine, and no session is behind this fact`,
        )
      }
      await runtime.loadGraph([def])
      peers[def.name] = runtime.proxyFor(def.name)
    } else {
      peers[def.name] = store.sharedInstance(def.name)?.proxy
    }
  }

  const helpers = { peers, who } as never
  const passed = flow.when ? flow.when(job.fact, helpers) : true
  if (!passed) {
    flowLog.debug({ flow: name }, 'a flow refused a fact')
    return
  }
  const sent = flow.send(job.fact, helpers, passed)
  const all = sent == null ? [] : Array.isArray(sent) ? sent : [sent as Delivery | SessionEnd]
  const deliveries: Delivery[] = all.filter(isDelivery)
  if (all.length === 0) flowLog.debug({ flow: name }, 'a flow sent nothing')
  for (const ending of all) {
    if (isSessionEnd(ending)) await (await import('./revocations.ts')).revoke(store, name, ending)
  }

  for (const delivery of deliveries) {
    const def = defOf(delivery.target)
    if (!store.hasMachine(def.name)) {
      flowLog.error({ flow: name, machine: def.name }, 'a flow sent to a machine the app has not')
      continue
    }
    if (def.lifecycle === 'session') {
      if (!scope.session) {
        flowLog.error(
          { flow: name, machine: def.name, event: delivery.event.type },
          'a flow sent to a session machine, and no session is behind the fact: not delivered',
        )
      } else if (scope.session.held) {
        await scope.runtime.loadGraph([def])
        const handle = scope.runtime.handleFor(def.name)
        if (handle)
          went.navigate ??= sendWithin(scope, handle, def.name, delivery.event, {
            ...job,
            sender: sentBy,
          })
      } else {
        later.push({
          flow: name,
          chain: [...job.chain, name],
          def,
          event: delivery.event,
          sender: sentBy,
        })
      }
      continue
    }
    let handle: InstanceHandle | undefined
    if (isMachineAt(delivery.target)) {
      let reached: Awaited<ReturnType<MachineStore['reachLoaded']>>
      try {
        reached = await store.reachLoaded(def, delivery.target.key)
      } catch (err) {
        flowLog.error(
          { flow: name, machine: def.name, key: delivery.target.key, err: String(err) },
          'the instance a flow sent to could not be loaded: not delivered',
        )
        continue
      }
      if (!('proxy' in reached)) {
        flowLog.error(
          {
            flow: name,
            machine: def.name,
            key: delivery.target.key,
            why: 'missing' in reached ? 'the key names no instance' : reached.refused,
          },
          'a flow sent to an instance that is not there: not delivered',
        )
        continue
      }
      handle = reached
    } else {
      handle = store.sharedInstance(def.name)
    }
    if (!handle) continue
    const id = idForProxy(handle.proxy) ?? def.name
    store.keep(id)
    went.navigate ??= sendWithin(scope, handle, id, delivery.event, { ...job, sender: sentBy })
  }
}

/** Send one event inside the scope's dispatch, so what it announces is heard
 *  by the same settle and what it changes is saved with the rest. Answers
 *  where the transition it committed said to go, if it said. */
function sendWithin(
  scope: FlowScope,
  handle: InstanceHandle,
  id: string,
  event: EventObject,
  job: FlowJob,
): string | undefined {
  const sender = job.sender
  const ctx: DispatchContext = {
    runtime: scope.runtime,
    touched: scope.touched,
    flowJobs: scope.jobs,
    flowChain: [...job.chain, job.named.name],
  }
  const before = handle.actor.getCommitCount()
  const { navigate } = askedFrom(scope.origin, () =>
    withDispatchContext(ctx, () => {
      const refusal = handle.actor.send(event as never, sender)?.refusal
      if (refusal) {
        flowLog.debug(
          { machine: id, event: event.type, code: refusal.code },
          'a machine refused an event a flow sent',
        )
      }
    }),
  )
  if (handle.actor.getCommitCount() !== before) scope.touched.add(id)
  return navigate
}

/**
 * Send to the machines of a session whose lock nobody here holds: a fact
 * raised long after that session's request ended, as when an effect of a
 * shared machine completes. A session that has stored nothing is gone, and
 * is not brought back.
 */
async function deliverToSession(
  store: MachineStore,
  sessionId: string,
  deliveries: SessionDelivery[],
  origin: Origin | undefined,
): Promise<void> {
  const { fanOut, navigateOrigin } = await import('./sse.ts')
  const { scheduleSessionEffects } = await import('./effects.ts')
  const { endIfRevoked } = await import('./revocations.ts')
  const { expireIfDue } = await import('./sessions.ts')
  if ((await endIfRevoked(store, sessionId)) || (await expireIfDue(store, sessionId))) return
  await withSessionLock(sessionId, async () => {
    if ((await store.persistence.get(sessionId, SESSION_REF_KEY)) === null) {
      flowLog.debug({ sid: logSid(sessionId) }, 'a flow sent to a session that has ended: dropped')
      return
    }
    const runtime = new SessionRuntime(sessionId, store)
    try {
      const touched = new Set<string>()
      let navigate: string | undefined
      let asked: { machine: string; event: string } | undefined
      for (const { def, event, sender, chain } of deliveries) {
        await runtime.loadGraph([def])
        const result = runtime.dispatchEvent(def.name, event, sender, origin, chain)
        for (const name of result.touched) touched.add(name)
        if (navigate === undefined && result.navigate !== undefined) {
          navigate = result.navigate
          asked = { machine: def.name, event: event.type }
        }
      }
      navigate ??= await runtime.settleFlows(touched, origin)
      const toPersist = new Set([...touched, ...runtime.entryFiredMachines()])
      // A flow's send is the machines' own work, and does not keep a session alive.
      await runtime.persistTouched(toPersist, { refreshTtl: false })
      await fanOut(touched, { sessionId })
      if (navigate !== undefined && origin) navigateOrigin(origin, navigate, asked)
      scheduleSessionEffects(runtime, store, sessionId)
    } finally {
      runtime.dispose()
    }
  })
}

/**
 * A session's reference: made the first time something asks while the
 * session's own request is being served, and read after that. It is stored
 * with the session's state, so it moves with it to a new id and goes with it
 * when the session is cleared.
 */
export async function sessionRef(
  store: MachineStore,
  session: { id: string; held: boolean },
): Promise<SessionRef | undefined> {
  const stored = await store.persistence.get(session.id, SESSION_REF_KEY)
  if (typeof stored === 'string') return stored as SessionRef
  if (!session.held) return undefined
  const ref = randomUUID()
  await store.persistence.set(session.id, SESSION_REF_KEY, ref, {
    ttlSeconds: store.sessionTtlSeconds,
  })
  return ref as SessionRef
}

const defOf = (target: FlowPeer): AnyMachineDef => (isMachineAt(target) ? target.def : target)

const isSessionEnd = (value: unknown): value is SessionEnd =>
  typeof value === 'object' &&
  value !== null &&
  (value as { __statorSessionEnd?: unknown }).__statorSessionEnd === true

const isDelivery = (value: unknown): value is Delivery =>
  typeof value === 'object' &&
  value !== null &&
  (value as { __statorDelivery?: unknown }).__statorDelivery === true

/** The id a flow's target has, for a log or a test. */
export function targetId(target: FlowPeer): string {
  return isMachineAt(target) ? instanceId(target.def.name, target.key ?? undefined) : target.name
}

/**
 * Announce that a request changed its session's claims, to the flows that
 * hear the session. The request holds the session's lock and has not been
 * answered: what the flows send is added to `touched` and saved with the
 * rest, and `who.claims()` is the claims as the request left them.
 */
export async function announceClaimsChanged(
  store: MachineStore,
  runtime: SessionRuntime,
  touched: Set<string>,
  claims: unknown,
  origin: Origin,
): Promise<void> {
  for (const named of store.flowsFrom(SESSION_SOURCE)) {
    if (!named.flow.events.includes('claimsChanged')) continue
    runtime.flowJobs.push({
      named,
      fact: {},
      sender: { system: false, claims },
      source: SESSION_SOURCE,
      chain: [],
    })
  }
  await runtime.settleFlows(touched, origin)
}

/**
 * Announce a change of claims that no route's own work is there to carry: a
 * middleware made it. The caller holds the session's lock. What the flows
 * send is saved and fanned out here.
 */
export async function announceClaimsChangedAlone(
  store: MachineStore,
  sessionId: string,
  claims: unknown,
): Promise<void> {
  if (!store.flowsFrom(SESSION_SOURCE).some((named) => named.flow.events.includes('claimsChanged')))
    return
  const { fanOut } = await import('./sse.ts')
  const { scheduleSessionEffects } = await import('./effects.ts')
  const runtime = new SessionRuntime(sessionId, store)
  try {
    const touched = new Set<string>()
    await announceClaimsChanged(store, runtime, touched, claims, { sessionId, clientId: '' })
    const toPersist = new Set([...touched, ...runtime.entryFiredMachines()])
    if (toPersist.size > 0) await runtime.persistTouched(toPersist)
    if (touched.size > 0) await fanOut(touched, { sessionId })
    scheduleSessionEffects(runtime, store, sessionId)
  } finally {
    runtime.dispose()
  }
}

/**
 * Announce that a session opened a live page, or that its last connection to
 * one went, to the flows that hear the session. Nothing is done, and no lock
 * is taken, in an app with no flow that hears it.
 */
export async function announcePresence(
  store: MachineStore,
  startedAs: string,
  event: 'connected' | 'disconnected',
  fact: Record<string, unknown>,
): Promise<void> {
  const hearing = store.flowsFrom(SESSION_SOURCE).filter((n) => n.flow.events.includes(event))
  if (hearing.length === 0) return
  // The session may have been given a new id since the page connected.
  const sessionId = currentSessionId(startedAs)
  const { fanOut } = await import('./sse.ts')
  const { scheduleSessionEffects } = await import('./effects.ts')
  await withSessionLock(sessionId, async () => {
    // A session that has ended has nothing stored, and `ended` said so.
    if (
      event === 'disconnected' &&
      (await store.persistence.get(sessionId, SESSION_REF_KEY)) === null
    ) {
      return
    }
    const claims = (await store.persistence.get(sessionId, CLAIMS_KEY)) ?? undefined
    const runtime = new SessionRuntime(sessionId, store)
    try {
      const touched = new Set<string>()
      for (const named of hearing) {
        runtime.flowJobs.push({
          named,
          fact,
          sender: { system: false, claims },
          source: SESSION_SOURCE,
          chain: [],
        })
      }
      await runtime.settleFlows(touched)
      const toPersist = new Set([...touched, ...runtime.entryFiredMachines()])
      // A page opening or closing is not the person doing something, and does
      // not keep a session alive.
      if (toPersist.size > 0) await runtime.persistTouched(toPersist, { refreshTtl: false })
      if (touched.size > 0) await fanOut(touched, { sessionId })
      scheduleSessionEffects(runtime, store, sessionId)
    } finally {
      runtime.dispose()
    }
  })
}

/** What is known of a session before it is cleared, to announce it by after. */
export async function beforeSessionEnds(
  store: MachineStore,
  sessionId: string,
): Promise<SessionThatEnds> {
  if (store.flowsFrom(SESSION_SOURCE).length === 0) return { ref: undefined, claims: undefined }
  const ref = await store.persistence.get(sessionId, SESSION_REF_KEY)
  const { takePagesOf } = await import('./sse.ts')
  return {
    ref: typeof ref === 'string' ? (ref as SessionRef) : undefined,
    claims: (await store.persistence.get(sessionId, CLAIMS_KEY)) ?? undefined,
    // The live pages it has open. They close with the session, and a flow
    // that keeps a list of who is on a page has to hear that they did.
    pages: takePagesOf(store, sessionId),
  }
}

/** What is known of a session before it ends, to announce it by afterwards. */
export interface SessionThatEnds {
  ref: SessionRef | undefined
  claims: unknown
  pages?: Array<{ route: string; params: Record<string, string> }>
}

/**
 * Tell the flows that hear a collection of one change to it: the keys
 * written and the keys removed. Nobody is behind a collection's change, so
 * the flows run with no session and send as the system. The instances they
 * changed are added to `touched` and saved before this settles.
 */
export async function announceCollectionChange(
  store: MachineStore,
  collection: string,
  change: { changed: readonly string[]; removed: readonly string[]; status: boolean },
  touched: Set<string>,
): Promise<void> {
  const source = collectionSourceName(collection)
  const fact = { changed: [...change.changed], removed: [...change.removed], status: change.status }
  const jobs: FlowJob[] = store
    .flowsFrom(source)
    .map((named) => ({ named, fact, sender: { system: true }, source, chain: [] }))
  if (jobs.length === 0) return
  const runtime = new SessionRuntime(`@collection:${collection}`, store)
  try {
    await settleFlows(store, { jobs, touched, runtime })
    for (const id of touched) await store.persistSharedMachine(id)
  } finally {
    runtime.dispose()
  }
}

/**
 * Announce that a session has ended. Its state is gone, so nothing of it can
 * be sent to or read: a flow that hears this tells the machines that kept
 * something for the session, which `who.session` still names.
 */
export async function announceSessionEnded(
  store: MachineStore,
  was: SessionThatEnds,
  reason: 'cleared' | 'ended' | 'expired',
): Promise<void> {
  const jobs: FlowJob[] = []
  // First that it left each page it had open, then that it ended.
  for (const page of was.pages ?? []) {
    for (const named of store.flowsFrom(SESSION_SOURCE)) {
      if (!named.flow.events.includes('disconnected')) continue
      jobs.push({
        named,
        fact: { ...page, reason: 'offline' },
        sender: { system: false, claims: was.claims },
        source: SESSION_SOURCE,
        chain: [],
      })
    }
  }
  for (const named of store.flowsFrom(SESSION_SOURCE)) {
    if (!named.flow.events.includes('ended')) continue
    jobs.push({
      named,
      fact: { reason },
      sender: { system: false, claims: was.claims },
      source: SESSION_SOURCE,
      chain: [],
    })
  }
  if (jobs.length === 0) return
  const { fanOut } = await import('./sse.ts')
  const touched = new Set<string>()
  const runtime = new SessionRuntime('@session-ended', store)
  try {
    await settleFlows(store, { jobs, touched, runtime, ...(was.ref ? { ended: was.ref } : {}) })
    for (const id of touched) await store.persistSharedMachine(id)
    await fanOut(touched)
  } finally {
    runtime.dispose()
  }
}
