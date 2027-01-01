import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { MachineStore } from './machine-store.ts'
import { withSessionLock } from './session-lock.ts'
import { closeSessionConnections, sessionExtended } from './sse.ts'
import type { Store } from './store.ts'

export const SESSION_COOKIE = 'stator_sid'

/** Reserved storage-key prefix — framework-only. Machine names may not use it,
 *  so per-session framework keys (like claims) can't collide with a machine. */
export const RESERVED_KEY_PREFIX = '__'
/** Session-claims storage key (a reserved pseudo-machine name in the Store). */
export const CLAIMS_KEY = '__claims'
/** When the claims were last written, stored beside them. */
export const CLAIMS_WRITTEN_KEY = '__claimsAt'

/** Per-request session state — established once and shared across middleware and
 *  handlers so they see one `sid` (and one claims snapshot), instead of each
 *  calling `getOrCreateSessionId` and risking two ids on a first request. */
export interface SessionState {
  sid: string
  isNew: boolean
  /** App-defined claims; `undefined` until loaded (returning sessions) or set. */
  claims: unknown
  /** Set when claims changed this request and have not been saved yet. */
  claimsDirty: boolean
  /** The claims as the store holds them, serialized: what was loaded, or what
   *  this request last saved. */
  claimsSaved?: string
  /** The claims the flows that hear the session were last told of in this
   *  request, as JSON, so one change is announced once. */
  claimsAnnounced?: string
  /** True while this request holds its session's lock. */
  lockHeld?: boolean
  /** The session gained claims in middleware and is to be given a new id
   *  when they are saved. */
  rotateDue?: boolean
  /** How many sessions had been moved when this request took up its session,
   *  so a move made since can be told from one made before. */
  arrived?: number
  /** The id was made for this request and the browser has not been given it:
   *  nothing has used the session yet. */
  cookieDue?: boolean
}

/**
 * Whether setting these claims is the session becoming someone: it arrived
 * with a cookie and held no claims. Its id was known before the person was,
 * to the browser and to anyone who planted it there, so the session is moved
 * to a new id. A session made in this request has an id nobody has seen.
 */
export function gainsClaims(session: SessionState, claims: unknown): boolean {
  return claims != null && !session.isNew && session.claimsSaved === undefined
}

/** Layer-3 provability tracking: did this request USE the session plane
 *  (establish/dispatch/session-read) or READ claims? Either makes the
 *  response unprovable as anonymous-identical, so no derived Cache-Control. */
export interface SessionUse {
  used: boolean
  /** Claims were read, whatever the read returned. */
  claimsRead: boolean
  /** A request input beyond the URL was read (a header, a cookie), so the
   *  response may differ per visitor. */
  varied: boolean
}

declare module 'hono' {
  interface ContextVariableMap {
    statorSession: SessionState
    statorSessionUse: SessionUse
  }
}

/** The established session state for this request, if any. */
export function getSessionState(c: Context): SessionState | undefined {
  return c.get('statorSession')
}

/** The request's claims as they stand now, for a session runtime's guards:
 *  what was stored when the request arrived, or what the request has set
 *  since. Reading them here does not count as the page reading its claims. */
export function claimsNow(c: Context): () => unknown {
  return () => getSessionState(c)?.claims
}

/** The request's session-use flags (created on first access). */
export function sessionUse(c: Context): SessionUse {
  let use = c.get('statorSessionUse')
  if (!use) {
    use = { used: false, claimsRead: false, varied: false }
    c.set('statorSessionUse', use)
  }
  return use
}

/** Read the resumed session's claims — a peek that never establishes. Any
 *  read makes the response claims-dependent (layer 3): the page that came
 *  back may be the anonymous one, but the URL now has more than one answer,
 *  and a derived `public` would let a shared cache give this one to a
 *  visitor who is signed in. */
export function readClaims<T = unknown>(c: Context): T | undefined {
  sessionUse(c).claimsRead = true
  return getSessionState(c)?.claims as T | undefined
}

/** The session id this request WOULD have — established state or the arriving
 *  cookie — without creating anything. Null for a first-contact visitor. */
export function peekSessionId(c: Context): string | null {
  return getSessionState(c)?.sid ?? cookieSessionId(c) ?? null
}

/** The shape of an id the server issues (`randomUUID()`). */
const ISSUED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The signature a session id carries in its cookie. */
function signatureOf(sid: string, secret: string): string {
  return createHmac('sha256', secret).update(sid).digest('base64url')
}

