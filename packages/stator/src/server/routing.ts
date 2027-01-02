import type { SessionRef } from '../engine/flow.ts'
import {
  type AskCanReachFirst,
  type NamedMachine as EngineNamedMachine,
  isMachineAt,
  type MachineAt,
  type Reached,
  type Refusal,
  type RefusalOf,
  type SendResult,
  type StandardSchemaV1,
} from '../engine/index.ts'
import type { Claims } from '../engine/register.ts'
import type { HtmlFragment } from '../template/types.ts'
import type { WireEnvelope } from '../wire/index.ts'
import type { LocalPath } from '../wire/safe-url.ts'
import { assertBodyLimit } from './body-limit.ts'
import type { CookieJar } from './cookies.ts'
import type { AnyMachineDef, EventInputOf, PeersMap } from './define-machine.ts'
import type { SendAs } from './shared-dispatch.ts'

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
  claims<T = Claims>(): T | undefined
  /**
   * Whether this visitor may reach a machine the route names. A shared
   * machine's `access` rule may refuse them, and reading it then stops the
   * request with a 403. Ask first, and the route decides what a visitor who
   * may not gets:
   *
   *     if (!request.canReach(board)) return response.redirect('/login', 303)
   *
   * In a page's types the machine cannot be read until this has been asked.
   */
  canReach<T>(machine: T): machine is Exclude<T, AskCanReachFirst>
  /** In `500.stator`, shown because a page threw: what it threw. Absent
   *  everywhere else, and when a page set the status itself. */
  readonly error?: unknown
  /** Parsed form body. Throws if the content type doesn't match. */
  formData(): Promise<FormData>
  /** Parsed JSON body. Throws on invalid JSON. */
  json<T = unknown>(): Promise<T>
  /** Raw text body. */
  text(): Promise<string>
  /** Raw binary body. */
  arrayBuffer(): Promise<ArrayBuffer>
}

/** The request a page is given. */
export interface PageRequest extends RouteRequest {
  /**
   * Who is looking: a reference to the viewer's session, the same one a
   * shared machine reads as `sender().session`. It is not the session's id and
   * proves nothing, so a page hands it to a selector to ask what a machine
   * holds about this visitor: `read(room, (r) => r.seatOf(me))`.
   *
   * A reference a page puts in an event's payload is a claim about someone,
   * never proof of who sent it. A machine tells who sent an event by
   * `sender().session`.
   *
   * A page that reads it is given a session, so it is never cached.
   */
  readonly session: SessionRef | undefined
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
  /** Say this request is not this route's to answer, and stop: the next
   *  route that matches the path is tried, a catch-all for one. Nothing after
   *  the call runs. It is not a 404: a route that knows the thing does not
   *  exist sets `status = 404`, which is answered by `404.stator` when the app
   *  has one and by this route's own markup when it has none. */
  pass(): never
  /** Answer 404 and stop: `status = 404`, with nothing after the call run.
   *  The visitor is shown `404.stator` when the app has one, and a bare 404
   *  when it has none. A route that draws its own not-found markup sets
   *  `status = 404` and goes on to render it. */
  notFound(): never
  /** Send the visitor somewhere else and stop: the status and the `Location`
   *  header, with nothing after the call run. The status is said each time:
   *  302 for a move that may change, 301 for one that will not.
   *
   *  The target is a path on this site, and the type says so: a string
   *  written in place that starts with `/`, or what `safeLocalPath` returns.
   *  A value from the request (`?next=`) is the visitor's to choose, so it
   *  is not a path until `safeLocalPath` has looked at it. `{ external: true }`
   *  takes any URL, for a target the app chose itself, such as a sign-in
   *  provider. A target that would leave the site without it throws. */
  redirect(to: LocalPath, status: RedirectStatus): never
  redirect(to: string, status: RedirectStatus, options: { external: true }): never
}

/** The statuses a redirect can have. A page is asked for with GET, so for a
 *  page the choice is between temporary (302) and permanent (301, which
 *  browsers cache). 303, 307 and 308 differ from those only in what happens
 *  to another method, and are there for a route that knows it needs one. */
export type RedirectStatus = 301 | 302 | 303 | 307 | 308

/** Machine context for `defineRoute` includes the response side-effect
 *  surface alongside the machine proxies. */
