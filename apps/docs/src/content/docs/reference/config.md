---
title: "stator.config.ts"
description: "defineConfig and every option: persistence, sessions, realtime, security, dev, and the app secret."
sidebar:
  order: 1
---

A `stator.config.ts` at the app root configures the `stator` CLI, and `createApp`/`createDevApp`. It is optional. With no config file an app runs on in-memory state, on port 3000, with the dev inspector on. Export a `defineConfig(...)` default:

```ts title="stator.config.ts"
import { defineConfig } from '@statorjs/stator/config'
import { RedisStore } from '@statorjs/stator/server'

export default defineConfig({
  persistence: { session: new RedisStore(process.env.REDIS_URL!) },
  sessions: { ttlSeconds: 86_400 },
  secret: process.env.STATOR_SECRET,
})
```

Every field is optional, and fields are grouped by concern. `.env` / `.env.local` are loaded before the config runs, so `process.env` is available here.

## Options

```ts
interface StatorConfig {
  port?: number       // dev/start listen port. Precedence: --port flag > $PORT > this > 3000
  host?: string       // bind address. start: all interfaces; dev: 127.0.0.1. --host overrides
  origin?: string     // canonical app URL (https://example.com) — absolute-URL generation + same-origin anchor
  secret?: string     // signing key for the session cookie and signed cookies. Falls back to STATOR_SECRET. Required in production: the app does not start without one

  persistence?: {
    session?: Store   // session-machine state. Default: InMemoryStore (restart-wipe)
    shared?: SharedStore // shared-machine state for `persist: true` machines. Default: in-memory
  }

  sessions?: {
    ttlSeconds?: number                    // per-session idle expiry. Default: 86400 (24h). The framework expires the session and announces it
    cookie?: { sameSite?: 'Lax' | 'Strict' } // Default: Lax. Strict → allowlist-only cross-site posture
  }

  realtime?: {
    pingMs?: number   // SSE heartbeat interval. Default: 25000
  }

  dev?: {
    inspector?: boolean // dev inspector toolbar. Default: on in dev
  }

  events?: {
    gate?: 'enforce' | 'warn' | 'off' // /__events accepts only what the page offers. Default: enforce
    maxBytes?: number                 // largest /__events body, in bytes. Default: 65536
  }

  requests?: {
    maxBodyBytes?: number // largest request body outside /__events, in bytes; over it → 413. Infinity = no limit. Default: 1048576
  }

  caching?: false | {
    sMaxAge?: number              // derived Cache-Control shared-cache lifetime (seconds). Default: 60
    staleWhileRevalidate?: number // serve-stale window (seconds). Default: 300. `false` never emits
  }

  build?: {
    include?: string[]  // extra paths to copy into dist/ — for what no import graph can see
    untracedImports?: 'error' | 'warn' // an import() the build cannot follow. Default: error
  }

  images?: {
    dir: string          // originals directory (runtime data, NOT static/); mounts the endpoint
    path?: string        // URL prefix; default '/' + basename(dir)
    widths?: number[]    // ?w= allowlist + default srcset widths; an unlisted ?w= redirects to the next one up. Default [400, 800, 1200, 1600]
    aspectRatios?: number[]  // ?h= crop aspects (w/h); default square, 4:3, 3:2, 16:9 + portrait duals
    transformer?: ImageTransformer  // swap sharp for another implementation
    concurrency?: number // max parallel encodes across ALL requests. Default: 2
    threads?: number     // libvips worker threads per encode. Default: sharp's (= reported cores)
    encodeTimeoutMs?: number // per-request encode deadline; past it → 302 to the original. Default: 15000; 0 disables
    maxAge?: number      // Cache-Control freshness lifetime (seconds). Default: 0 (revalidate every use)
    staleWhileRevalidate?: number // serve-stale window (seconds); heals on the NEXT view. Default: 0
    immutable?: boolean  // append `immutable` to a nonzero maxAge — write-once URLs only
  }

  logging?: {
    level?: 'silent' | 'error' | 'warn' | 'info' | 'debug' // Default: warn (prod) / info (dev). LOG_LEVEL env wins
  }

  trustedOrigins?: string[] // origins allowed to make cross-site writes past the CSRF guard (exact or *.wildcard)
  cors?: { origins?: string[]; credentials?: boolean } // cross-origin READ policy; origins defaults to trustedOrigins
}
```

