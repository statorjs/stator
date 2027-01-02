import { randomUUID } from 'node:crypto'
import type { Patch, WireEnvelope } from '../wire/index.ts'
import { isNotReachable } from './access.ts'
import { setPageHandler, watchCollection } from './collection-delivery.ts'
import type { Origin } from './dispatch-context.ts'
import { logSid, scopedLogger } from './logger.ts'
import { recompute } from './recompute.ts'
import { type RenderState, setCollectionBoundHook, sourceId } from './render-context.ts'
import type { RouteDefinition, RouteRequest } from './routing.ts'
import type { SessionRuntime } from './session-runtime.ts'
import type { Store } from './store.ts'

const sseLog = scopedLogger('sse')

/**
 * One open SSE connection. Lifetime equals the underlying TCP connection.
 * The runtime stays alive for the connection's duration — this is the one
 * place per-session state outlives a single request, because the
 * connection *is* a single (very long) request.
 *
 * `renderState` carries the slot bindings + `lastValue` baseline that
 * recompute will diff against when fan-out fires. Each push updates
 * `lastValue` for the bindings touched by the push, so subsequent pushes
 * only emit deltas.
 *
 * Writes never happen inline. Everything outbound — fan-out patches, the
 * initial sync, the heartbeat, the dev broadcast — goes through `enqueue`,
 * and one drain loop per connection owns the socket. A request or a lock is
 * therefore never held across a socket write, and per-connection order is a
 * property of the queue rather than of who awaited what.
 */
export interface Connection {
  id: string
  sessionId: string
  /** The browser page-load identity (client-generated). Lets fan-out
   *  recognize a dispatch's OWN connection: its baseline is advanced and,
   *  when nothing is queued for it, nothing is sent — the POST response
   *  delivers those patches. With a backlog they ride the queue instead, so
   *  the two channels cannot reorder a positional list op. */
  clientId?: string
  /** True once the browser has said it is letting the connection go because
   *  its tab is hidden. */
  away?: boolean
  /** The app's `realtime.offlineAfterMs`, when it set one. */
  offlineAfterMs?: number
  routeKey: string
  /** The route's pattern, as discovery names it (`/r/:id`): what presence
   *  reports. Absent in tests that register a bare connection, where the
   *  route key's path stands in. */
  pattern?: string
  route: RouteDefinition
  /** URL-derived state for this specific connection. Stored at connection
   *  open and reused by every fan-out recompute. Parameterized routes
   *  carry the resolved path params here (`/p/:id` connection knows its
   *  specific id). */
  request: RouteRequest
  runtime: SessionRuntime
  renderState: RenderState
  send: (data: string) => Promise<void>
  /** Tear the underlying stream down from the server side. Supplied by the
   *  transport; absent in tests that register a bare connection. */
  close?: () => void
  closed: boolean
  /** When this connection's session is due to expire, in epoch ms. Unset
   *  while the session has nothing stored that could expire. */
  sessionDueAt?: number
  /** Outbound writes waiting for the drain loop, oldest first. */
  queue: string[]
  /** Bytes waiting in `queue`. The item being written is not counted. */
  queuedBytes: number
  /** True while the drain loop owns the socket — an item is in flight. */
  draining: boolean
  /** This connection's name on the wire. A page uses it to tell this
   *  connection's messages from those of one it replaced. */
  stream: string
  /** The number the next ordered message takes. The page applies them in
   *  this order, whether one reached it here or in a dispatch's answer. */
  seq: number
}

type ConnectionInit = Omit<
  Connection,
  'id' | 'closed' | 'queue' | 'queuedBytes' | 'draining' | 'stream' | 'seq'
>

/** Take the next place in a connection's order. */
function place(conn: Connection): { stream: string; seq: number } {
  return { stream: conn.stream, seq: conn.seq++ }
}

