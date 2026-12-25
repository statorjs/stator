import type { RefusalOf, SendResult, StandardSchemaV1 } from '../engine/index.ts'
import type { HtmlFragment } from '../template/types.ts'
import type { WireEnvelope } from '../wire/index.ts'
import type { SendAs } from './app-dispatch.ts'
import { assertBodyLimit } from './body-limit.ts'
import type { CookieJar } from './cookies.ts'
import type { AnyMachineDef, EventInputOf, PeersMap } from './define-machine.ts'

/** Machine context passed to a route's render function. Keyed by machine name. */
export type RouteContext = Record<string, unknown>

/**
 * Request context for routes. Mostly delegates to the underlying `Request`
 * via `raw`, plus convenience fields for the bits that need parsing the
 * framework already does (path params, query strings).
 *
 * Same shape on `defineRoute` and `defineApiRoute`. GETs ignore body access,
 * API routes use it.
 */
export interface RouteRequest {
  /** The underlying Web Platform Request. Escape hatch for anything the
   *  wrapper doesn't expose directly. */
  raw: Request
  /** Path params extracted from `[name]` segments. Always strings. */
  params: Record<string, string>
  /** Query string params from the URL. Repeated keys collapse to the
   *  first value (Hono's default). */
  query: Record<string, string | undefined>
  /** HTTP method. Same as `raw.method`. */
  readonly method: string
  /** Full request URL. Same as `raw.url`. */
  readonly url: string
  /** Request headers. Reading one marks the response as varying per visitor,
   *  which withdraws derived Cache-Control; `raw.headers` is the untracked
   *  escape hatch and is outside that proof. */
  readonly headers: Headers
  /** This session's app-defined claims, or `undefined` if none. A peek: never
   *  establishes a session. A defined result withdraws derived Cache-Control. */
  claims<T = unknown>(): T | undefined
  /** Parsed form body. Throws if the content type doesn't match. */
  formData(): Promise<FormData>
  /** Parsed JSON body. Throws on invalid JSON. */
  json<T = unknown>(): Promise<T>
  /** Raw text body. */
  text(): Promise<string>
  /** Raw binary body. */
  arrayBuffer(): Promise<ArrayBuffer>
}

/** Options for `response.cookies.set`. */
export interface RouteCookieOptions {
  domain?: string
  path?: string
  expires?: Date
  maxAge?: number
  httpOnly?: boolean
  secure?: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
}

/**
 * Response side-effect surface for `defineRoute` render functions. Pages
 * return their content (HtmlFragment) and influence response-level
 * concerns by mutating this object. The framework combines the rendered
 * HTML with whatever was set here to build the final HTTP response.
 *
 * `headers` is a real Web Platform `Headers` instance. `status` is a
 * settable property. `cookies` is a focused helper because the cookie
 * attribute model is enough of its own thing to deserve a dedicated API.
 */
export interface RouteResponseContext {
  /** HTTP status code. Default 200. */
  status: number
  /** Response headers. Mutable; standard Headers API. */
  readonly headers: Headers
  /** Cookie helpers. Distinct from headers because cookie attributes
   *  (HttpOnly, SameSite, etc.) deserve a focused API. */
  readonly cookies: {
    set(name: string, value: string, options?: RouteCookieOptions): void
    delete(name: string, options?: Pick<RouteCookieOptions, 'path' | 'domain'>): void
  }
}

/** Machine context for `defineRoute` includes the response side-effect
 *  surface alongside the machine proxies. */
export type RouteRenderContext = RouteContext & {
  /** Reserved key. User machines named `response` would collide; reserved
   *  in the discovery validator. */
  response: RouteResponseContext
}

export interface RouteDefinition {
  readonly __isStatorRoute: true
  /** The machines the page loads (`machines:`). Normalized to `[]`. */
  machines: AnyMachineDef[]
  /** The same array as `machines`, under its old name. The field the server
   *  reads until 4.0; prefer `machines` in new code. */
  reads: AnyMachineDef[]
  render: (ctx: RouteRenderContext, request: RouteRequest) => HtmlFragment
  /** When true, the rendered page opens an SSE channel that receives
   *  patches when any of the route's `machines:` change state — from
   *  any session, not just the viewer's own POSTs. Opt-in: routes without
   *  this flag operate purely on POST request/response. */
  live: boolean
}

