import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { closeSessionConnections } from './sse.ts'
import type { Store } from './store.ts'

export const SESSION_COOKIE = 'stator_sid'

/** Reserved storage-key prefix — framework-only. Machine names may not use it,
 *  so per-session framework keys (like claims) can't collide with a machine. */
export const RESERVED_KEY_PREFIX = '__'
/** Session-claims storage key (a reserved pseudo-machine name in the Store). */
export const CLAIMS_KEY = '__claims'

/** Per-request session state — established once and shared across middleware and
 *  handlers so they see one `sid` (and one claims snapshot), instead of each
 *  calling `getOrCreateSessionId` and risking two ids on a first request. */
export interface SessionState {
  sid: string
  isNew: boolean
  /** App-defined claims; `undefined` until loaded (returning sessions) or set. */
  claims: unknown
  /** Set when claims changed this request and must persist at request end. */
  claimsDirty: boolean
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
    /** A well-formed session id that arrived with no signature while the app
     *  signs its session cookie. Held for `adoptUnsignedSession` to decide. */
    statorUnsignedSid: string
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

/** The cookie value for a session id: the id alone, or the id and its
 *  signature when the app has a secret. */
function cookieValueOf(c: Context, sid: string): string {
  const secret = c.get('statorSecret')
  return secret === undefined ? sid : `${sid}.${signatureOf(sid, secret)}`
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
 * With a secret configured the cookie is `<id>.<signature>`, and only an id
 * whose signature verifies is the server's. A client can then neither choose
 * an id nor keep one it was handed by someone else's server. An id that
 * arrives with no signature is not accepted here. It is noted for
 * `adoptUnsignedSession`, which takes it only if the store already holds
 * that session.
 *
 * With no secret the id is checked for shape alone: a client that sends a
 * well-formed id it made up is given an empty session under it. The shape
 * check also keeps a cookie from naming the framework's own scopes
 * (`@anonymous` and `@app`).
 */
function cookieSessionId(c: Context): string | undefined {
  const value = getCookie(c, SESSION_COOKIE)
  if (!value) return undefined
  const dot = value.indexOf('.')
  const sid = dot === -1 ? value : value.slice(0, dot)
  if (!ISSUED_ID.test(sid)) return undefined
  const secret = c.get('statorSecret')
  // No secret: a cookie signed under an earlier configuration still names
  // its session.
  if (secret === undefined) return sid
  if (dot === -1) {
    c.set('statorUnsignedSid', sid)
    return undefined
  }
  return signatureMatches(sid, value.slice(dot + 1), secret) ? sid : undefined
}

/**
 * Take over a session whose cookie has no signature, when the app signs its
 * session cookie and the store already holds that session. This is how a
 * visitor who was signed in before the app had a secret stays signed in: the
 * id is one the server issued, so it is kept, and the response sets the
 * cookie again with its signature. An id the store has never seen is not
 * adopted, so a client cannot mint one.
 *
 * `known` answers whether the store holds anything for the id.
 */
export async function adoptUnsignedSession(
  c: Context,
  known: (sid: string) => Promise<boolean>,
): Promise<SessionState | null> {
  const sid = c.get('statorUnsignedSid')
  if (sid === undefined || getSessionState(c)) return null
  if (!(await known(sid))) return null
  const state: SessionState = { sid, isNew: false, claims: undefined, claimsDirty: false }
  c.set('statorSession', state)
  // The response now carries a Set-Cookie, so it is this visitor's alone.
  sessionUse(c).used = true
  setSessionCookie(c, sid)
  return state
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
  if (resumed) return { sessionId: resumed.sid, isNew: resumed.isNew }

  const sessionId = randomUUID()
  setSessionCookie(c, sessionId)
  c.set('statorSession', { sid: sessionId, isNew: true, claims: undefined, claimsDirty: false })
  return { sessionId, isNew: true }
}

/**
 * Rotate (or, with `clear`, destroy) the current session *right now* and update
 * the shared session state + cookie. The immediate counterpart to a handler's
 * deferred `rotateSession`/`clearSession` — used from middleware, which runs
 * upstream of the machine pipeline and has no "after the handler" seam.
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
  }
  closeSessionConnections(sessionId)
  setSessionCookie(c, newSessionId)
  const session = getSessionState(c)
  if (session) {
    session.sid = newSessionId
    if (clear) {
      session.claims = undefined
      session.claimsDirty = false
    }
  }
  return newSessionId
}
