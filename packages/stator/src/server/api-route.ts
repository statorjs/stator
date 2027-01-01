import { randomUUID } from 'node:crypto'
import type { Context } from 'hono'
import { setCookie } from 'hono/cookie'
import {
  type AnyMachineDef,
  checkKey,
  type InstanceKey,
  instanceId,
  isMachineAt,
} from '../engine/index.ts'
import type { Claims } from '../engine/register.ts'
import type { WireEnvelope } from '../wire/index.ts'
import { safeNavigationUrl } from '../wire/safe-url.ts'
import { isNotReachable, mayReach, NOT_REACHABLE, NotReachable } from './access.ts'
import { BodyTooLargeError, bodyOverLimit } from './body-limit.ts'
import { cookieJar } from './cookies.ts'
import { scheduleSessionEffects } from './effects.ts'
import {
  announceClaimsChanged,
  announceSessionEnded,
  beforeSessionEnds,
  sessionRef,
} from './flows.ts'
import { scopedLogger } from './logger.ts'
import type { MachineStore } from './machine-store.ts'
import type { RenderedResponseEffects } from './render.ts'
import { withContextHeaders } from './response-context.ts'
import type { DiscoveredRoute } from './route-discovery.ts'
import { buildRouteRequest } from './route-request.ts'
import type {
  ApiRouteDefinition,
  ApiRouteEnvelope,
  ApiRouteHelpers,
  Directive,
  RouteRequest,
} from './routing.ts'
import {
  claimsNow,
  gainsClaims,
  getOrCreateSessionId,
  getSessionState,
  NO_CLAIMS,
  readClaims,
  rotateSessionNow,
  sessionIdForCommandRoute,
  withRequestSessionLock,
} from './session.ts'
import { SessionRuntime } from './session-runtime.ts'
import { senderOf } from './shared-dispatch.ts'
import { fanOut } from './sse.ts'
import { issuesWithAbsentFields, schemaRefusal, validateEvent } from './validate-event.ts'

/** Exported for tests, which watch its `warn`. */
export const apiLog = scopedLogger('api')

/**
 * Run an API route handler under a fresh SessionRuntime, marshal the
 * result into an HTTP response, fan-out to live SSE connections.
 *
 * The handler can return:
 *   - A raw Response (escape hatch; framework returns it verbatim).
 *   - A directives envelope `{ patches?, directives?, refusal? }`. The framework
 *     synthesizes the HTTP response based on the client's Accept header:
 *     `text/html` gets a 303 redirect (or a re-render of the source page);
 *     anything else (default JSON for the client runtime) gets the
 *     envelope as JSON.
 */