/** Queue a message at the next place in the connection's order. */
export function enqueueOrdered(conn: Connection, envelope: WireEnvelope): void {
  if (conn.closed) return
  enqueue(conn, JSON.stringify({ ...envelope, ...place(conn) }))
}

const connections = new Map<string, Connection>()
let nextId = 0

/** Whether an open live connection's page named this instance. */
export function isInstanceWatched(id: string): boolean {
  for (const conn of connections.values()) {
    if (!conn.closed && conn.renderState.reached.has(id)) return true
  }
  return false
}

/**
 * Send one page somewhere, over its live connection: the page load `origin`
 * names, in its own session. `false` when that page holds no connection,
 * because it has closed, has moved on, or was never live. Then nothing is
 * sent, and nobody is moved from a page they did not ask from.
 */
export function navigateOrigin(
  origin: Origin,
  to: string,
  /** The transition that named where to go, for the report when it cannot. */
  asked?: { machine: string; event: string },
): boolean {
  for (const conn of connections.values()) {
    if (conn.closed || conn.sessionId !== origin.sessionId || conn.clientId !== origin.clientId) {
      continue
    }
    enqueueOrdered(conn, { patches: [], directives: [{ type: 'navigate', to }] })
    return true
  }
  // In production the page is left where it is and nothing is said. In dev
  // this is almost always a page that should be live, so it is reported.
  if (process.env.NODE_ENV !== 'production' && asked) {
    sseLog.error(
      { machine: asked.machine, event: asked.event, to },
      `${asked.machine} took ${asked.event} and named ${to} for the page that asked, and that ` +
        'page holds no live connection, so it was not moved. The event was answered before ' +
        'this, so only a live connection could have told it. A page whose event has an ' +
        'outcome that arrives later must be `// @stator live`.',
    )
  } else {
    sseLog.debug(
      { to },
      'navigate: the page that asked holds no live connection, so it is not sent',
    )
  }
  return false
}

/**
 * A session's presence on one page: how many connections it holds there, and
 * the timer that will say it left once the last one has gone.
 */
interface Present {
  sessionId: string
  route: string
  params: Record<string, string>
  count: number
  store: SessionRuntime['store']
  leaving?: ReturnType<typeof setTimeout>
  /** The connection that went last, for a browser that says why afterwards. */
  last?: { clientId: string | undefined; routeKey: string }
}

const present = new Map<string, Present>()

/** How long after a session's last connection to a page closes it is said to
 *  have gone offline, when the app sets nothing. A browser waits a few seconds
 *  before it reconnects and a poor network takes longer, so this is long
 *  enough that a reload, a dropped connection and a move to a new session id
 *  are not a departure. It matches how long a hidden tab keeps its
 *  connection, so "here" means the same either way. */
const OFFLINE_AFTER_MS = 30_000

function pageOf(conn: Connection): { route: string; params: Record<string, string> } {
  return {
    route: conn.pattern ?? conn.routeKey.slice(conn.routeKey.indexOf(' ') + 1).split('?')[0]!,
    params: { ...(conn.request?.params ?? {}) },
  }
}

function presentKey(sessionId: string, route: string, params: Record<string, string>): string {
  // Params in a stable order, so the key does not depend on how the router
  // listed them.
  const names = Object.keys(params).sort()
  return JSON.stringify([sessionId, route, names.map((n) => params[n])])
}

/** The id a session goes by now, when it has been given a new one. Set once
 *  the session module has loaded: it imports this one. */
let follow: (sessionId: string) => string = (sessionId) => sessionId
void import('./session.ts').then((m) => {
  follow = m.currentSessionId
})

function announce(entry: Present, event: 'connected' | 'disconnected', reason?: string): void {
  const fact = { route: entry.route, params: { ...entry.params }, ...(reason ? { reason } : {}) }
  void import('./flows.ts')
    .then((m) => m.announcePresence(entry.store, entry.sessionId, event, fact))
    .catch((err) => {
      sseLog.error({ err: String(err), event }, 'a page presence fact could not be announced')
    })
}