/** The cookie value for a session id under a secret: the id and its
 *  signature. */
export function sessionCookieValue(sid: string, secret: string): string {
  return `${sid}.${signatureOf(sid, secret)}`
}

function cookieValueOf(c: Context, sid: string): string {
  return sessionCookieValue(sid, c.get('statorSecret'))
}

function signatureMatches(sid: string, signature: string, secret: string): boolean {
  const expected = Buffer.from(signatureOf(sid, secret))
  const given = Buffer.from(signature)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/**
 * The session id the request's cookie presents, or undefined when it presents
 * none the server issued. Anything else is treated as no cookie, so the
 * visitor is issued a fresh id instead.
 *
 * The cookie is `<id>.<signature>`, and only an id whose signature verifies
 * is the server's. A client can then neither choose an id nor keep one it was
 * handed by someone else's server. The shape check also keeps a cookie from
 * naming the framework's own scopes (`@anonymous` and `@app`).
 */
function cookieSessionId(c: Context): string | undefined {
  const value = getCookie(c, SESSION_COOKIE)
  if (!value) return undefined
  const dot = value.indexOf('.')
  if (dot === -1) return undefined
  const sid = value.slice(0, dot)
  if (!ISSUED_ID.test(sid)) return undefined
  return signatureMatches(sid, value.slice(dot + 1), c.get('statorSecret')) ? sid : undefined
}

/** Resume an EXISTING session from the arriving cookie (populate the shared
 *  state, no cookie write) — or return null for first contact. Resuming is
 *  not establishment: laziness governs CREATION only. */
export function resumeSession(c: Context): SessionState | null {
  const established = getSessionState(c)
  if (established) return established
  const cookieSid = cookieSessionId(c)
  if (cookieSid === undefined) return null
  const state: SessionState = {
    sid: cookieSid,
    isNew: false,
    claims: undefined,
    claimsDirty: false,
    arrived: moves,
  }
  c.set('statorSession', state)
  return state
}

/** Secure cookie flag — set when running behind HTTPS. Enabled by
 *  NODE_ENV=production; can be overridden via STATOR_SECURE_COOKIE. */
function shouldUseSecureCookie(): boolean {
  if (process.env.STATOR_SECURE_COOKIE === '1') return true
  if (process.env.STATOR_SECURE_COOKIE === '0') return false
  return process.env.NODE_ENV === 'production'
}

/** The session cookie's `SameSite`. `Lax` (default) allows same-site sibling
 *  subdomains; `Strict` withholds the cookie from every cross-site request (the
 *  controlled posture — paired with the guard's allowlist-only same-site branch).
 *  Set once at app construction; every `createApp` re-sets it, so it can't leak
 *  across apps in one process. */
let cookieSameSite: 'Lax' | 'Strict' = 'Lax'

/** Configure the session cookie's `SameSite`. Called at app construction. */
export function setSessionSameSite(value: 'Lax' | 'Strict'): void {
  cookieSameSite = value
}

/** Write the session cookie — shared by session creation and rotation so
 *  the flags can never drift apart. */
export function setSessionCookie(c: Context, sessionId: string): void {
  setCookie(c, SESSION_COOKIE, cookieValueOf(c, sessionId), {
    httpOnly: true,
    sameSite: cookieSameSite,
    path: '/',
    secure: shouldUseSecureCookie(),
  })
}

/**
 * ESTABLISH the session — the lazy-creation trigger (dispatches, session-
 * machine reads, SSE connects, explicit session ops call this; anonymous
 * page/data GETs never do). Idempotent per request: the first caller
 * establishes, everyone after reads the same state. A first-contact visitor
 * gets a fresh sid + Set-Cookie HERE and nowhere earlier — the whole
 * cacheable-read-path layer 1.
 */
export function getOrCreateSessionId(c: Context): {
  sessionId: string
  isNew: boolean
} {
  sessionUse(c).used = true
  const resumed = resumeSession(c)
  if (resumed) {
    // An id a command route was holding until something used the session.
    if (resumed.cookieDue) {
      resumed.cookieDue = false
      setSessionCookie(c, resumed.sid)
    }
    return { sessionId: resumed.sid, isNew: resumed.isNew }
  }

  const sessionId = randomUUID()
  setSessionCookie(c, sessionId)
  c.set('statorSession', { sid: sessionId, isNew: true, claims: undefined, claimsDirty: false })
  return { sessionId, isNew: true }
}

/**
 * The session id a command route runs under. A request that arrives with a
 * session resumes it. One that arrives with none is given an id to work
 * under and no cookie: the browser is handed the id by `getOrCreateSessionId`,
 * when the handler first uses the session. A webhook, or a request that is
 * refused before it does anything, leaves with no cookie.
 */
export function sessionIdForCommandRoute(c: Context): string {
  const resumed = resumeSession(c)
  if (resumed) {
    if (!resumed.cookieDue) sessionUse(c).used = true
    return resumed.sid
  }
  const sessionId = randomUUID()
  c.set('statorSession', {
    sid: sessionId,
    isNew: true,
    claims: undefined,
    claimsDirty: false,
    cookieDue: true,
  })
  return sessionId
}

/**
 * The session the request's cookie named has just been ended from outside
 * it. Give the browser a new id, so the one that was ended is not taken up
 * again by whoever still holds it.
 */
export function replaceEndedSession(c: Context, state: SessionState): void {
  sessionUse(c).used = true
  state.sid = randomUUID()
  state.isNew = true
  setSessionCookie(c, state.sid)
}

/**
 * Save the request's claims if it changed them. The caller holds the
 * session's lock, so the write is ordered with every other write to the
 * session, and a move or a delete that follows takes the claims with it.
 *
 * A live connection renders with the claims it was opened with. When they
 * change, its pages reconnect and are authorised afresh. A write of the same
 * claims, as a middleware that refreshes them on every request makes, leaves
 * the connections alone.
 */
/** What `claimsAnnounced` holds once the flows were told the claims are gone. */
export const NO_CLAIMS = 'none'

async function saveDirtyClaims(
  c: Context,
  store: {
    persistence: Pick<Store, 'set' | 'deleteSession' | 'renameSession'>
    sessionTtlSeconds: number
  } & Partial<Pick<MachineStore, 'flowsFrom'>>,
): Promise<void> {
  const session = getSessionState(c)
  if (!session?.claimsDirty) return
  // Claims a middleware changed, which no route announced. The flows that
  // hear the session are told before the claims are saved or the id moved.
  const next = JSON.stringify(session.claims)
  const told = next ?? NO_CLAIMS
  if (store.flowsFrom && next !== session.claimsSaved && told !== session.claimsAnnounced) {
    session.claimsAnnounced = told
    const { announceClaimsChangedAlone } = await import('./flows.ts')
    await announceClaimsChangedAlone(store as MachineStore, session.sid, session.claims)
  }
  if (session.rotateDue) await rotateSessionNow(c, store)
  await store.persistence.set(session.sid, CLAIMS_KEY, session.claims, {
    ttlSeconds: store.sessionTtlSeconds,
  })
  await store.persistence.set(session.sid, CLAIMS_WRITTEN_KEY, Date.now(), {
    ttlSeconds: store.sessionTtlSeconds,
  })
  session.claimsDirty = false
  const saved = JSON.stringify(session.claims)
  if (saved !== session.claimsSaved) closeSessionConnections(session.sid)
  session.claimsSaved = saved
  sessionExtended(session.sid, store.sessionTtlSeconds)
}

/**
 * Run a request's work on its session under the session's lock, and save the
 * claims the request changed before the lock is let go. The claims are saved
 * to the id the session has by then, which a rotation inside `fn` has moved.
 */
export function withRequestSessionLock<T>(
  c: Context,
  store: {
    persistence: Pick<Store, 'set' | 'deleteSession' | 'renameSession'>
    sessionTtlSeconds: number
  } & Partial<Pick<MachineStore, 'flowsFrom'>>,
  sessionId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return holdRequestLock(c, sessionId, async () => {
    try {
      return await fn()
    } finally {
      await saveDirtyClaims(c, store)
    }
  })
}

/**
 * Run `fn` holding the request's session lock, and mark the request as
 * holding it for as long as `fn` runs. A request that already holds it runs
 * `fn` directly: the lock does not nest.
 */
async function holdRequestLock<T>(c: Context, sessionId: string, fn: () => Promise<T>): Promise<T> {
  const session = getSessionState(c)
  if (session?.lockHeld) return fn()
  return withSessionLock(sessionId, async () => {
    const held = getSessionState(c)
    if (held) held.lockHeld = true
    try {
      return await fn()
    } finally {
      if (held) held.lockHeld = false
    }
  })
}

/**
 * `rotateSessionNow` for a caller that holds no lock, which is middleware.
 * The move or the delete waits for the session's lock, so a request in
 * flight on the old id saves first and what it saved goes with the session,
 * or is deleted with it. Without that, the request would write the old id
 * back after it had been moved away.
 */
export function rotateSessionLocked(
  c: Context,
  store: { persistence: Pick<Store, 'deleteSession' | 'renameSession'> },
  opts?: { clear?: boolean },
): Promise<string> {
  const { sessionId } = getOrCreateSessionId(c)
  return holdRequestLock(c, sessionId, async () => {
    const now = currentSessionId(sessionId)
    const session = getSessionState(c)
    if (now !== sessionId && session?.sid === sessionId) {
      // The session had moved before this request arrived, and left its id
      // behind. The cookie that still names the id is one from before a
      // sign-in: its holder is given a session of their own, and is not led
      // to the one that signed in.
      if (!movedSince(sessionId, session.arrived ?? moves)) {
        replaceEndedSession(c, session)
        session.claims = undefined
        session.claimsDirty = false
        session.claimsSaved = undefined
        session.rotateDue = false
        return session.sid
      }
      // Another request moved the session while this one was in flight.
      // Follow it to where it went: a second move would start from an id
      // that holds nothing, and leave the browser with a cookie for an empty
      // session.
      session.sid = now
      session.rotateDue = false
      setSessionCookie(c, now)
      if (!opts?.clear) return now
    }
    return rotateSessionNow(c, store, opts)
  })
}

/**
 * Rotate (or, with `clear`, destroy) the current session *right now* and update
 * the shared session state + cookie. The caller holds the session's lock: a
 * command route applies its handler's deferred `rotateSession`/`clearSession`
 * with it, and middleware goes through `rotateSessionLocked`.
 *
 * Rotate: state moves to a fresh id (fixation defense on privilege change);
 * any claims set this request follow to the new id at persist time. Clear: the
 * old session's state is DELETED and the browser starts anonymous. Returns the
 * new session id.
 */
export async function rotateSessionNow(
  c: Context,
  store: { persistence: Pick<Store, 'deleteSession' | 'renameSession'> },
  opts?: { clear?: boolean; to?: string },
): Promise<string> {
  const { sessionId } = getOrCreateSessionId(c)
  const clear = opts?.clear === true
  const newSessionId = opts?.to ?? randomUUID()
  if (clear) {
    await store.persistence.deleteSession(sessionId)
  } else {
    if (!store.persistence.renameSession) {
      throw new Error(
        'stator: rotateSession requires a store with renameSession — ' +
          'the configured custom store does not implement it.',
      )
    }
    await store.persistence.renameSession(sessionId, newSessionId)
    sessionMoved(sessionId, newSessionId)
  }
  closeSessionConnections(sessionId)
  setSessionCookie(c, newSessionId)
  const session = getSessionState(c)
  if (session) {
    session.sid = newSessionId
    session.rotateDue = false
    if (clear) {
      session.claims = undefined
      session.claimsDirty = false
    }
  }
  return newSessionId
}

/** Where a session's state went when its id was changed, by the id it had. */
const moved = new Map<string, { to: string; at: number; move: number }>()
/** How many moves there have been, so one can be told from an earlier one. */
let moves = 0

/** Whether the session with this id was moved after the count stood at `since`. */
function movedSince(sessionId: string, since: number): boolean {
  const entry = moved.get(sessionId)
  return entry !== undefined && entry.move > since
}
const MOVED_KEPT_MS = 24 * 60 * 60 * 1000

/** Note that a session's state now lives under another id. */
export function sessionMoved(from: string, to: string): void {
  const now = Date.now()
  for (const [id, entry] of moved) if (now - entry.at > MOVED_KEPT_MS) moved.delete(id)
  moved.set(from, { to, at: now, move: ++moves })
}

/**
 * The id a session has now, given one it had. Work that was started for a
 * session and ends later, an effect or a flow's answer, remembers the id of
 * the time. Signing in changes the id and keeps the session, and this is how
 * that work still finds it.
 */
export function currentSessionId(sessionId: string): string {
  let id = sessionId
  for (let hops = 0; hops < 16; hops++) {
    const next = moved.get(id)
    if (!next) break
    id = next.to
  }
  return id
}
