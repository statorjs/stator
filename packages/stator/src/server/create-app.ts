import { existsSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { serve } from '@hono/node-server'
import type { Hono } from 'hono'
import { reportCollectionErrorsWith } from '../collection/collection.ts'
import type { LogLevel } from '../config.ts'
import type {
  AnyMachineDef,
  EventInputOf,
  NamedMachine,
  RefusalOf,
  SendResult,
} from '../engine/index.ts'
import { installGracefulShutdown, printStartupNotice } from './banner.ts'
import { type BootTeardown, discoverBoot, runBoot } from './boot.ts'
import { discoverMachines } from './discovery.ts'
import { wireAppEffects } from './effects.ts'
import { loadDotenv } from './env.ts'
import { discoverFlows } from './flows.ts'
import { buildHonoApp } from './http.ts'
import { type ImageTransformer, resolveImagesConfig } from './images.ts'
import { logger, setLogLevel } from './logger.ts'
import { MachineStore } from './machine-store.ts'
import { discoverMiddleware } from './middleware.ts'
import { type Presence, presence } from './presence.ts'
import { resolveAppConfig } from './resolve-config.ts'
import { resumeRevocations } from './revocations.ts'
import { discoverRoutes } from './route-discovery.ts'
import { appSecret } from './secret.ts'
import { setSessionSameSite } from './session.ts'
import { resumeExpiry } from './sessions.ts'
import { dispatchShared, removedDispatchToApp, type SendAs } from './shared-dispatch.ts'
import type { SharedStore } from './shared-store.ts'
import { drainAndClose } from './shutdown.ts'
import { InMemoryStore, type Store } from './store.ts'
import { persistencePosture } from './store-intent.ts'

export interface CreateAppConfig {
  /** The app root: where `.env.local` / `.env` are read from, and the base
   *  for the relative paths below. Defaults to the process working
   *  directory, which is what a `server.ts` started from the app directory
   *  gets anyway — set it when the process starts elsewhere (a service
   *  manager's working directory, `node /app/dist/server.js` from `/`). The
   *  CLI resolves everything against `--root` before calling this. */
  root?: string
  machinesDir: string
  routesDir: string
  staticDir?: string
  /** Swappable persistence adapters, grouped by concern. Both optional —
   *  default to in-memory (restart-wipe). Mirrors `StatorConfig.persistence`. */
  persistence?: {
    /** Session-lifecycle machine state. Defaults to InMemoryStore — fine for
     *  dev, V1 adapters swap in here. */
    session?: Store
    /** Shared-lifecycle machine state for `persist: true` machines (no TTL, one
     *  blob per machine). Defaults to in-memory (restart-wipe); pass
     *  RedisSharedStore for durable app state. */
    shared?: SharedStore
  }
  /** Session policy. */
  sessions?: {
    /** Per-session TTL in seconds. Every set to any of the session's machines
     *  refreshes this expiry. Defaults to 24h (86400). */
    ttlSeconds?: number
    /** Session cookie policy. `cookie.sameSite: 'Strict'` opts into the
     *  controlled CSRF posture. */
    cookie?: { sameSite?: 'Lax' | 'Strict' }
  }
  /** Realtime / push policy. */
  realtime?: {
    /** SSE heartbeat interval in ms (default 25s). Tests shorten it. */
    pingMs?: number
    /** See `StatorConfig.realtime.offlineAfterMs`. Default 30s. */
    offlineAfterMs?: number
  }
  /** Dev-only tooling. */
  dev?: {
    /** Serve + inject the wire inspector toolbar (the dev server's on by
     *  default; production opts in — demo sites want the wire visible). */
    inspector?: boolean
  }
  /** Logging policy. */
  logging?: {
    /** Minimum level to emit. Default: `warn` in production, `info` in dev.
     *  `LOG_LEVEL` env takes precedence over this. */
    level?: LogLevel
  }
  /** Image serving — present mounts the image endpoint over `images.dir`
   *  (extension = delivery format, `?w=` allowlist, disk-cached variants).
   *  Absent → no routes, no transformer loaded. Mirrors `StatorConfig.images`. */
  images?: {
    dir: string
    path?: string
    widths?: number[]
    aspectRatios?: number[]
    transformer?: ImageTransformer
    concurrency?: number
    threads?: number
    encodeTimeoutMs?: number
    maxAge?: number
    staleWhileRevalidate?: number
    immutable?: boolean
  }
  /** Origins allowed to make cross-site writes despite the CSRF guard (exact or
   *  wildcard-subdomain). Mirrors `StatorConfig.trustedOrigins`. */
  trustedOrigins?: readonly string[]
  /** Canonical app URL, exposed via `stator(c).origin`. */
  origin?: string
  /** Signed-cookie signing key. Falls back to `STATOR_SECRET`. Mirrors
   *  `StatorConfig.secret`. */
  secret?: string
  /** Listen host / bind address (used by `listen`). Default: all interfaces. */
  host?: string
  /** Cross-origin READ policy (CORS); `origins` defaults to `trustedOrigins`. */
  cors?: { origins?: string[]; credentials?: boolean }
  /** Extra `<head>` HTML per GET route. A production build uses this to link
   *  that route's own prebuilt scoped-CSS artifact; ignored if omitted. */
  headExtras?: (filePath: string) => string | Promise<string>
  /** Path to the app's `middleware.ts` (if any). Loaded and validated; its
   *  default export must be `defineMiddleware`/`dangerouslyDefineMiddleware`. */
  middlewareFile?: string
  /** Path to the app's `boot.ts` (if any). Its default export must be
   *  `defineBoot(...)`; it runs once when the app starts listening. */
  bootFile?: string
  /** Build identifier for the deploy-aware reload handshake. `stator start`
   *  passes the id baked into the build manifest; absent → no handshake. */
  buildId?: string
  /** Machine code hashes from the build manifest (`loadProductionHead(dist).machines`),
   *  keyed by file relative to `machinesDir`. Omitted ⇒ hashed live at boot;
   *  a discovered machine missing from a supplied map is a boot error. */
  machineHashes?: Readonly<Record<string, string>>
  /** Derived Cache-Control (cacheable read path, layer 3). Defaults on with
   *  modest values (60s / 300s); `false` disables emission. */
  caching?: { sMaxAge?: number; staleWhileRevalidate?: number } | false
  /** The `/__events` gate: an event is accepted only when the page it names
   *  offers it (see `build/offered-events.ts`). `enforce` (default) refuses
   *  one it does not; `warn` logs and lets it through; `off` skips the check. */
  events?: {
    gate?: 'enforce' | 'warn' | 'off'
    /** Largest `/__events` body accepted, in bytes. Default: 65536. */
    maxBytes?: number
  }
  /** Request policy for everything outside `/__events` (which has its own
   *  cap, `events.maxBytes`). */
  requests?: {
    /** Largest request body accepted, in bytes: API routes and anything app
     *  middleware reads. A route can set its own with `maxBodyBytes` on
     *  `defineApiRoute`. `Infinity` accepts any size. Default: no limit in 3.x
     *  (a body over 1048576 logs a warning); 1048576 from 4.0. */
    maxBodyBytes?: number
  }
  /** What each route's page offers, from the build manifest
   *  (`loadProductionHead(dist).events`), keyed by route file relative to
   *  `routesDir`. Omitted ⇒ read from source on first use. */
  offeredEvents?: Readonly<
    Record<
      string,
      { types: readonly string[]; open: readonly string[]; machines?: readonly string[] }
    >
  >
}

type Offered = {
  types: ReadonlySet<string>
  open: readonly string[]
  machines?: ReadonlySet<string>
}

/**
 * What a route's page offers: from the build manifest when there is one,
 * otherwise read from source once per route. The source reader loads the
 * compiler, so it is imported only when first needed.
 */
function offeredEventsLookup(
  root: string,
  routesDir: string,
  built: CreateAppConfig['offeredEvents'],
): (routeFile: string) => Promise<Offered | undefined> {
  const live = new Map<string, Promise<Offered | undefined>>()
  return (routeFile) => {
    if (built) {
      const hit = built[relative(routesDir, routeFile).replace(/\\/g, '/')]
      return Promise.resolve(
        hit && {
          types: new Set(hit.types),
          open: hit.open,
          ...(hit.machines ? { machines: new Set(hit.machines) } : {}),
        },
      )
    }
    let pending = live.get(routeFile)
    if (!pending) {
      pending = existsSync(routeFile)
        ? import('../build/offered-events.ts').then((m) => m.routeOfferedEvents(routeFile, root))
        : Promise.resolve(undefined)
      live.set(routeFile, pending)
    }
    return pending
  }
}

export interface StatorApp {
  /** Start serving. Resolves with the port bound: the one asked for, or the
   *  one the OS chose for `listen(0)`. */
  listen(port: number): Promise<{ port: number }>
  /** Stop serving: no new connections, boot teardown, live streams hung up,
   *  in-flight requests given a bounded deadline. Resolves once the port is
   *  free; a no-op on an app that is not listening. The process is not
   *  exited, so the app can `listen()` again. */
  close(): Promise<void>
  /** For tests — get the underlying Hono fetch handler. */
  fetch: (request: Request) => Response | Promise<Response>
  /** The machine registry + app actors. Kept exposed for advanced use;
   *  prefer the `dispatch` method for server-originated events. */
  store: MachineStore
  /** Server-originated dispatch to an APP-lifecycle machine — the entry
   *  point for webhooks and cron. Same contract as the standalone
   *  `dispatchShared(store, …)`, bound to this app's store. The event is the
   *  system's to a guard that reads `sender()`, unless `{ as: claims }` names
   *  the person it is sent for. */
  dispatch<D extends AnyMachineDef>(
    machine: NamedMachine<D>,
    event: EventInputOf<D>,
    opts?: SendAs,
  ): Promise<SendResult<RefusalOf<D>>>
  /** Which sessions have a live page open right now, and on which route: the
   *  same read `boot.ts` gets. */
  presence: Presence
  /** Break-glass: the raw Hono app. The unsupported paved-road exit — for
   *  sub-app mounts / protocol upgrades the framework surface doesn't cover.
   *  Mutate before `listen`. */
  hono: Hono
}

export async function createApp(config: CreateAppConfig): Promise<StatorApp> {
  // Load .env before anything reads process.env (LOG_LEVEL below, app secrets).
  // No-op if the CLI already loaded it; covers the direct `server.ts` entry.
  // Read from the app root, like the dev servers and the CLI — not from
  // wherever the process happened to start.
  const root = resolve(config.root ?? process.cwd())
  loadDotenv(root)
  const machinesDir = resolve(root, config.machinesDir)
  const routesDir = resolve(root, config.routesDir)
  const staticDir = config.staticDir ? resolve(root, config.staticDir) : undefined

  const resolved = resolveAppConfig(config)
  // Level precedence: LOG_LEVEL env > config > the production default (createApp
  // is the production entry point, so it defaults quiet). setLogLevel also covers
  // the scoped children (http/sse/…), which a bare `logger.level =` would miss.
  setLogLevel(process.env.LOG_LEVEL ?? resolved.logLevel ?? 'warn')
  reportCollectionErrorsWith((name, err) =>
    logger.error({ collection: name, err: String(err) }, 'a collection listener threw'),
  )
  setSessionSameSite(resolved.sameSite ?? 'Lax')
  // Before anything is loaded: an app with no secret does not start in
  // production.
  const secret = appSecret(resolved.secret)
  const { defs } = await discoverMachines(machinesDir, undefined, {
    ...(config.machineHashes ? { hashes: config.machineHashes } : {}),
  })
  const sessionStore = resolved.session ?? new InMemoryStore()
  // What is between the machines: every flow exported from `flows/`, beside
  // the machines directory.
  const flows = await discoverFlows(resolve(machinesDir, '..', 'flows'))
  const store = new MachineStore(defs, sessionStore, {
    sessionTtlSeconds: resolved.sessionTtlSeconds,
    sharedStore: resolved.shared,
    flows,
  })
  // Wire the effect scheduler BEFORE booting: a fresh shared machine fires its
  // initial-state entry effect during boot, and that must have somewhere to go.
  wireAppEffects(store)
  await store.bootSharedMachines()
  await resumeRevocations(store)
  // Not waited for: a session is checked when it is used, whether or not
  // this has reached it.
  void resumeExpiry(store)

  const routes = await discoverRoutes(routesDir)
  const middleware = config.middlewareFile
    ? await discoverMiddleware(resolve(root, config.middlewareFile))
    : undefined
  const bootDef = config.bootFile ? await discoverBoot(resolve(root, config.bootFile)) : undefined
  const inspector = resolved.inspector
  const images = config.images ? resolveImagesConfig(config.images) : undefined
  const app = await buildHonoApp({
    images,
    routes,
    store,
    staticDir,
    headExtras: inspector
      ? async (filePath) => {
          const base = (await config.headExtras?.(filePath)) ?? ''
          return `${base}\n<script src="/@stator/inspector.js" defer></script>`
        }
      : config.headExtras,
    inspector,
    ssePingMs: resolved.ssePingMs,
    offlineAfterMs: resolved.offlineAfterMs,
    trustedOrigins: resolved.trustedOrigins,
    sameSite: resolved.sameSite,
    origin: resolved.origin,
    secret,
    buildId: config.buildId,
    cors: resolved.cors,
    middleware,
    eventGate: config.events?.gate,
    eventMaxBytes: config.events?.maxBytes,
    maxBodyBytes: config.requests?.maxBodyBytes,
    offeredEvents: offeredEventsLookup(root, routesDir, config.offeredEvents),
    // Layer-3 derived Cache-Control: on by default with modest values; the
    // whole block set to `false` disables. (createDevApp never passes it —
    // dev pages must always re-render while editing.)
    caching:
      resolved.caching === false
        ? undefined
        : {
            sMaxAge: resolved.caching?.sMaxAge ?? 60,
            staleWhileRevalidate: resolved.caching?.staleWhileRevalidate ?? 300,
          },
  })

  let running:
    | { server: ReturnType<typeof serve>; teardown?: BootTeardown; unhook: () => void }
    | undefined

  return {
    listen(requested: number): Promise<{ port: number }> {
      return new Promise((resolveFn) => {
        const server = serve(
          { fetch: app.fetch, port: requested, hostname: resolved.host },
          async (info) => {
            const port = info.port
            // Always-on (level-independent) so `warn` prod still confirms boot.
            // Persistence posture in the notice, and a warning for anything
            // actually at risk. Silence about in-memory storage is the defect
            // this closes: the app runs, looks healthy, and loses every session
            // on restart.
            const posture = persistencePosture({
              session: sessionStore,
              shared: store.sharedStore,
              machines: defs,
              production: process.env.NODE_ENV === 'production',
            })
            printStartupNotice({
              port,
              machines: defs.length,
              routes: routes.length,
              persistence: posture.label,
            })
            for (const warning of posture.warnings) logger.warn({}, `stator: ${warning}`)
            // Run boot.ts once the server is up — its long-lived work (a poll, a
            // subscription) starts here, not during createApp, so tests that only
            // `app.fetch` never trigger it.
            const teardown: BootTeardown | undefined = await runBoot(bootDef, {
              dispatch: (machine, event) => dispatchShared(store, machine, event),
              ...removedDispatchToApp,
              presence,
              config: {
                origin: resolved.origin,
                trustedOrigins: resolved.trustedOrigins ?? [],
                sameSite: resolved.sameSite ?? 'Lax',
                cors: resolved.cors,
              },
            })
            // Ctrl+C / SIGTERM (deploy rollover) exits 0, not 130 — quiet in prod.
            // The server stops accepting before boot teardown runs, so nothing
            // new arrives while its sources are being unsubscribed.
            const unhook = installGracefulShutdown(server, { teardown, quiet: true })
            running = { server, teardown, unhook }
            resolveFn({ port })
          },
        )
        // Production is strict about its port (a collision is a deploy
        // error) — but says so in one line, not a stack trace.
        server.on('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EADDRINUSE') {
            logger.error(
              { port: requested },
              `port ${requested} is already in use — is another instance running? (set PORT to change it)`,
            )
            process.exit(1)
          }
          throw err
        })
      })
    },
    close: async () => {
      store.stopReleasing()
      const was = running
      running = undefined
      if (!was) return
      was.unhook()
      await drainAndClose(was.server, { teardown: was.teardown })
    },
    fetch: (request: Request) => app.fetch(request),
    store,
    dispatch: (machine, event, opts) => dispatchShared(store, machine, event, opts),
    ...removedDispatchToApp,
    presence,
    hono: app,
  }
}