/** A connection opened: the session is on this page, if it was not already. */
function arrive(conn: Connection): void {
  const { route, params } = pageOf(conn)
  const key = presentKey(conn.sessionId, route, params)
  let entry = present.get(key)
  // What another store knew of this page is not this one's to go on: an app
  // that was closed and started again in the same process.
  if (entry && entry.store !== conn.runtime.store) {
    if (entry.leaving) clearTimeout(entry.leaving)
    present.delete(key)
    entry = undefined
  }
  if (entry) {
    // Back before it was said to have left: it never did.
    if (entry.leaving) clearTimeout(entry.leaving)
    entry.leaving = undefined
    entry.count += 1
    return
  }
  // The same session under the id it had before, on its way out of the same
  // page: this is that session coming back, not a new arrival.
  for (const [was, old] of present) {
    if (!old.leaving || old.route !== route || follow(old.sessionId) !== conn.sessionId) continue
    if (old.store !== conn.runtime.store) continue
    if (presentKey(conn.sessionId, old.route, old.params) !== key) continue
    clearTimeout(old.leaving)
    present.delete(was)
    present.set(key, { ...old, sessionId: conn.sessionId, count: 1, leaving: undefined })
    return
  }
  const fresh: Present = {
    sessionId: conn.sessionId,
    route,
    params,
    count: 1,
    store: conn.runtime.store,
  }
  present.set(key, fresh)
  announce(fresh, 'connected')
}

/** A connection closed. When it was the session's last on this page, the
 *  session has left: at once when the browser said the tab went to sleep,
 *  and after a moment otherwise, in case the page is only reconnecting. */
function depart(conn: Connection): void {
  const { route, params } = pageOf(conn)
  const key = presentKey(conn.sessionId, route, params)
  const entry = present.get(key)
  if (!entry) return
  entry.count -= 1
  if (entry.count > 0) return
  if (conn.away) {
    present.delete(key)
    announce(entry, 'disconnected', 'asleep')
    return
  }
  entry.last = { clientId: conn.clientId, routeKey: conn.routeKey }
  entry.leaving = setTimeout(() => {
    if (present.get(key) !== entry) return
    present.delete(key)
    announce(entry, 'disconnected', 'offline')
  }, conn.offlineAfterMs ?? OFFLINE_AFTER_MS)
  ;(entry.leaving as unknown as { unref?: () => void }).unref?.()
}

/**
 * The browser said it is letting this page's connection go because the tab
 * is hidden. The connection closes a moment later, and is then announced as
 * asleep and not as gone.
 */
export function markAway(sessionId: string, clientId: string, routeKey: string): void {
  for (const conn of connections.values()) {
    if (conn.sessionId === sessionId && conn.clientId === clientId && conn.routeKey === routeKey) {
      conn.away = true
    }
  }
  // The connection may have closed before the browser's word arrived. It is
  // then waiting to be called gone, and is asleep instead.
  for (const [key, entry] of present) {
    if (
      entry.leaving &&
      entry.sessionId === sessionId &&
      entry.last?.clientId === clientId &&
      entry.last.routeKey === routeKey
    ) {
      clearTimeout(entry.leaving)
      present.delete(key)
      announce(entry, 'disconnected', 'asleep')
    }
  }
}

/**
 * The pages a session has open, taken off the books: for a session that is
 * about to end. Its connections close with it, and are then nobody's to
 * announce, so whoever ends the session says it left each page.
 */
export function takePagesOf(
  store: SessionRuntime['store'],
  sessionId: string,
): Array<{ route: string; params: Record<string, string> }> {
  const pages: Array<{ route: string; params: Record<string, string> }> = []
  for (const [key, entry] of present) {
    if (entry.store !== store) continue
    if (entry.sessionId !== sessionId && follow(entry.sessionId) !== sessionId) continue
    if (entry.leaving) clearTimeout(entry.leaving)
    present.delete(key)
    pages.push({ route: entry.route, params: { ...entry.params } })
  }
  return pages
}