export interface DefineRouteConfig<TReads extends ReadonlyArray<AnyMachineDef>> {
  /** The machines the page loads for a request, one render-context entry
   *  each. */
  machines?: TReads
  /** @deprecated Renamed `machines` (same meaning). Removed in 4.0. Declaring
   *  both is an error. */
  reads?: TReads
  render: (ctx: RouteRenderContext, request: RouteRequest) => HtmlFragment
  live?: boolean
}

export function defineRoute<TReads extends ReadonlyArray<AnyMachineDef>>(
  config: DefineRouteConfig<TReads>,
): RouteDefinition {
  const machines = declaredMachines(config, 'defineRoute')
  return hideReads({
    __isStatorRoute: true,
    machines,
    reads: machines,
    render: config.render,
    live: config.live ?? false,
  })
}

// The machine list each route definition owns. A definition's deprecated
// `reads` alias is not enumerable, so a definition spread back into a definer
// brings its list under `machines` only.
const carriedMachines = new WeakSet<object>()

/**
 * The machine list a route config declares, under `machines` or its
 * deprecated old name `reads`, copied so the definition owns its array.
 *
 * Both names set to different arrays is an error when the author wrote both.
 * It is not one when `machines` holds a definition's own array: that came
 * from a spread (`{ ...base, reads: [Other] }`, the 3.0 way to override), so
 * `reads` is what the author wrote. `{ ...base, machines: anything }` sets
 * one name and never gets here, whatever array it passes.
 */
function declaredMachines(
  config: { machines?: ReadonlyArray<AnyMachineDef>; reads?: ReadonlyArray<AnyMachineDef> },
  where: string,
): AnyMachineDef[] {
  const { machines, reads } = config
  let declared = machines ?? reads ?? []
  if (machines !== undefined && reads !== undefined && machines !== reads) {
    if (carriedMachines.has(machines)) declared = reads
    else if (!carriedMachines.has(reads)) {
      throw new Error(
        `stator: ${where} got both machines and reads — keep machines (reads is its old name).`,
      )
    }
  }
  const own = [...declared]
  carriedMachines.add(own)
  return own
}

/** Make a definition's deprecated `reads` alias non-enumerable: still
 *  readable as `route.reads`, but `{ ...route }` copies `machines` alone. */
function hideReads<T extends { reads: unknown }>(definition: T): T {
  return Object.defineProperty(definition, 'reads', { enumerable: false })
}

/** Throw where the route is defined on a `body` that is not a Standard
 *  Schema: a validator's own object, or a plain shape. */
function assertBodySchema(schema: StandardSchemaV1): StandardSchemaV1 {
  const props = (schema as { '~standard'?: { validate?: unknown } } | null)?.['~standard']
  if (typeof props?.validate !== 'function') {
    throw new Error(
      'stator: defineApiRoute body must be a Standard Schema (a Zod, Valibot or ArkType schema is one).',
    )
  }
  return schema
}

export function isStatorRoute(v: unknown): v is RouteDefinition {
  return (
    typeof v === 'object' && v !== null && (v as Record<string, unknown>).__isStatorRoute === true
  )
}

/* ------------------------------------------------------------------ */
/* API routes (defineApiRoute)                                         */
/* ------------------------------------------------------------------ */

export type { Directive } from '../wire/index.ts'

/** Envelope shape API route handlers return when they want the framework
 *  to synthesize an HTTP response. Returning a raw Response is also OK.
 *  Same shape as the wire envelope the client receives. */
export type ApiRouteEnvelope = WireEnvelope

export type ApiRouteResult = Response | ApiRouteEnvelope

/** Helpers available inside an API route handler. The framework provides
 *  these; user handlers ignore the ones they don't need. */
