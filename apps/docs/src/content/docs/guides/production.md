---
title: Production builds & deployment
description: "Compile once and serve: stator build, the island manifest, and a Fly.io recipe."
sidebar:
  order: 14
---

Development and production run your app the same way — the difference is when compilation happens. `stator dev` compiles on import from your source tree; `stator build` compiles everything ahead of time, and `stator start` serves the result with no bundler in the process.

```bash
stator build    # compile the app to dist/ (runs `stator check` first)
stator start    # serve the built dist/ in production
```

A [`create-stator`](/introduction/installation/) project ships these as `pnpm build` / `pnpm start`.

The build:

1. copies what your code actually reaches into `dist/` (see [what gets copied](#what-gets-copied)),
2. compiles each `.stator` to a sibling `.ts` and rewrites imports,
3. writes each route's scoped CSS to its own stylesheet under `dist/static/css/`, holding only the components that route's imports reach,
4. bundles every [client island](/guides/client-components/) through one bundler pass into hashed assets under `dist/static/assets/`, stubbing any server-machine imports down to `{ name }` so server code never reaches a browser bundle,
5. walks each route's import graph and writes `dist/stator-manifest.json` — which islands each route needs, plus the per-build id.

`stator start` loads that manifest to link each route's stylesheet and inject its island scripts, and stamps the build id into live pages so the deploy-aware [reload handshake](/guides/realtime-sse/) can reload a page left on an older build. It runs your `stator.config.ts` exactly as dev does — same store, same session policy — reading it **from the artifact**, which is what makes `dist/` the whole deployment.

## The artifact is the deployment

`dist/` is self-contained: your compiled routes and machines, the directories they reach, `static/`, root-level files your code opens, `stator.config.ts` and everything it imports, and a `package.json` describing what to install. Copy that one directory to a server, install dependencies inside it, and start:

```bash
rsync -a dist/ prod:/srv/app/           # one directory
ssh prod 'cd /srv/app && npm ci --omit=dev && stator start'
```

`stator start` serves a built directory in place when it finds the manifest beside `routes/`, so nothing needs to be nested under a source tree. Point `--root` at the artifact, or run it from inside.

Config comes from the artifact and nowhere else. There is no fall back to your source tree, deliberately: a config read from outside would make the same build behave one way from a repo checkout and another from a copied `dist/`, and a deploy that shipped only `dist/` would find no config and start on in-memory persistence without saying so. It is also how you get two live copies of one module — a root config importing `./lib/db.ts` while your machines import `dist/lib/db.ts` means two connections and two caches of the same code. If the build recorded a config that isn't in the artifact, `stator start` refuses rather than guessing.

### Dependencies

`node_modules` is never copied into `dist/`. It would bake the build machine's platform into the artifact — `sharp` resolves to `@img/sharp-darwin-arm64` on a Mac and `@img/sharp-linux-x64` in a container, so a copied tree ships a binary that cannot load. You install on the target instead, and the build's job is to make that install *reproducible*.

Which means the lockfile matters more than the manifest. Resolving dependencies at deploy time is how a deploy picks up a transitive version nobody tested, so:

- **Your app has its own lockfile** (the usual case): `package.json` and the lockfile are copied verbatim (except that an `imports` path naming a `.stator` file is renamed to its compiled `.stator.ts`), and the build tells you the frozen install to run — `npm ci --omit=dev`, `pnpm install --frozen-lockfile --prod`, whichever matches. The target installs exactly what you locked. Never `npm install`.
- **Your app is a workspace member**, with the lockfile at the monorepo root and `workspace:*` specifiers no registry can install: neither file can travel, so the build generates a `package.json` pinning every dependency your code reached to the version that was actually installed. Direct dependencies are exact; **transitives are not locked**. The build says so. For full reproducibility, resolve at build time instead — `pnpm deploy --prod`, or build inside your image.

Only dependencies your code actually reaches are declared, and a type-only import is not one of them — so a runtime import that lives in `devDependencies` will not be installed on the target. Worth knowing before it bites: with `--omit=dev`, the distinction is real.

## What gets copied

`dist/` holds what your app reaches, worked out from the code rather than from a list of directory names. One pass walks the module graph from the entry points the framework itself loads — every file under `routes/`, `machines/` and `flows/`, plus a root-level `middleware.ts`, `boot.ts` and `stator.config.ts` — and everything reached from there comes along. `templates/` and `lib/` are copied because your routes import them, not because of what they're called, so renaming or adding a directory needs no configuration. `static/` always comes too, since the framework serves it by path.

Resolution is the bundler's own, so a tsconfig `paths` alias, an extensionless specifier or an `index.ts` behaves exactly as it does at runtime, and a `.stator` file's frontmatter imports are followed like any other import. A `#` subpath import from the `imports` field of your `package.json` is followed too, and `dist/package.json` carries the same `imports`, so `import Card from '#components/card.stator'` works under `stator start` as it does in dev. An alias whose target names a package (`"#ui/*": "@acme/ui/*"`) keeps its `.stator` specifier, which is the package's own export key, and a nested `package.json` with its own `imports` is copied with its directory and resolves the files under it, as Node does. One the built app could not resolve (no matching key, or no `package.json` at the app root) fails the build with its file and line. Copying is per top-level directory, which is what lets a data file that nothing imports — a JSON fixture read with `readFile`, a template beside the module that reads it — ride along with its neighbours. A root-level file opened through `new URL('../app.db', import.meta.url)` is copied too.

The build prints what it decided, so nothing is a surprise:

```
stator build: 8 components → /srv/app/dist · 4 machines hashed in 4 ms
  copied: flows, lib, machines, routes, static, templates · graph walked in 42 ms
  not copied: design, scripts — nothing in the app imports or opens them
```

A directory nothing reaches stays out. That is usually right — a `design/` folder of notes, a `scripts/` folder of maintenance tasks, an uploads directory your server writes at runtime — and it means runtime data never gets duplicated into a build artifact. If a directory *is* read at runtime through a path your code builds at runtime, name it:

```ts
export default defineConfig({
  build: { include: ['locales', 'data/seeds'] },
})
```

### Dynamic imports

A dynamic import is followed when the build can see where it goes:

```ts
await import('./reports/monthly.ts')        // string literal — followed
await import(`./locales/${lang}.ts`)        // fixed prefix — every match is included
await import(modulePath)                    // opaque — the build cannot know
```

The third form fails the build, naming the file and line. Nothing else can safely happen: the build has no way to know what that call loads, so a `dist/` built around it would be missing a module that only some request reaches — a production 500 rather than a build error. Make the specifier analysable, list what it reaches in `build.include`, or accept the risk with `build: { untracedImports: 'warn' }`.

### A custom production entry (advanced)

Most apps never need this — `stator start` is the entry point. If you must hand-wire the server (an unusual host, an embedded runtime), the pieces are exported: `buildApp` and `loadProductionHead` from `@statorjs/stator/build`, and `createApp` from `@statorjs/stator/server`.

```ts
import { loadProductionHead } from '@statorjs/stator/build'
import { createApp } from '@statorjs/stator/server'

const { headExtras, buildId } = await loadProductionHead(dist)
const app = await createApp({
  machinesDir: resolve(dist, 'machines'),
  routesDir: resolve(dist, 'routes'),
  staticDir: resolve(dist, 'static'),
  headExtras,
  buildId,
})
await app.listen(port)
```

[Flows](/guides/flows/) are found in the `flows/` directory beside `machinesDir`. Under `NODE_ENV=production`, `createApp` throws when no secret is set, as `stator start` does.

## One-off scripts

A seed, a backfill or a migration is a TypeScript file that imports your app's code, and it runs under the same loader `stator start` uses. Pass it to Node with `--import`; no `tsx` or other runner is needed:

```ts
// scripts/seed.ts
import { db } from '../lib/db.ts'

await db.insert('products', [{ sku: 'mug', price: 1200 }])
console.log('seeded')
```

```bash
node --import @statorjs/stator/register scripts/seed.ts
```

The loader compiles TypeScript wherever it lives, including Stator itself and packages built on it inside `node_modules`, which plain Node refuses to strip.

It is only the loader. The script doesn't go through the CLI, so nothing loads `.env`, sets `NODE_ENV`, or applies your `stator.config.ts`. Give it the environment with Node's own flags, listing `.env.local` last so it wins over `.env`. A real environment variable still wins over both:

```bash
node --env-file=.env --env-file-if-exists=.env.local \
  --import @statorjs/stator/register scripts/seed.ts
```

To run a script on the deployed machine, it has to be in the artifact. Nothing imports `scripts/`, so the build [leaves it out](#what-gets-copied) unless you list it:

```ts
export default defineConfig({
  build: { include: ['scripts'] },
})
```

## Deploy checklist

- **Always-on, single instance.** SSE connections need the process running — disable scale-to-zero, and don't scale out (fan-out and shared machines are in-process; multi-replica is deferred).
- **Terminate TLS in front of the app.** Stator serves HTTP/1.1, where browsers allow roughly 6 connections per origin *across every tab in the profile* — enough live tabs and further requests to that origin queue. Any TLS-terminating proxy (Fly, Traefik, nginx, Cloudflare) makes the browser hop HTTP/2, where the live channels multiplex over one connection. Live pages also [release their channel](/guides/realtime-sse/) while their tab is hidden, which is what keeps the HTTP/1.1 case workable.
- **Purge the CDN on deploy, if you cache pages.** A deploy [reloads open live tabs](/guides/realtime-sse/) onto the new build. With a purge the cutover is immediate. Without one, a tab whose reload is answered from the cache with the old page shows `data-stator-connection="stale"` and retries until the cached copy expires, which is within the page's `s-maxage` (60 seconds by default).
- **Set a request body limit, and the proxy's to match.** `requests.maxBodyBytes` in `stator.config.ts` caps every request body outside `/__events`, and upload routes set their own `maxBodyBytes` (see [body size](/guides/api-routes/#body-size)). With neither set, a body over 1 MiB is refused. A proxy in front applies its own limit first, so keep it at or above the largest one your app sets.
- **Leave `/__events` error bodies alone at the proxy.** A guard's refusal arrives as a 422 whose JSON body carries the reason, and the 400, 403 and 413 bodies carry the server's sentence. A proxy that replaces 4xx bodies with its own error page (`proxy_intercept_errors` in nginx, a platform's custom error pages) turns a refusal into a failed request the client cannot read. Exempt `/__events` from it.
- **`STATOR_SECRET`**, which the app does not start in production without. `stator start` throws at boot and names the fix: set `STATOR_SECRET` where the app runs, or `secret` in `stator.config.ts`. Stator signs every session id it issues with it and takes back only an id whose signature verifies, so a client cannot make up a session id. [Signed cookies](/recipes/sealed-state/) use the same secret. Use a long random string (`stator secret` prints one, as does `openssl rand -base64 32`) and keep it out of source: a platform secret in production, `.env.local` on your machine. `stator build` says so when none is set where it builds, and `stator start` on your own machine fails the same way production would, which is the place to find out. The dev server needs none: it makes a secret of its own and keeps it in `.stator/dev-secret`. Changing the secret ends every session.
- **`REDIS_URL`** for session state that survives deploys (`RedisStore`, optionally wrapped in `CachedStore`), and `RedisSharedStore` if you use [persisted shared machines](/guides/shared-machines/). Wire it in `stator.config.ts`'s `persistence`.
- **`NODE_ENV`** — `stator start` sets `production` when nothing else has, which means JSON logs, the persistence warnings and the `Secure` cookie flag. A value your platform sets wins, and `stator start` says so at startup if it isn't `production`. `STATOR_SECURE_COOKIE=1|0` overrides the cookie flag either way, for example `0` for a plain-HTTP staging host.
- **Know who else is on your domain.** The session cookie is `SameSite=Lax`, and the cross-site guard admits any origin on the same registrable domain. That is right when you own every subdomain. If another party controls one (user-generated content hosts, customer subdomains, a subdomain you no longer run), set `sessions.cookie.sameSite: 'Strict'` and list the origins you trust in `trustedOrigins` — see [the strict posture](/guides/middleware/#strict-posture--samesitestrict).
- **`SESSION_TTL_SECONDS`** — per-session idle expiry, default 24h.
- **`STATOR_SSE_WRITE_TIMEOUT_MS`** — how long one write to one live page may take before that connection is dropped, default 5000. A half-open socket (a sleeping laptop, a dropped NAT mapping) never settles its writes once its buffer is full, and a dropped connection costs a reconnect and a resync, which is cheap.
- **`STATOR_SSE_QUEUE_MAX_BYTES`** — how much a live page may have waiting behind its in-flight write before that connection is dropped, default 1048576. Only what is waiting counts, so a single large write never trips it.
- **`STATOR_SHUTDOWN_TIMEOUT_MS`** — how long a stop waits for in-flight requests, default 5000. Live connections are hung up immediately rather than waited on, so a `SIGTERM` exits in milliseconds instead of stalling until your platform's kill grace expires — see [stopping](/reference/cli/#stopping).

These read from `process.env`, and Stator loads `.env` files into it at startup — `.env` for committed defaults, `.env.local` for machine-local secrets (gitignored). Precedence is **real environment → `.env.local` → `.env`**, so a value your host injects (a platform secret, a container env var) always wins over a file. In production, prefer real platform secrets for anything sensitive; `.env` is the convenience for local and simple deploys.

The repo's `apps/store` (the live demo) carries a working Fly.io + Upstash setup (`fly.toml`, `Dockerfile`): `fly launch --no-deploy --copy-config`, set `REDIS_URL` as a secret, `fly deploy`.