## Notes

- **Persistence is grouped by concern.** `persistence.session` and `persistence.shared` are the two swappable [store adapters](/guides/persistence/). The other groups hold policy, not adapters. See `RedisStore`/`CachedStore`/`RedisSharedStore` in the [server reference](/reference/server/).
- **An app needs a secret.** The session cookie is always signed with it, so the server takes back only a session id it issued. `stator start`, and `createApp` under `NODE_ENV=production`, throw at boot when neither `secret` nor `STATOR_SECRET` is set. `stator dev` makes one the first time and keeps it in `.stator/dev-secret`, which is not committed. [`stator secret`](/reference/cli/) prints a new one.
- **Secrets belong in the environment.** Prefer `process.env.STATOR_SECRET` and a `REDIS_URL` over hard-coding. Use `.env.local` (gitignored) locally and your platform's secrets in production. See [Production](/guides/production/).
- **Derived caching is a proof, not a tag.** The framework emits `Cache-Control: public, s-maxage, stale-while-revalidate` itself on a GET it can prove is identical for every anonymous visitor. The proof holds when every declared read is a shared machine whose `access` reads no claims, and the handler read no session, no claims, no request header and no cookie. Any of those reads withdraws it. A `Cache-Control` already set, by middleware or by the handler, always wins. A response that sets a cookie, from middleware or a handler, is never marked, and neither is a redirect, an error, or the answer to a request that carries an `Authorization` header. Middleware that gates on anything other than `claims()` sets `no-store` itself. `request.raw` is outside the proof, and so is the request's host: a page that builds absolute URLs from `request.url` needs a CDN that keys on host. The dev servers never emit it.
- **Request bodies are capped at 1 MiB unless you set a limit.** `requests.maxBodyBytes` caps every request body outside `/__events` (which has `events.maxBytes`): API routes and anything app middleware reads. A command route's `maxBodyBytes` on `defineApiRoute` overrides it for that route and method, up or down. A body over its limit is answered `413` with `{ "error": "request body exceeds N bytes" }`. When `Content-Length` declares the size, that happens before the handler runs. Otherwise it happens as the body is read, with no more than the limit ever buffered. With neither key set the limit is 1048576 bytes, so an upload route sets its own.
- **Security options** (`trustedOrigins`, `sessions.cookie.sameSite`) pair with the [middleware guide](/guides/middleware/). CORS is opt-in per route or per app through the `cors()` middleware.
- **`build` is rarely needed.** What lands in `dist/` is derived from your module graph, so a new directory needs no configuration. See [what gets copied](/guides/production/#what-gets-copied). `include` is for a directory reached only through a path your code builds at runtime.
- **`createApp`/`createDevApp`** accept this same shape directly, plus dir options, for hand-wired entries. See [dev & build](/reference/dev-and-build/).
- **Image caching is a dial, not a switch.** The default (`maxAge: 0`) makes every use revalidate against a content-hash ETag. That costs a cheap `304` per image per view, and a replaced image is visible immediately. `staleWhileRevalidate` is the usual upgrade: repeat views render from cache while the browser revalidates in the background, so a changed image shows on the next view. `immutable` is for apps whose upload path generates a fresh URL for every file. Once an immutable response is cached there is no server-side recovery, so treat enabling it as a promise. SVG is served as an original only (never resized or transcoded), with script-neutralizing security headers.
- **Small hosts need the encode knobs.** sharp sizes its thread pool from the reported core count. On shared-CPU machines that is the physical host's count, and one large AVIF encode can swamp a fractional vCPU. On a small machine set `concurrency: 1` and `threads: 1`. `encodeTimeoutMs` (default 15s) then guarantees no visitor waits on a slow encode: the request serves the stored original while the variant finishes in the background. If AVIF encoding still dominates, pass `formats={['webp']}` to `<Picture>` and the endpoint never encodes AVIF.