export async function runApiRoute(
  c: Context,
  discovered: DiscoveredRoute,
  route: ApiRouteDefinition,
  store: MachineStore,
  /** Path params from the framework's own matcher (the dispatch catch-all
   *  bypasses Hono's per-route param extraction). */
  params?: Record<string, string>,
): Promise<Response> {
  const sessionId = sessionIdForCommandRoute(c)
  // The handler is about to use the session, so the browser is given its id.
  const useSession = (): void => {
    getOrCreateSessionId(c)
  }
  // A route that names machines reads or starts this session's.
  if (typeof route.machines === 'function' || (route.machines?.length ?? 0) > 0) useSession()
  let rotation: { clear: boolean; to: string } | null = null
  let request: RouteRequest = params
    ? { ...buildRouteRequest(c, discovered.paramNames), params }
    : buildRouteRequest(c, discovered.paramNames)

  // A declared body is read and checked before the session is locked or a
  // machine is loaded: a body that fails changes nothing.
  if (route.body) {
    const checked = await readBody(c, route.body, request)
    if (checked.response) return checked.response
    request = checked.request
  }

  return withRequestSessionLock(c, store, sessionId, async () => {
    const runtime = new SessionRuntime(sessionId, store, claimsNow(c))
    try {
      await runtime.loadGraph(route.machines)

      // Track which machines got touched so we can persist + fan-out.
      const touched = new Set<string>()

      const helpers: ApiRouteHelpers = {
        dispatch: async (target, event, opts) => {
          const machine = (isMachineAt(target) ? target.def : target) as AnyMachineDef
          const own =
            opts && 'as' in opts
              ? undefined
              : await sessionRef(store, { id: sessionId, held: true })
          const sender = senderOf(opts, {
            system: false,
            claims: claimsNow(c)(),
            ...(own ? { session: own } : {}),
          })
          // Sent for the person behind the request, and so for their session.
          if (!sender.system) useSession()
          // `Machine.at(key)`: the key is checked first, then whether the
          // person may reach that instance, and only then is it started.
          let id = machine.name
          let key: InstanceKey | undefined
          const refusedKey = (why: string) =>
            ({
              committed: false,
              refusal: { code: 'invalid', source: 'schema', message: `key: ${why}` },
            }) as never
          if (isMachineAt(target) && machine.key) {
            const checkedKey = checkKey(machine.key, target.key)
            if ('refused' in checkedKey) return refusedKey(checkedKey.refused)
            key = checkedKey.key
            id = instanceId(machine.name, key)
          } else if (machine.key) {
            throw new Error(
              `stator: dispatch("${machine.name}") — the machine has a key, so an event goes ` +
                'to one of its instances: dispatch(Machine.at(key), event).',
            )
          }
          // Sent for a person, a shared machine is asked whether that person
          // may reach it. `{ as: system }` is the app's own authority.
          if (!sender.system && !mayReach(c, machine, key)) throw new NotReachable(machine)
          if (key !== undefined) {
            const reached = await store.reachLoaded(machine, key)
            if ('missing' in reached) return refusedKey('names no instance')
            if ('refused' in reached) return refusedKey(reached.refused)
          }
          // API routes have no render target to diff against, so dispatches
          // here don't produce patches. (Patches from API-route dispatches
          // would need a target page; that's a future spec.)
          // The target machine is addressed by its def; read the name off it.
          // The payload may be a request body the handler parsed, so it is
          // checked against the machine's schema like any event from outside.
          const checked = await validateEvent(machine, event as { type: string })
          if (checked.refusal) {
            return { committed: false, refusal: checked.refusal } as never
          }
          // No page sent this, and a session did: what the event starts can
          // still answer the session, if no page of it.
          const from = { sessionId, clientId: '' }
          const dispatched = runtime.dispatchEvent(id, checked.event, sender, from)
          // The flows the event set off run before the handler is answered.
          const led = await runtime.settleFlows(dispatched.touched, from)
          const navigate = dispatched.navigate ?? led
          for (const name of dispatched.touched) touched.add(name)
          // Same honesty as client dispatch: a guard-dropped event commits
          // nothing, and handlers (login flows especially) need to know.
          const committed = dispatched.touched.size > 0
          // The engine records the code as a plain string; the vocabulary
          // that narrows it is type-level only (`refusals:`).
          return (
            !committed && dispatched.refusal
              ? { committed, refusal: dispatched.refusal }
              : navigate !== undefined
                ? { committed, navigate }
                : { committed }
          ) as never
        },
        rotateSession: (opts) => {
          useSession()
          rotation = { clear: opts?.clear === true, to: rotation?.to ?? randomUUID() }
        },
        clearSession: () => {
          useSession()
          rotation = { clear: true, to: rotation?.to ?? randomUUID() }
        },
        claims: <T = Claims>() => readClaims<T>(c),
        setClaims: (claims) => {
          useSession()
          const s = getSessionState(c)
          if (s) {
            // A session that becomes someone is moved to a new id, whether
            // or not the handler asks for it.
            if (gainsClaims(s, claims)) rotation ??= { clear: false, to: randomUUID() }
            s.claims = claims
            s.claimsDirty = true
          }
        },
        clearClaims: () => {
          useSession()
          const s = getSessionState(c)
          if (s) {
            s.claims = undefined
            s.claimsDirty = true
          }
        },
        cookies: cookieJar(c),
      }

      let result: Response | ApiRouteEnvelope
      try {
        result = await route.handler(request, helpers)
      } catch (err) {
        // A read past `maxBodyBytes`: the body-limit middleware has logged the
        // refusal and replaces this response with the 413.
        if (isBodyTooLarge(err)) return c.text('Payload Too Large', 413)
        // A dispatch the person may not make: the handler did not catch it.
        if (isNotReachable(err)) {
          apiLog.warn({ path: c.req.path }, err.message)
          return c.json({ error: NOT_REACHABLE }, 403)
        }
        if (bodyOverLimit(c)) {
          // Still a 413, but this error is not the failed read: the handler
          // threw something of its own after it. Say so, or a bug on this
          // path would never be logged.
          apiLog.warn(
            { err: String(err), path: c.req.path },
            'api route handler threw after its body passed the limit',
          )
          return c.text('Payload Too Large', 413)
        }
        apiLog.error({ err: String(err), path: c.req.path }, 'api route handler threw')
        return c.text('Internal Server Error', 500)
      }

      // The handler changed who the session is: the flows that hear that run
      // now, as the new claims, before anything is saved or the id is moved.
      const state = getSessionState(c)
      if (state?.claimsDirty && JSON.stringify(state.claims) !== state.claimsSaved) {
        state.claimsAnnounced = JSON.stringify(state.claims) ?? NO_CLAIMS
        await announceClaimsChanged(store, runtime, touched, state.claims, {
          sessionId,
          clientId: '',
        })
      }

      // Persist committed machines plus any fresh machine that fired its initial
      // entry effect (not in `touched` — an entry commits no transition), so it
      // isn't re-created and re-fired next request. Fan-out stays on `touched`.
      const toPersist = new Set([...touched, ...runtime.entryFiredMachines()])
      if (toPersist.size > 0) {
        await runtime.persistTouched(toPersist)
      }
      if (touched.size > 0) {
        await fanOut(touched, { sessionId })
      }

      // Session rotation (fixation defense). Order matters: the runtime has
      // already persisted under the OLD id and fan-out has reached the old
      // id's connections (about to be navigated away) — now the whole
      // session moves (or, for logout, dies) and the response carries the
      // new cookie. Effect completions must chase the NEW id.
      let effectsSessionId = sessionId
      if (rotation !== null) {
        // Apply the deferred rotation now the handler has returned. The helper
        // moves (or, on clear, deletes) the session, sets the new cookie, and
        // updates the shared session state so the bridge persists claims to the
        // new id. Effect completions must chase the NEW id.
        const was = rotation.clear ? await beforeSessionEnds(store, sessionId) : undefined
        effectsSessionId = await rotateSessionNow(c, store, rotation)
        if (was) await announceSessionEnded(store, was, 'cleared')
      }
      // Effects queued by dispatched events run after this callback returns
      // (never under the session lock); see server/effects.ts.
      scheduleSessionEffects(runtime, store, effectsSessionId)

      // Escape hatch: handler returned a real Response. It goes out with what
      // the context gathered (security headers, the session cookie).
      if (isResponseLike(result)) return withContextHeaders(c, result as Response)

      const envelope = result as ApiRouteEnvelope
      if (
        envelope.patches === undefined &&
        envelope.directives === undefined &&
        envelope.refusal === undefined
      ) {
        // Neither Response-shaped nor envelope-shaped: synthesizing an empty
        // envelope would silently discard whatever the handler meant to send.
        apiLog.warn(
          { path: c.req.path },
          'api route returned a value that is neither a Response nor a {patches, directives} envelope — treating it as an empty envelope',
        )
      }
      return synthesizeResponse(c, request, envelope)
    } finally {
      runtime.dispose()
    }
  })
}