export type RouteRenderContext = RouteContext & {
  /** Reserved key. User machines named `response` would collide; reserved
   *  in the discovery validator. */
  response: RouteResponseContext
}

/** What a page's render returns: its markup, or nothing. A page that returns
 *  nothing (a `return` with no value in its frontmatter) answers with an empty
 *  body under whatever status it set, which is how one answers a 404 or a
 *  redirect without drawing a page. */
// biome-ignore lint/suspicious/noConfusingVoidType: a frontmatter's bare `return` is void
export type PageResult = HtmlFragment | undefined | void

/** A machine as a route names it: a machine with one instance by itself,
 *  and a machine with a key by one of its instances, `Machine.at(key)`. */
export type RouteMachine = AnyMachineDef | MachineAt

/** A route's machines for one request: which instance of each, from what the
 *  request carries. */
export type MachinesOf = (request: RouteRequest) => ReadonlyArray<RouteMachine>

export interface RouteDefinition {
  readonly __isStatorRoute: true
  /** The machines the page loads (`machines:`). Normalized to `[]`. For a
   *  route whose machines are a function of the request, the ones the
   *  compiler could see in it, and none for one written by hand. */
  machines: AnyMachineDef[]
  /** The route's machines for a request, when they depend on it. Called
   *  before the render starts, so every instance it names is ready first. */
  machinesOf?: MachinesOf
  render: (
    ctx: RouteRenderContext,
    request: PageRequest,
    /** The route's machines in the order it named them. */
    // biome-ignore lint/suspicious/noExplicitAny: each is the instance its machine's type gives
    machines: any[],
  ) => PageResult
  /** When true, the rendered page opens an SSE channel that receives
   *  patches when any of the route's `machines:` change state — from
   *  any session, not just the viewer's own POSTs. Opt-in: routes without
   *  this flag operate purely on POST request/response. */
  live: boolean
  /** The page reads `request.session`, so it is found before the render. */
  session: boolean
}

export interface DefineRouteConfig<TReads extends ReadonlyArray<AnyMachineDef>> {
  /**
   * The machines the page loads for a request. A list, for machines that are
   * the same for every request:
   *
   *     machines: [StaffMachine, CartMachine]
   *
   * or a function of the request, for a machine with a key, whose instance
   * the request names:
   *
   *     machines: (request) => [StaffMachine, OrgCustomers.at(request.params.org)]
   *
   * The function runs before the render starts and only names instances. It
   * is given the request and takes nothing else from the route.
   */
  machines?: TReads | MachinesOf
  render: (
    ctx: RouteRenderContext,
    request: PageRequest,
    // biome-ignore lint/suspicious/noExplicitAny: a route written by hand names its own types
    machines: any[],
  ) => PageResult
  live?: boolean
  /** The page reads `request.session`: the viewer's session is established
   *  and its reference found before the page renders. */
  session?: boolean
  /** @internal The machines a compiled page's function names, read from its
   *  source: what a route's machines are known to be before any request. */
  __machines?: ReadonlyArray<AnyMachineDef>
}

export function defineRoute<TReads extends ReadonlyArray<AnyMachineDef>>(
  config: DefineRouteConfig<TReads>,
): RouteDefinition {
  const { machines, machinesOf } = declaredMachines(config, 'defineRoute')
  return {
    __isStatorRoute: true,
    machines,
    ...(machinesOf ? { machinesOf } : {}),
    render: config.render,
    live: config.live ?? false,
    session: config.session ?? false,
  }
}

/**
 * The machine list a route config declares, copied so the definition owns its
 * array. `reads` was the name before 3.1 and is gone: a config that still has
 * it is told so, since a plain JavaScript app has no type to say it.
 */
function declaredMachines(
  config: {
    machines?: ReadonlyArray<AnyMachineDef> | MachinesOf
    __machines?: ReadonlyArray<AnyMachineDef>
  },
  where: string,
): { machines: AnyMachineDef[]; machinesOf?: MachinesOf } {
  if ('reads' in config) {
    throw new Error(
      `stator: ${where} got reads, which was renamed machines in 3.1 and removed in 4.0. ` +
        'Rename the key: machines: [...].',
    )
  }
  if (typeof config.machines === 'function') {
    return { machines: [...(config.__machines ?? [])], machinesOf: config.machines }
  }
  for (const def of config.machines ?? []) {
    if (isMachineAt(def)) {
      throw new Error(
        `stator: ${where} names Machine.at(key) in a list. An instance is named for a ` +
          'request, so the machines are a function of it: machines: (request) => [Machine.at(…)].',
      )
    }
  }
  return { machines: [...(config.machines ?? [])] }
}