export interface ApiRouteHelpers {
  /** This request's session id, as it arrived. It is the session's
   *  credential: use it in server code, to record a session against an
   *  account or to revoke one later, and never render it, log it or send it
   *  to the browser. After `rotateSession()` the session has a new id, which
   *  that call returns. */
  readonly sid: string
  /** Dispatch an event to a machine, addressed by the imported machine def
   *  (not a magic string). The target name is read from `machine.name`; the
   *  event is type-checked against that machine's declared event union.
   *  Processes the event under the dispatch context, persists touched machines,
   *  fires cross-machine subscriptions. The machine must be in the route's
   *  loaded graph (its `reads`, transitively). Answers `{ committed }`, plus
   *  `refusal` when the machine's guard refused with a reason. Returning
   *  `{ refusal }` answers 422 with it, which a form posted with
   *  `data-stator-enhance` shows beside its fields. The
   *  refusal's `code` is typed by the machine's `refusals:` vocabulary.
   *
   *  A guard that reads `sender()` sees the person whose request this is,
   *  with the claims as they stand at the send. Pass `{ as: server }` when
   *  the event is the server's own, as for a verified webhook, or
   *  `{ as: claims }` to send for someone else. */
  dispatch: <D extends AnyMachineDef>(
    machine: D,
    event: EventInputOf<D>,
    opts?: SendAs,
  ) => Promise<SendResult<RefusalOf<D>>>
  /** Rotate the session id — the fixation defense for privilege changes.
   *  Call on login (state moves to a fresh id; the old id becomes worthless
   *  to anyone who captured it) and on logout with `{ clear: true }` (the
   *  old session's state is DELETED and the browser starts anonymous).
   *  Applied after the handler returns: state persists under the new id and
   *  the response carries the new cookie. Requires a store with
   *  `renameSession` (all built-in stores have it). Returns the id the
   *  session will have, so a login can record it against the account. */
  rotateSession: (opts?: { clear?: boolean }) => string
  /** Read this session's app-defined claims (identity/data). `undefined` if none. */
  claims: <T = unknown>() => T | undefined
  /** Replace this session's claims — persisted at request end. */
  setClaims: (claims: unknown) => void
  /** Drop this session's claims (keeps the session) — persisted at request end. */
  clearClaims: () => void
  /** Destroy this session — its state is deleted and the browser starts
   *  anonymous. Sugar for `rotateSession({ clear: true })`; applied after the
   *  handler returns. */
  clearSession: () => void
  /** End another session by its id: its stored state and claims are deleted
   *  and its live pages are disconnected. Given this request's own session id
   *  it is `clearSession`. See `Sessions.revoke`. */
  revokeSession: (sessionId: string) => Promise<void>
  /** Read/write app-owned cookies (e.g. a login `returnTo`). Distinct from the
   *  framework-managed session cookie; writes take effect on this response. */
  readonly cookies: CookieJar
}

/** What a command route's handler is given as `request`: the request, plus
 *  `body` when the route declared a `body` schema. */
export type CommandRequest<TBody = undefined> = [TBody] extends [undefined]
  ? RouteRequest
  : RouteRequest & {
      /** The request body, checked against the route's `body` schema. It is
       *  the schema's output. */
      readonly body: TBody
    }

export interface ApiRouteDefinition {
  readonly __isStatorApiRoute: true
  /** Largest request body this route accepts, in bytes, when it set one. */
  maxBodyBytes?: number
  /** The schema the request body is checked against, when it declared one. */
  body?: StandardSchemaV1
  /** The machines the handler may dispatch to (`machines:`). Normalized to
   *  `[]`. */
  machines: AnyMachineDef[]
  /** The same array as `machines`, under its old name. The field the server
   *  reads until 4.0. */
  reads: AnyMachineDef[]
  handler: (
    // biome-ignore lint/suspicious/noExplicitAny: erased — the body type is the config's, checked where the route is defined
    request: any,
    helpers: ApiRouteHelpers,
  ) => Promise<ApiRouteResult> | ApiRouteResult
}

/** A command route's config. It has no `method` field: the export name
 *  (`POST`, `PUT`, `PATCH`, `DELETE`) is the HTTP method, so
 *  `export const DELETE = defineApiRoute({ handler })` is a DELETE. A data
 *  GET is `defineDataRoute`. */