/** Forget what is known of who is on which page for a store that is being
 *  shut down or replaced, so nothing is announced into it afterwards. */
export function forgetPresenceOf(store: SessionRuntime['store']): void {
  for (const [key, entry] of present) {
    if (entry.store !== store) continue
    if (entry.leaving) clearTimeout(entry.leaving)
    present.delete(key)
  }
}

export function registerConnection(init: ConnectionInit): Connection {
  const id = `sse${nextId++}`
  const conn: Connection = {
    ...init,
    id,
    closed: false,
    queue: [],
    queuedBytes: 0,
    draining: false,
    stream: randomUUID().slice(0, 8),
    seq: 0,
  }
  // A page-load holds at most one channel per route, so an existing
  // connection with the same (sessionId, clientId, routeKey) is a corpse whose abort we
  // never observed — a half-open socket, or a reconnect that raced its own
  // teardown. Left registered it would pin a SessionRuntime forever and take
  // a slice of every fan-out. Evict it before the new one lands.
  if (init.clientId !== undefined) {
    for (const prior of connections.values()) {
      if (
        prior.clientId === init.clientId &&
        prior.routeKey === init.routeKey &&
        prior.sessionId === init.sessionId
      ) {
        sseLog.debug(
          { id: prior.id, sid: logSid(prior.sessionId), route: prior.routeKey, replacedBy: id },
          'evicting superseded connection',
        )
        unregisterConnection(prior.id)
        prior.close?.()
      }
    }
  }
  connections.set(id, conn)
  arrive(conn)
  sseLog.debug(
    { id, sid: logSid(conn.sessionId), route: conn.routeKey, total: connections.size },
    'connection opened',
  )
  return conn
}

/**
 * Queue a pre-serialized envelope for every open connection, bypassing the
 * recompute path. The dev server's rebuild/error signals ride this so a dev
 * page holds ONE event-stream instead of two — see `dev-native.ts`. Not a
 * fan-out: no diffing, no baseline advance, no per-connection filtering.
 */
export function broadcastEnvelope(payload: unknown): void {
  if (connections.size === 0) return
  const data = JSON.stringify(payload)
  for (const conn of connections.values()) {
    if (!conn.closed) enqueue(conn, data)
  }
}

/** The sessions that have a live page open. */
export function liveSessionIds(): string[] {
  return [...new Set([...connections.values()].map((conn) => conn.sessionId))]
}

/**
 * Hang up every live connection opened under `sessionId`. A session that was
 * rotated, cleared or deleted, or whose claims changed, would otherwise keep
 * receiving its page's updates under the identity it connected with. Each
 * browser reconnects and is authorised afresh.
 */
export function closeSessionConnections(sessionId: string): void {
  for (const conn of [...connections.values()]) {
    if (conn.sessionId !== sessionId) continue
    unregisterConnection(conn.id)
    conn.close?.()
  }
}

/**
 * The session's stored data was just given `ttlSeconds` more to live, so its
 * live connections are due that much later.
 */
export function sessionExtended(sessionId: string, ttlSeconds: number): void {
  const dueAt = Date.now() + ttlSeconds * 1000
  for (const conn of connections.values()) {
    if (conn.sessionId === sessionId) conn.sessionDueAt = dueAt
  }
}

/** When the store says a session's data expires, as a connection holds it:
 *  unset when nothing is stored or what is stored never expires. */
export async function sessionDueAt(
  store: Pick<Store, 'expiresAt'>,
  sessionId: string,
): Promise<number | undefined> {
  const at = await store.expiresAt?.(sessionId)
  return at == null || at === Number.POSITIVE_INFINITY ? undefined : at
}