/** Requests answered with a refusal: a body that failed the route's schema,
 *  or a refusal the handler returned. */
const refusedRequests = new WeakSet<Request>()

/** True when this request was answered 422 with a refusal, by the route's
 *  `body` schema or by its handler: an answer about what was sent, which the
 *  request log records as it records a refusal from `/__events`. */
export function bodyRefusedBySchema(c: Context): boolean {
  return refusedRequests.has(c.req.raw)
}

/**
 * Read a command route's body as JSON or as a form, check it against the
 * route's `body` schema, and hand back the request with `body` on it.
 *
 * The body is read here, once, so the request's own readers answer from what
 * was read: `json()` for a JSON body and `formData()` for a form. The readers
 * that would need the bytes again reject and name `request.body`.
 */
async function readBody(
  c: Context,
  schema: NonNullable<ApiRouteDefinition['body']>,
  request: RouteRequest,
): Promise<
  { response: Response; request?: undefined } | { request: RouteRequest; response?: undefined }
> {
  const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  const isForm = type === 'application/x-www-form-urlencoded' || type === 'multipart/form-data'
  const isJson = type === 'application/json' || type.endsWith('+json')
  if (!isForm && !isJson) {
    return { response: c.json({ error: 'expected a JSON or form body' }, 415) }
  }

  let value: unknown
  let form: FormData | undefined
  try {
    if (isForm) {
      form = await request.formData()
      value = formObject(form)
    } else {
      value = await request.json()
    }
  } catch (err) {
    // The body-limit middleware replaces this with its own 413 body.
    if (isBodyTooLarge(err) || bodyOverLimit(c)) {
      return { response: c.text('Payload Too Large', 413) }
    }
    return {
      response: c.json({ error: `could not read the body as ${isForm ? 'a form' : 'JSON'}` }, 400),
    }
  }

  const result = await schema['~standard'].validate(value)
  if (result.issues) {
    const issues = await issuesWithAbsentFields(schema, value, result.issues)
    const refused: WireEnvelope = {
      patches: [],
      directives: [],
      committed: false,
      refusal: schemaRefusal(issues),
    }
    refusedRequests.add(c.req.raw)
    return { response: c.json(refused, 422) }
  }

  const consumed = (reader: string) => () =>
    Promise.reject(
      new Error(
        `stator: ${reader}() after the route's body schema read the body. Use request.body, the schema's output.`,
      ),
    )
  return {
    request: {
      ...request,
      // Getters do not survive a spread as getters; these three are plain
      // values of the request and are copied as such.
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: result.value,
      json: isJson ? <T = unknown>() => Promise.resolve(value as T) : consumed('json'),
      formData: form ? () => Promise.resolve(form as FormData) : consumed('formData'),
      text: consumed('text'),
      arrayBuffer: consumed('arrayBuffer'),
    } as RouteRequest,
  }
}