export interface DefineApiRouteConfig<
  TReads extends ReadonlyArray<AnyMachineDef>,
  TBody = undefined,
> {
  /** Largest request body this route accepts, in bytes. Overrides
   *  `requests.maxBodyBytes` for this route and method, up or down.
   *  `Infinity` accepts any size. A body over it is answered 413. */
  maxBodyBytes?: number
  /** A Standard Schema the request body is checked against before the
   *  handler runs. The body is read as JSON, or as a form whose fields become
   *  an object (a name sent once is its value, a name sent more than once is
   *  a list). The handler gets the schema's output as `request.body`. A body
   *  that fails is answered 422 with the refusal `/__events` answers with, a
   *  body that is JSON or a form and cannot be read is answered 400, any
   *  other content type is answered 415, and the handler runs for none. */
  body?: StandardSchemaV1<unknown, TBody>
  /** The machines the handler may dispatch to. */
  machines?: TReads
  /** @deprecated Renamed `machines` (same meaning). Removed in 4.0. Declaring
   *  both is an error. */
  reads?: TReads
  handler: (
    request: CommandRequest<TBody>,
    helpers: ApiRouteHelpers,
  ) => Promise<ApiRouteResult> | ApiRouteResult
}

/**
 * A data route, the 3.0 spelling: `method: 'GET'` makes `defineApiRoute`
 * build a read-only data route typed with `{ machines }`.
 *
 * @deprecated Use `defineDataRoute({ machines, handler, revision })`, which
 * takes the same fields without `method` and builds the same definition.
 * This form keeps working through 3.x and is removed in 4.0.
 */
export function defineApiRoute<TReads extends ReadonlyArray<AnyMachineDef> = readonly []>(
  config: DefineQueryRouteConfig<TReads>,
): QueryRouteDefinition
/**
 * A command route: the handler gets `dispatch`, `rotateSession`, claims and
 * cookie helpers. The export name (`POST`, `PUT`, `PATCH`, `DELETE`) is the
 * HTTP method; there is no `method` field. A GET that returns data is a
 * `defineDataRoute`.
 */
export function defineApiRoute<
  TReads extends ReadonlyArray<AnyMachineDef> = readonly [],
  TBody = undefined,
>(config: DefineApiRouteConfig<TReads, TBody>): ApiRouteDefinition
export function defineApiRoute<TReads extends ReadonlyArray<AnyMachineDef>, TBody = undefined>(
  config: DefineQueryRouteConfig<TReads> | DefineApiRouteConfig<TReads, TBody>,
): QueryRouteDefinition | ApiRouteDefinition {
  // The data-route branch builds through defineDataRoute, so the two
  // spellings produce the same definition from one code path.
  if ('method' in config && config.method === 'GET') return defineDataRoute(config)
  const command = config as DefineApiRouteConfig<TReads, TBody>
  if (command.maxBodyBytes !== undefined)
    assertBodyLimit(command.maxBodyBytes, 'defineApiRoute maxBodyBytes')
  const machines = declaredMachines(command, 'defineApiRoute')
  return hideReads({
    __isStatorApiRoute: true,
    ...(command.maxBodyBytes !== undefined ? { maxBodyBytes: command.maxBodyBytes } : {}),
    ...(command.body !== undefined ? { body: assertBodySchema(command.body) } : {}),
    machines,
    reads: machines,
    handler: command.handler,
  })
}

export function isStatorApiRoute(v: unknown): v is ApiRouteDefinition {
  return (
    typeof v === 'object' &&
    v !== null &&
    (v as Record<string, unknown>).__isStatorApiRoute === true
  )
}

/* ------------------------------------------------------------------ */
/* Data GET routes (defineDataRoute)                                   */
/* ------------------------------------------------------------------ */

/** Helpers available inside a data GET handler. Read-only by construction:
 *  there is no `dispatch` here, and that structural absence is what makes
 *  handler reads safe — a handler that cannot dispatch has nothing to
 *  interleave with effect completions or other sessions' commits. */