/**
 * Hang up a connection whose session has expired in the store. The connection
 * renders with the claims and session state it was opened with, so without
 * this it would go on receiving a signed-in page's updates after the session
 * ended. The browser reconnects and is authorised afresh.
 *
 * The store is asked only once the due time has passed, so a session in use
 * costs no reads. It is asked rather than trusted because another process may
 * have extended the session. A store that cannot say is taken at the due time
 * this process knows.
 */
export async function closeIfSessionExpired(
  conn: Connection,
  store: Pick<Store, 'expiresAt'>,
): Promise<void> {
  if (conn.closed || conn.sessionDueAt === undefined || Date.now() < conn.sessionDueAt) return
  const dueAt = conn.sessionDueAt
  let at: number | null = null
  if (store.expiresAt) {
    try {
      at = await store.expiresAt(conn.sessionId)
    } catch {
      // The store could not answer. The next tick asks again.
      return
    }
  }
  // Extended while the store was being asked.
  if (conn.closed || conn.sessionDueAt !== dueAt) return
  if (at !== null) {
    conn.sessionDueAt = at === Number.POSITIVE_INFINITY ? undefined : at
    return
  }
  sseLog.debug({ id: conn.id, sid: logSid(conn.sessionId) }, 'session expired: closing connection')
  unregisterConnection(conn.id)
  conn.close?.()
}

export function unregisterConnection(id: string): void {
  const conn = connections.get(id)
  if (!conn) return
  conn.closed = true
  // Whatever was waiting is discarded with the socket: the client reconnects
  // and resyncs. The drain loop, if mid-write, sees `closed` and exits.
  conn.queue.length = 0
  conn.queuedBytes = 0
  conn.runtime.dispose()
  connections.delete(id)
  depart(conn)
  sseLog.debug(
    { id, sid: logSid(conn.sessionId), route: conn.routeKey, total: connections.size },
    'connection closed',
  )
}

export function activeConnectionCount(): number {
  return connections.size
}

/** Each live connection as presence reads it: who, on which route pattern,
 *  with which path params. */
export function liveConnections(): Array<{
  sessionId: string
  route: string
  params: Readonly<Record<string, string>>
}> {
  return [...connections.values()].map((conn) => ({
    sessionId: conn.sessionId,
    route: conn.pattern ?? conn.routeKey.slice(conn.routeKey.indexOf(' ') + 1).split('?')[0]!,
    params: conn.request?.params ?? {},
  }))
}

/** How long one write to one connection may take before the connection is
 *  treated as dead. `STATOR_SSE_WRITE_TIMEOUT_MS` overrides it. */
const DEFAULT_WRITE_TIMEOUT_MS = 5_000

function writeTimeoutMs(): number {
  const raw = process.env.STATOR_SSE_WRITE_TIMEOUT_MS
  if (raw === undefined || raw === '') return DEFAULT_WRITE_TIMEOUT_MS
  const ms = Number(raw)
  return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_WRITE_TIMEOUT_MS
}

/** Bytes a connection may hold WAITING behind an in-flight write before it is
 *  treated as dead. The item being written is covered by the write deadline,
 *  not by this, and a single waiting item never trips it however large — an
 *  initial sync of a big table is one item. `STATOR_SSE_QUEUE_MAX_BYTES`
 *  overrides it. */
const DEFAULT_QUEUE_MAX_BYTES = 1_048_576

function queueMaxBytes(): number {
  const raw = process.env.STATOR_SSE_QUEUE_MAX_BYTES
  if (raw === undefined || raw === '') return DEFAULT_QUEUE_MAX_BYTES
  const bytes = Number(raw)
  return Number.isFinite(bytes) && bytes > 0 ? bytes : DEFAULT_QUEUE_MAX_BYTES
}

/** Whether anything is queued or in flight for this connection. */
export function hasBacklog(conn: Connection): boolean {
  return conn.draining || conn.queue.length > 0
}