/** A form's fields as an object: a name sent once is its value, and a name
 *  sent more than once is the list of its values, in order. */
function formObject(form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null)
  form.forEach((_value, name) => {
    if (name in out) return
    const values = form.getAll(name)
    out[name] = values.length === 1 ? values[0] : values
  })
  return { ...out }
}

/** `instanceof Response` alone misses Response objects from another realm or
 *  a wrapping library (another module loader, @hono/node-server's lightweight
 *  class) — and a miss here silently reinterprets the handler's Response as
 *  an envelope. Duck-type the shape the passthrough actually needs. */
export function isResponseLike(v: unknown): v is Response {
  if (v instanceof Response) return true
  const r = v as Response | null
  return (
    typeof r === 'object' &&
    r !== null &&
    typeof r.status === 'number' &&
    typeof r.headers?.get === 'function' &&
    typeof r.arrayBuffer === 'function'
  )
}

/** The Referer header is attacker-controllable, so redirecting back to it is an
 *  open-redirect vector. Return a same-origin relative path (pathname+search)
 *  when the referer matches this request's origin, else '/'. */
function sameOriginReferer(request: RouteRequest): string {
  const ref = request.headers.get('referer')
  if (!ref) return '/'
  try {
    const refUrl = new URL(ref)
    if (refUrl.origin !== new URL(request.url).origin) return '/'
    return `${refUrl.pathname}${refUrl.search}`
  } catch {
    return '/'
  }
}

/**
 * Content-negotiated response synthesis from a directives envelope.
 *
 * - HTML clients (Accept includes text/html, typical for raw browser form
 *   POSTs) get an HTTP-native equivalent. The first `navigate` directive
 *   becomes a 303 + Location. `reload` becomes a 303 back to the referer.
 *   Without a directive, return a minimal 204.
 * - JSON clients (client runtime, default) get the envelope as JSON.
 */
function synthesizeResponse(
  c: Context,
  request: RouteRequest,
  envelope: ApiRouteEnvelope,
): Response {
  const accept = request.headers.get('accept') ?? ''
  const wantsHtml = accept.includes('text/html') && !accept.includes('application/json')

  if (wantsHtml) {
    const navigate = envelope.directives?.find(
      (d): d is Extract<Directive, { type: 'navigate' }> => d.type === 'navigate',
    )
    if (navigate) {
      // Never emit a javascript:/vbscript:/data: Location — coerce to '/'.
      return c.redirect(safeNavigationUrl(navigate.to), 303)
    }
    const reload = envelope.directives?.find((d) => d.type === 'reload')
    if (reload) {
      // The Referer is attacker-controllable; only bounce back to it when it's
      // same-origin, else fall back to '/' (no open redirect).
      return c.redirect(sameOriginReferer(request), 303)
    }
    // No actionable directive for a no-JS client. Send a minimal 204 — via
    // c.body so any cookies set this request (session rotation, the cookie jar)
    // survive; a bare `new Response` would drop c's accumulated Set-Cookie.
    return c.body(null, 204)
  }

  // A handler's refusal answers as `/__events` refuses: a 422 the posting
  // form shows beside its fields. One it passed on from `dispatch` says who
  // refused, and one it wrote itself is the route's own.
  if (envelope.refusal) {
    refusedRequests.add(c.req.raw)
    return c.json(
      {
        patches: envelope.patches ?? [],
        directives: envelope.directives ?? [],
        committed: false,
        refusal: { ...envelope.refusal, source: envelope.refusal.source ?? 'route' },
      },
      422,
    )
  }

  // JSON / client-runtime path.
  return c.json({
    patches: envelope.patches ?? [],
    directives: envelope.directives ?? [],
  })
}

/** Apply rendered response effects (cookies, headers, status) to a Hono
 *  context. Used for GET routes that wrote to the response side-effect
 *  surface during render. */
export function applyRenderedEffects(c: Context, effects: RenderedResponseEffects): void {
  effects.headers.forEach((value, key) => {
    c.header(key, value)
  })
  for (const cookie of effects.cookies) {
    setCookie(c, cookie.name, cookie.value, cookie.options as never)
  }
  if (effects.status !== 200) {
    c.status(effects.status as never)
  }
}

/** The failed read itself, or an error the handler wrapped it in (`cause`). */
function isBodyTooLarge(err: unknown): boolean {
  for (let e = err, depth = 0; e instanceof Error && depth < 8; e = e.cause, depth++) {
    if (e instanceof BodyTooLargeError) return true
  }
  return false
}