export interface QueryRouteHelpers<
  TReads extends ReadonlyArray<AnyMachineDef> = ReadonlyArray<AnyMachineDef>,
> {
  /** Read proxies keyed by machine name — the same shape a page's render
   *  context uses (selector + context reads; no send). Typed off the route's
   *  `machines:` tuple (`PeersMap`), so `machines.SitesMachine` is a real proxy
   *  and a mistyped name is a compile error rather than `unknown`. The default
   *  keeps the erased runtime definition loose. */
  machines: PeersMap<TReads>
}

/** What a data GET handler may return: a raw `Response` (passed through
 *  verbatim, `Content-Type` filled from the URL extension only when the
 *  handler set none), a string (`Content-Type` from the URL extension,
 *  `text/plain` fallback), or any JSON-serializable value (always
 *  `application/json`). */
export type QueryRouteResult = Response | string | object

export interface QueryRouteDefinition {
  readonly __isStatorQueryRoute: true
  /** The machines the handler reads (`machines:`). Normalized to `[]`. */
  machines: AnyMachineDef[]
  /** The same array as `machines`, under its old name. The field the server
   *  reads until 4.0. */
  reads: AnyMachineDef[]
  handler: (
    request: RouteRequest,
    helpers: QueryRouteHelpers,
  ) => Promise<QueryRouteResult> | QueryRouteResult
  revision?: () => string | number | Promise<string | number>
}

/** A data route's config: `machines`, the read-only `handler`, and an
 *  optional `revision`. No `method` (the export is `GET`) and no `maxBodyBytes` (a
 *  GET has no body). */
export interface DefineDataRouteConfig<TReads extends ReadonlyArray<AnyMachineDef> = readonly []> {
  /** The machines the handler reads, as `{ machines }` read proxies. */
  machines?: TReads
  /** @deprecated Renamed `machines` (same meaning). Removed in 4.0. Declaring
   *  both is an error. */
  reads?: TReads
  handler: (
    request: RouteRequest,
    helpers: QueryRouteHelpers<TReads>,
  ) => Promise<QueryRouteResult> | QueryRouteResult
  /** The revision ledger: a CHEAP fingerprint of everything the body depends
   *  on (e.g. `() => String(maxUpdatedAt())` — one indexed SELECT). When
   *  present, the ETag derives from it and a matching `If-None-Match`
   *  answers 304 WITHOUT invoking the handler — a polling crawler costs the
   *  fingerprint, not the render. Must change whenever the body could. */
  revision?: () => string | number | Promise<string | number>
}

/** The deprecated `defineApiRoute({ method: 'GET', … })` config: a
 *  `DefineDataRouteConfig` plus the `method` discriminant. */
export interface DefineQueryRouteConfig<TReads extends ReadonlyArray<AnyMachineDef> = readonly []>
  extends DefineDataRouteConfig<TReads> {
  /** The capability discriminant: `'GET'` declares a read-only data route.
   *  Discovery cross-checks it against the export name. */
  method: 'GET'
}

/**
 * Define a read-only data route, exported as `GET`. The handler gets
 * `{ machines }`, read proxies typed off `machines:`; there is no `dispatch`.
 * It returns a `Response`, a string, or a JSON-serializable value, and an
 * optional `revision` answers conditional GETs without running the handler.
 *
 * ```ts
 * export const GET = defineDataRoute({
 *   machines: [Cart],
 *   handler: (_request, { machines }) => ({ items: machines.CartMachine.items }),
 * })
 * ```
 */
export function defineDataRoute<TReads extends ReadonlyArray<AnyMachineDef> = readonly []>(
  config: DefineDataRouteConfig<TReads>,
): QueryRouteDefinition {
  const machines = declaredMachines(config, 'defineDataRoute')
  return hideReads({
    __isStatorQueryRoute: true,
    machines,
    reads: machines,
    handler: config.handler,
    revision: config.revision,
  })
}

export function isStatorQueryRoute(v: unknown): v is QueryRouteDefinition {
  return (
    typeof v === 'object' &&
    v !== null &&
    (v as Record<string, unknown>).__isStatorQueryRoute === true
  )
}