/**
 * Queue one envelope for a connection and return at once. The drain loop
 * writes it when everything ahead of it has been written, so order per
 * connection is FIFO by construction. Overflow drops the connection, the
 * same policy as a write that times out: the client reconnects and resyncs.
 */
export function enqueue(conn: Connection, data: string): void {
  if (conn.closed) return
  conn.queue.push(data)
  conn.queuedBytes += Buffer.byteLength(data)
  if (conn.queue.length > 1 && conn.queuedBytes > queueMaxBytes()) {
    sseLog.warn(
      {
        id: conn.id,
        sid: logSid(conn.sessionId),
        route: conn.routeKey,
        waiting: conn.queue.length,
        bytes: conn.queuedBytes,
        max: queueMaxBytes(),
      },
      'sse queue overflowed — dropping the connection',
    )
    unregisterConnection(conn.id)
    conn.close?.()
    return
  }
  if (!conn.draining) void drain(conn)
}

/** The one writer per connection. Runs until the queue is empty or the
 *  connection closes under it (a timed-out write, an overflow, an abort). */
async function drain(conn: Connection): Promise<void> {
  conn.draining = true
  try {
    while (!conn.closed && conn.queue.length > 0) {
      const data = conn.queue.shift()!
      conn.queuedBytes -= Buffer.byteLength(data)
      await pushToConnection(conn, data)
    }
  } finally {
    conn.draining = false
  }
}

/**
 * Write one envelope to one connection, bounded. The drain loop's single
 * write; nothing else touches the socket.
 *
 * A write to a live socket resolves; a write to a closed one rejects. A write
 * to a HALF-OPEN one does neither once its buffer is full — when a remote
 * laptop sleeps or a NAT drops the mapping, no FIN ever arrives, the socket
 * still looks writable, and the promise simply never settles. Awaited with no
 * deadline, one such connection would stall the fan-out loop: every connection
 * registered after it would receive nothing until the kernel gave up on the
 * socket (minutes) or the same page reconnected and evicted it, and under the
 * session lock the stall would run into the lock's 30s backstop, failing the
 * dispatching request.
 *
 * On a timeout the connection is dropped rather than retried: the client
 * reconnects and gets a full resync, which is cheap by design. Note what the
 * deadline measures: a write to a socket with buffer space resolves at once
 * regardless of the peer, so this fires only when the buffer has stayed full
 * for the whole window — not on a merely slow client. And because the clock
 * starts when the drain loop issues the write, not when the item was queued,
 * a burst behind a slow but healthy socket cannot trip it.
 */
export async function pushToConnection(conn: Connection, data: string): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const outcome = await Promise.race<Outcome>([
      conn.send(data).then((): Outcome => 'sent'),
      new Promise<Outcome>((settle) => {
        timer = setTimeout(() => settle('timeout'), writeTimeoutMs())
        timer.unref?.()
      }),
    ])
    if (outcome === 'timeout') {
      sseLog.warn(
        { id: conn.id, sid: logSid(conn.sessionId), route: conn.routeKey, ms: writeTimeoutMs() },
        'sse write timed out — dropping the connection',
      )
      unregisterConnection(conn.id)
      conn.close?.()
    }
    return outcome
  } catch (err) {
    // Bumped from debug to warn — silent push failures were why "30-50%
    // delivery" was invisible in production logs.
    sseLog.warn({ id: conn.id, sid: logSid(conn.sessionId), err: String(err) }, 'sse push failed')
    return 'failed'
  } finally {
    clearTimeout(timer)
  }
}

type Outcome = 'sent' | 'timeout' | 'failed'

/**
 * Hang up every open connection — the shutdown path. A live response never ends
 * on its own, so `server.close()` cannot complete until these do; see
 * `shutdown.ts` for why they are closed rather than waited on. Returns how many
 * were open. Each handler's own `finally` unregisters again, harmlessly.
 */
