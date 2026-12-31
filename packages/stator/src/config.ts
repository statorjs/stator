import type { SharedStore, Store } from './server/index.ts'

/** Log verbosity, from most to least severe. Setting a level emits it and
 *  everything above it — `warn` shows `warn`+`error`+`fatal`, hiding
 *  `info`/`debug`. Pino's levels. */
export type LogLevel = 'silent' | 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'

/**
 * Stator app configuration: the persistence adapters, session/realtime policy,
 * and dev port.
 *
 * Loaded from `stator.config.{ts,mts,js,mjs}` at the app root by the `stator`
 * CLI (`dev`/`start`). Grouped by concern so the config principle is visible in
 * the shape: `persistence` holds the swappable adapters (infra); `sessions` /
 * `realtime` / `dev` hold policy. Config owns *how it runs*, never *what it does*
 * (behavior — e.g. a route's `live` flag — stays in code).
 *
 * Every field is optional; omit the file entirely to accept defaults (in-memory
 * persistence, 24h session TTL, port 3000). There is no required machine-graph
 * entry point — machines are file-discovered from `machines/`.
 */
export interface StatorConfig {
  /** Listen port for `dev`/`start`. Precedence: `--port` flag > `$PORT` > this > 3000. */
  port?: number
  /** Listen host / bind address. `stator start` defaults to every interface;
   *  `stator dev` defaults to `127.0.0.1`, since it serves the inspector.
   *  Set `0.0.0.0` (or pass `--host`) to reach dev from another device. */
  host?: string
  /** Canonical app URL (`https://example.com`) — for absolute-URL generation
   *  (redirects, SSE reconnect, OG tags) and as a spoof-proof same-origin
   *  anchor. Exposed to middleware via `stator(c).origin`. */
  origin?: string
  /** Signing secret. The session cookie is signed with it: the server takes
   *  back only a session id it issued, so a client cannot make one up.
   *  It also signs `cookies.setSigned`/`getSigned`, the sealed short-lived
   *  state primitive (OAuth `state`/PKCE, a magic-link token, a WebAuthn
   *  challenge). Falls back to `process.env.STATOR_SECRET`. Use a long random
   *  string (≥32 chars) and keep it out of source: set it in `.env.local` or a
   *  platform secret. An app does not start in production without one. In
   *  development the dev server makes one and keeps it in `.stator/dev-secret`. */
  secret?: string
  /** The swappable persistence adapters, grouped by concern. Both optional —
   *  default to in-memory (restart-wipe). Neither is a machine-graph entry
   *  point (machines are file-discovered). */
  persistence?: {
    /** Session-lifecycle machine state. Default: `InMemoryStore`. Pass a
     *  `RedisStore`/`CachedStore` for durability — the adapter seam. */
    session?: Store
    /** Shared-lifecycle machine state for `persist: true` machines (no TTL, one
     *  blob per machine). Advanced — most apps never set it. Default:
     *  in-memory (restart-wipe). Pass a `RedisSharedStore` for durable app state. */
    shared?: SharedStore
  }
  /** Session policy (no adapter here — that lives in `persistence.session`). */
  sessions?: {
    /** Per-session idle TTL in seconds. Default: 86400 (24h). */
    ttlSeconds?: number
    /** Session cookie policy. */
    cookie?: {
      /** `SameSite` attribute. Default `Lax` (allows same-site subdomains).
       *  `Strict` withholds the cookie from every cross-site request and flips
       *  the CSRF guard to allowlist-only — the controlled posture. */
      sameSite?: 'Lax' | 'Strict'
    }
    // cookieName?, rotation? — reserved policy siblings (not wired yet).
  }
  /** Realtime / push policy. Protocol-neutral so a future WS transport doesn't
   *  make the key a lie. */
  realtime?: {
    /** SSE heartbeat interval in ms (`start` only). Default: 25000. */
    pingMs?: number
    /** How long after a session's last connection to a live page closes it
     *  is announced as `disconnected` with the reason `offline`, in ms. A
     *  page that reconnects sooner never left. A browser waits a few seconds
     *  before it reconnects, and a poor network takes longer, so a short
     *  value announces people as gone who are only reconnecting. Shorten it
     *  where knowing sooner matters more than that. Default: 30000. */
    offlineAfterMs?: number
    // transport? — reserved INTERNAL seam (not user-facing).
  }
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
  /** Dev-only tooling. */
  dev?: {
    /** Dev inspector toolbar (`dev` only). Default: on. */
    inspector?: boolean
  }
  /** Production build policy (`build` only). What lands in `dist/` is derived
   *  from the app's own module graph, so neither field is normally needed. */
  build?: {
    /** Extra app-relative paths (directories or files) to copy into `dist/`.
     *  The escape hatch for what no import graph can see — a directory reached
     *  through a runtime-built path, say `readFile('data/' + name)`. Anything
     *  imported, or opened via a literal `new URL(..., import.meta.url)`, is
     *  already found. */
    include?: string[]
    /** What to do about an `import()` whose specifier no static analysis can
     *  follow. `error` (default) fails the build naming each one, because the
     *  build cannot know what such a call needs; `warn` ships anyway. */
    untracedImports?: 'error' | 'warn'
  }
  /** Origins allowed to make cross-site writes despite the CSRF guard — exact
   *  (`https://app.example.com`) or wildcard-subdomain (`https://*.example.com`).
   *  Same-origin and same-site writes are already allowed; this is for decoupled
   *  frontends or partner domains. */
  trustedOrigins?: string[]
  /** Cross-origin READ policy (CORS) — governs which cross-origin sites may read
   *  responses (distinct from `trustedOrigins`, which governs cross-site writes).
   *  Opt in per route/app with the `cors()` middleware; `origins` defaults to
   *  `trustedOrigins`. */
  cors?: { origins?: string[]; credentials?: boolean }
  /** Derived Cache-Control (the cacheable read path, layer 3): on GET
   *  responses the framework can PROVE anonymous-identical — every declared
   *  read shared-lifecycle, no session use or claims read while handling — it
   *  emits `Cache-Control: public, s-maxage, stale-while-revalidate` so a
   *  CDN can absorb anonymous traffic. A `Cache-Control` set by middleware
   *  or the handler always wins; pages that read session machines,
   *  redirects, errors and requests carrying `Authorization` are never
   *  marked. On by default under
   *  `stator start` (60s / 300s); set to `false` to disable; dev never
   *  emits (editing must always re-render). */
  caching?:
    | {
        /** Shared-cache lifetime in seconds. Default: 60. */
        sMaxAge?: number
        /** Serve-stale-while-refreshing window in seconds. Default: 300. */
        staleWhileRevalidate?: number
      }
    | false
  /** Logging policy. */
  logging?: {
    /** Minimum level to emit. Default: `warn` in production, `info` in dev.
     *  Precedence: `LOG_LEVEL` env > this > default. */
    level?: LogLevel
  }
  /** Image serving. Present → the framework mounts an image endpoint over
   *  `dir` (originals + on-demand variants: the URL's extension is the
   *  delivery format, `?w=` resizes from the allowlist). Absent → no routes,
   *  no transformer loaded — image-free apps pay nothing. */
  images?: {
    /** Directory holding the original images (dated subpaths welcome) —
     *  runtime-written data like a SQLite file, NOT under `static/` (builds
     *  recreate `dist/static`). Relative paths resolve against the cwd. */
    dir: string
    /** URL prefix the endpoint serves under. Default: `/<basename(dir)>`
     *  (`dir: 'media'` → `/media`). */
    path?: string
    /** The `?w=` allowlist, and the default `srcset` widths `getImage`
     *  emits. An allowlist because an open resize parameter is a
     *  denial-of-service invitation. Default: `[400, 800, 1200, 1600]`. */
    widths?: number[]
    /** Crop aspect allowlist (width/height) for `?w=&h=` cover-crops and
     *  `<Picture>` art direction. Default: square, 4:3, 3:2, 16:9 and their
     *  portrait duals. The variant space stays |widths| x |aspectRatios|. */
    aspectRatios?: number[]
    /** Swap the transformer (default: sharp). See `ImageTransformer`. */
    transformer?: import('./server/images.ts').ImageTransformer
    /** Max concurrent encodes across ALL variants (default: 2). A cold-cache
     *  gallery page fans out many transforms at once; the semaphore keeps a
     *  small host from OOMing under AVIF encodes. */
    concurrency?: number
    /** libvips worker threads per encode (default: sharp's default, which is
     *  the REPORTED core count — on a shared-cpu host that's the physical
     *  machine's, so a fractional vCPU fans out 8+ encoder threads. Set `1`
     *  on small hosts.) */
    threads?: number
    /** Per-request encode deadline in ms (default: 15000; 0 disables). Past
     *  it the response 302s to the stored original — real pixels now — while
     *  the encode keeps filling the variant cache for the next request. */
    encodeTimeoutMs?: number
    /** Freshness lifetime in seconds (default: 0 — every use revalidates via
     *  the content-hash ETag; a cheap 304 per image per view). */
    maxAge?: number
    /** Serve-stale window in seconds (default: 0). >0 emits
     *  `stale-while-revalidate` — repeat views render instantly from cache
     *  while the browser revalidates in the background; a changed image heals
     *  on the NEXT view. The bounded-regret middle of the dial. */
    staleWhileRevalidate?: number
    /** Appends `immutable` to a nonzero maxAge. NO server-side recovery
     *  exists once an immutable response is cached — only for apps whose
     *  image URLs are write-once by construction (replacement = new URL). */
    immutable?: boolean
  }
  // observers?: Observer[] — top-level when the observability spec lands.
}

/** Identity helper for a typed config: `export default defineConfig({ … })`. */
export function defineConfig(config: StatorConfig): StatorConfig {
  return config
}