/** One machine a request names: its definition, and the key it was named
 *  with when it is one instance of a machine with a key. */
export interface RequestMachine {
  def: AnyMachineDef
  /** Set for `Machine.at(key)`, to the key as it was given. */
  at?: { key: unknown }
}

/**
 * The machines a route names for a request, in its order. A machine with a
 * key that is named without one is an error: the route has to say which
 * instance.
 */
export function machinesFor(
  route: { machines: AnyMachineDef[]; machinesOf?: MachinesOf },
  request: RouteRequest,
): RequestMachine[] {
  const named = route.machinesOf ? route.machinesOf(request) : route.machines
  return named.map((machine) => {
    if (isMachineAt(machine)) return { def: machine.def as AnyMachineDef, at: { key: machine.key } }
    if (machine.key) {
      throw new Error(
        `stator: a route names machine "${machine.name}", which has a key, without one. ` +
          'Name an instance: machines: (request) => [Machine.at(key)].',
      )
    }
    return { def: machine }
  })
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
/** A refusal as a handler returns it. One it writes itself needs no `source`:
 *  it goes out as `'route'`. One a `dispatch` gave it is passed on as it is. */
export type HandlerRefusal = Omit<Refusal, 'source'> & { source?: Refusal['source'] }

/** What a command route's handler returns in place of a `Response`. */
export type ApiRouteEnvelope = Omit<WireEnvelope, 'refusal'> & { refusal?: HandlerRefusal }

export type ApiRouteResult = Response | ApiRouteEnvelope

/** Helpers available inside an API route handler. The framework provides
 *  these; user handlers ignore the ones they don't need. */
export interface ApiRouteHelpers {
  /** Dispatch an event to a machine, addressed by the imported machine def
   *  (not a magic string). The target name is read from `machine.name`; the
   *  event is type-checked against that machine's declared event union.
   *  Processes the event under the dispatch context, persists touched machines,
   *  runs the flows the event sets off. The machine must be in the route's
   *  loaded graph (its `reads`, transitively). Answers `{ committed }`, plus
   *  `refusal` when the machine's guard refused with a reason. Returning
   *  `{ refusal }` answers 422 with it, which a form posted with
   *  `data-stator-enhance` shows beside its fields. The
   *  refusal's `code` is typed by the machine's `refusals:` vocabulary.
   *
   *  A guard that reads `sender()` sees the person whose request this is,
   *  with the claims as they stand at the send. Pass `{ as: system }` when
   *  the event is the app's own, as for a verified webhook, or
   *  `{ as: claims }` to send for someone else. */
  dispatch: <D extends AnyMachineDef>(
    machine: EngineNamedMachine<D>,
    event: EventInputOf<D>,
    opts?: SendAs,
  ) => Promise<SendResult<RefusalOf<D>>>
  /** Rotate the session id — the fixation defense for privilege changes.
   *  Call on login (state moves to a fresh id; the old id becomes worthless
   *  to anyone who captured it) and on logout with `{ clear: true }` (the
   *  old session's state is DELETED and the browser starts anonymous).
   *  Applied after the handler returns: state persists under the new id and
   *  the response carries the new cookie. Requires a store with
   *  `renameSession` (all built-in stores have it). The id is the session's
   *  credential and is not handed to the handler. */
  rotateSession: (opts?: { clear?: boolean }) => void
  /** Read this session's app-defined claims (identity/data). `undefined` if none. */
  claims: <T = Claims>() => T | undefined
  /** Replace this session's claims — persisted at request end. */
  setClaims: (claims: Claims) => void
  /** Drop this session's claims (keeps the session) — persisted at request end. */
  clearClaims: () => void
  /** Destroy this session — its state is deleted and the browser starts
   *  anonymous. Sugar for `rotateSession({ clear: true })`; applied after the
   *  handler returns. */
  clearSession: () => void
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
  handler: (
    request: CommandRequest<TBody>,
    helpers: ApiRouteHelpers,
  ) => Promise<ApiRouteResult> | ApiRouteResult
}

/**
 * A command route: the handler gets `dispatch`, `rotateSession`, claims and
 * cookie helpers. The export name (`POST`, `PUT`, `PATCH`, `DELETE`) is the
 * HTTP method; there is no `method` field. A GET that returns data is a
 * `defineDataRoute`.
 */
export function defineApiRoute<
  TReads extends ReadonlyArray<AnyMachineDef> = readonly [],
  TBody = undefined,
>(config: DefineApiRouteConfig<TReads, TBody>): ApiRouteDefinition {
  if ('method' in config) {
    throw new Error(
      'stator: defineApiRoute got method, which was removed in 4.0. The export name is the ' +
        'method: export const POST = defineApiRoute({ … }). A GET that returns data is ' +
        'export const GET = defineDataRoute({ machines, handler }).',
    )
  }
  const command = config
  if (command.maxBodyBytes !== undefined)
    assertBodyLimit(command.maxBodyBytes, 'defineApiRoute maxBodyBytes')
  const { machines } = declaredMachines(command, 'defineApiRoute')
  return {
    __isStatorApiRoute: true,
    ...(command.maxBodyBytes !== undefined ? { maxBodyBytes: command.maxBodyBytes } : {}),
    ...(command.body !== undefined ? { body: assertBodySchema(command.body) } : {}),
    machines,
    handler: command.handler,
  }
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

/** A data route's machines by name. One whose `access` rule reads the claims
 *  is not readable until the handler has asked `request.canReach(machine)`. */
export type RouteMachines<TReads extends ReadonlyArray<RouteMachine>> = {
  [D in DefOf<TReads[number]> as D['name']]: Reached<D, PeersMap<readonly [D]>[D['name']]>
}

/** The definition a route's machine stands for. */
type DefOf<M> =
  M extends MachineAt<infer D extends AnyMachineDef> ? D : M extends AnyMachineDef ? M : never

/** Helpers available inside a data GET handler. Read-only by construction:
 *  there is no `dispatch` here, and that structural absence is what makes
 *  handler reads safe — a handler that cannot dispatch has nothing to
 *  interleave with effect completions or other sessions' commits. */
export interface QueryRouteHelpers<
  TReads extends ReadonlyArray<RouteMachine> = ReadonlyArray<AnyMachineDef>,
> {
  /** Read proxies keyed by machine name — the same shape a page's render
   *  context uses (selector + context reads; no send). Typed off the route's
   *  `machines:` tuple (`PeersMap`), so `machines.SitesMachine` is a real proxy
   *  and a mistyped name is a compile error rather than `unknown`. The default
   *  keeps the erased runtime definition loose. */
  machines: RouteMachines<TReads>
  /** Say this request is not this route's to answer, and stop: the next
   *  route that matches the path is tried. Nothing after the call runs. A
   *  route that knows the thing does not exist returns a 404 of its own. */
  pass(): never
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
  /** The route's machines for a request, when they depend on it. */
  machinesOf?: MachinesOf
  handler: (
    request: RouteRequest,
    helpers: QueryRouteHelpers,
  ) => Promise<QueryRouteResult> | QueryRouteResult
  revision?: () => string | number | Promise<string | number>
}

/** A data route's config: `machines`, the read-only `handler`, and an
 *  optional `revision`. No `method` (the export is `GET`) and no `maxBodyBytes` (a
 *  GET has no body). */
export interface DefineDataRouteConfig<TReads extends ReadonlyArray<RouteMachine> = readonly []> {
  /** The machines the handler reads, as `{ machines }` read proxies: a list,
   *  or a function of the request for a machine with a key, as on a page. */
  machines?: TReads | ((request: RouteRequest) => TReads)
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
export function defineDataRoute<const TReads extends ReadonlyArray<RouteMachine> = readonly []>(
  config: DefineDataRouteConfig<TReads>,
): QueryRouteDefinition {
  const { machines, machinesOf } = declaredMachines(
    config as { machines?: ReadonlyArray<AnyMachineDef> | MachinesOf },
    'defineDataRoute',
  )
  return {
    __isStatorQueryRoute: true,
    machines,
    ...(machinesOf ? { machinesOf } : {}),
    handler: config.handler as QueryRouteDefinition['handler'],
    revision: config.revision,
  }
}

export function isStatorQueryRoute(v: unknown): v is QueryRouteDefinition {
  return (
    typeof v === 'object' &&
    v !== null &&
    (v as Record<string, unknown>).__isStatorQueryRoute === true
  )
}