export function closeLiveConnections(): number {
  const open = [...connections.values()]
  for (const conn of open) {
    unregisterConnection(conn.id)
    conn.close?.()
  }
  return open.length
}

/**
 * After a state-changing dispatch settles, iterate every open connection
 * whose route's `reads:` intersects `touched`, recompute against that
 * connection's slot map, and queue any resulting patches on its event
 * stream. Recompute mutates the connection's `renderState.lastValue`s so
 * the next push is correctly diffed. Returns as soon as everything is
 * queued: no socket is awaited here, so a dispatch never waits on another
 * page's network.
 *
 * Connections from any session receive pushes — that's the point: an
 * admin tab on session C sees updates triggered by session A's POSTs.
 *
 * `originatorQueued` tells the dispatch path whether the acting page's own
 * patches were queued on its channel (because it already had a backlog)
 * rather than left to the POST response. When true, the response must carry
 * none, or the same positional list op lands twice.
 *
 * `originator` is the place the acting page's own patches took in its
 * connection's order when they were left to the POST response. The response
 * carries it, so the page applies those patches where they belong among the
 * ones its event stream delivers.
 */
// A collection is listened to from the first page that binds it. Its change
// and the machines that moved because of it reach a page in one message.
setCollectionBoundHook(watchCollection)
setPageHandler(async (collection, change, touched, readers) => {
  // The collection as a whole, then each changed or removed key. Nothing here
  // is per session: a collection is the same for every visitor.
  const ids = change
    ? [
        sourceId({ collection }),
        ...change.changed.map((key) => sourceId({ collection, key })),
        ...change.removed.map((key) => sourceId({ collection, key })),
      ]
    : []
  await fanOut(touched, undefined, { ids, readers })
})

export async function fanOut(
  touched: ReadonlySet<string>,
  source?: { sessionId?: string; originClientId?: string },
  /** A collection's change that came with these machines: the source ids to
   *  recompute into the same message, and the machines whose selectors read
   *  the collection, which re-diff on every connection as derived state. */
  collection: { ids: readonly string[]; readers: readonly string[] } = { ids: [], readers: [] },
): Promise<{ originatorQueued: boolean; originator?: { stream: string; seq: number } }> {
  const sourceIds = collection.ids
  const nothing = touched.size === 0 && sourceIds.length === 0 && collection.readers.length === 0
  if (nothing || connections.size === 0) return { originatorQueued: false }

  let enqueued = 0
  let skippedNoIntersect = 0
  let skippedNoPatches = 0
  let skippedOriginator = 0
  let originatorQueued = false
  let originator: { stream: string; seq: number } | undefined

  // Expand through the reverse-reads graph once per fan-out: machines whose
  // SELECTORS derive from a touched machine must re-diff even though their
  // own state didn't move. (Every connection shares the one MachineStore.)
  const first = connections.values().next().value
  const seeds = new Set([...touched, ...collection.readers])
  const { all: expandedTouched, derived } = first
    ? first.runtime.store.expandTouchedForRecompute(seeds)
    : { all: seeds, derived: new Set<string>() }
  for (const reader of collection.readers) if (!touched.has(reader)) derived.add(reader)

  // A page of a session a flow has ended is hung up here and sent nothing,
  // without waiting for the search to reach its session.
  const { anyRevocations, isRevoked } = await import('./revocations.ts')
  const revoked = new Map<string, boolean>()

  for (const conn of [...connections.values()]) {
    if (conn.closed) continue
    if (anyRevocations(conn.runtime.store)) {
      let gone = revoked.get(conn.sessionId)
      if (gone === undefined) {
        gone = await isRevoked(conn.runtime.store, conn.sessionId)
        revoked.set(conn.sessionId, gone)
      }
      if (gone) {
        unregisterConnection(conn.id)
        conn.close?.()
        continue
      }
    }

    // Applicability per machine, judged against the connection's actual
    // bindings (byMachine covers transitive reads, not just declared seeds):
    //   - shared machines: every connection (the shared instance IS the state).
    //   - DIRECTLY-touched session machines: only the touching session's own
    //     connections — and the connection's long-lived runtime must
    //     REHYDRATE them from the Store first, because the mutation happened
    //     in another runtime and this one's actor is frozen at connect time.
    //   - DERIVED session machines (expansion only): every connection that
    //     binds them, any session, no rehydration — their own state didn't
    //     change; their selectors' dependencies did.
    //   - a session machine touched in this connection's session that the
    //     page does NOT bind still has to be rehydrated when the page binds
    //     something derived from it: the derived selector reads it through
    //     this runtime, which would otherwise answer from connect time.
    const applicable: string[] = []
    const ownSession = source?.sessionId !== undefined && source.sessionId === conn.sessionId
    const unboundSources: string[] = []
    let bindsDerived = false
    for (const name of expandedTouched) {
      const directSession = conn.runtime.lifecycleOf(name) === 'session' && !derived.has(name)
      if (!conn.renderState.byMachine.has(name)) {
        if (directSession && ownSession) unboundSources.push(name)
        continue
      }
      if (directSession) {
        if (!ownSession) continue
        await conn.runtime.rehydrate(name)
      } else if (derived.has(name)) {
        bindsDerived = true
      }
      applicable.push(name)
    }
    if (bindsDerived) for (const name of unboundSources) await conn.runtime.rehydrate(name)
    const sources = sourceIds.filter((id) => conn.renderState.byMachine.has(id))
    if (applicable.length === 0 && sources.length === 0) {
      skippedNoIntersect++
      continue
    }

    // The collection as a whole comes first, so a new member's row is
    // rendered at its current values before anything patches inside it.
    const patches: Patch[] = []
    try {
      for (const id of sources) {
        patches.push(...recompute(conn.renderState, id, conn.runtime))
      }
      for (const name of applicable) {
        patches.push(...recompute(conn.renderState, name, conn.runtime))
      }
    } catch (err) {
      if (!isNotReachable(err)) throw err
      // A change opened a part of the page that reads a machine this session
      // may not reach. The connection is closed. The page connects again, is
      // refused, and is told to load again.
      unregisterConnection(conn.id)
      conn.close?.()
      continue
    }
    if (patches.length === 0) {
      skippedNoPatches++
      continue
    }

    // The dispatching page's own connection. With nothing queued for it, the
    // POST response delivers this diff: the recompute above advanced the
    // baseline (so the NEXT push diffs correctly) and sending would
    // double-apply — keyed insert/remove/move ops are not idempotent. With a
    // backlog, the response would overtake what is still queued, and a
    // positional op applied out of order corrupts a list rather than merely
    // staling it — so the diff rides the queue and the response carries none.
    // Matched within the dispatching session, so another visitor naming this
    // page's client id cannot make it skip a diff.
    const isOriginator =
      source?.originClientId !== undefined &&
      conn.clientId !== undefined &&
      conn.clientId === source.originClientId &&
      conn.sessionId === source.sessionId
    if (isOriginator) {
      if (!hasBacklog(conn)) {
        // The response delivers this diff, so it takes the diff's place.
        originator = place(conn)
        skippedOriginator++
        continue
      }
      originatorQueued = true
    }

    enqueueOrdered(conn, { patches })
    enqueued++
  }

  // Log every fan-out at debug so the user can see touched-machines flow and
  // correlate against client-side inspector entries — noisy for prod, so
  // debug. Write outcomes are logged by the drain loop as they happen.
  sseLog.debug(
    {
      touched: [...touched],
      total: connections.size,
      enqueued,
      skippedNoIntersect,
      skippedNoPatches,
      skippedOriginator,
      originatorQueued,
    },
    'fan-out',
  )
  return { originatorQueued, ...(originator ? { originator } : {}) }
}
