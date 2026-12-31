<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" alt="Stator logo: a stator ring with inward poles around a rotor" width="56" height="56">
</picture>

# stator

> A server-canonical web framework where business logic lives in composable state machines that have no awareness of the UI, and the UI is a thin renderer binding machine outputs to DOM positions.

The server is authoritative, and state has three homes. Machines hold the state the app decides (a cart, a form draft, a workflow's phase), and events are the only way it changes. Keyed collections hold records the app is told about and cannot refuse (a forecast, a device's status). Durable facts live in your own database. Templates read machines and collections. Each interaction POSTs an event, the machine transitions, and the framework diffs the affected bindings into a small JSON patch list. There is no client-side app state by default. Where the UI needs to respond instantly, a `.stator` file becomes a **client island**: the same machine engine running in the browser as a custom element.

Design rationale and per-feature specs live in [`.chisel/specs/`](./.chisel/specs/) (shipped + draft), managed via the [Chisel](https://chisel.build) CLI. Developer docs (tutorial, concepts, guides) live in [`apps/docs`](./apps/docs). Run them with `pnpm --filter docs dev`.

## Quickstart

```bash
pnpm create stator my-app
```

It asks which template to start from (`minimal`, `todomvc`, `desksmith`, `live-poll`, `with-auth`, `weather` or `registration`), fetches it, and offers to install dependencies and start a git repository. Stator needs Node 24 or newer. Then run `pnpm dev` in the new directory. See [`packages/create-stator`](./packages/create-stator) for the flags.

### Working on Stator itself

```bash
pnpm install
pnpm --filter stator-example-desksmith dev
# open http://localhost:3000
```

You'll see Desksmith, a small shop. Click "Add to cart" and the header cart counter and button label update via slot patches, with no page reload. `/cart` changes quantities, `/checkout` walks a guarded 3-state flow, and the theme toggle in the header is a client island (client-only state, zero server round-trips). Open `/admin` in another tab for a live cross-session dashboard, where every visitor's cart appears in real time over SSE.

## Authoring model

A **`.stator` single-file component** is TS frontmatter + a JSX-flavored template (+ optional scoped `<style>`):

```
---
import Cart from '../machines/cart.ts'

const [cart] = Stator.machines([Cart])
---

<p>Items: {read(cart, (c) => c.itemCount)}</p>
<button on:click={() => cart.send({ type: 'ADD', productId: 'p1' })}>Add</button>
```

A **machine** is a typed, flat state graph:

```ts
import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'

const CartEvents = events({
  ADD: v.object({ productId: v.string() }),   // a schema per event, checked when it arrives
  CHECKOUT: null,                             // no payload
  CHARGE_OK: serverOnly<{ receipt: string }>(),   // raised by the effect, never by a browser
  CHARGE_FAILED: serverOnly<{ reason: string }>(),
})
type CartEvents = typeof CartEvents

export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',           // or 'shared' — one for everybody, or one per key
  events: CartEvents,             // the event union is inferred; send() is checked
  context: { items: [] as Item[] },
  initial: 'idle',
  states: {
    idle: {
      on: {
        ADD: (ctx, ev) => { ctx.items.push(/* … */) },   // mutate a draft; engine commits
        CHECKOUT: {
          to: 'checking-out',
          when: (ctx) => ctx.items.length > 0,           // guard
          effect: async (ctx, ev, meta): Promise<CartEvents | null> => {
            // async I/O runs AFTER commit, never under the session lock;
            // the returned event dispatches through the normal path
            const res = await charge(ctx, meta.effectId /* idempotency key */)
            return res.ok
              ? { type: 'CHARGE_OK', receipt: res.receipt }
              : { type: 'CHARGE_FAILED', reason: res.reason }
          },
        },
      },
    },
  },
  selectors: { itemCount: (ctx) => ctx.items.length },
})
```

A **client island** is a whole-file custom element. The file kind is structural (an exported `StatorElement` subclass whose name kebab-matches the root tag), not a pragma:

```
<theme-toggle>
  <button on:click={toggle}>{read(theme, (t) => t.label)}</button>
</theme-toggle>

<script>
  const Theme = machine(
    { mode: 'light' },                                  // context: just data
    {
      on: { TOGGLE: (s) => { s.mode = s.mode === 'light' ? 'dark' : 'light' } },
      select: { label: (s) => (s.mode === 'dark' ? 'Dark' : 'Light') },
    },
  )
  export class ThemeToggle extends StatorElement {
    theme = use(Theme)
    toggle() { this.theme.send('TOGGLE') }
  }
</script>
```

A machine an island only dispatches to collapses to an identity stub (`{ name }`) in its bundle: `dispatch(Cart, event)` crosses the wire, and the machine's body never does. A machine the island passes to `use()` runs in the browser instead. The build reads which from the script, and no file is marked client or server.

## What's here

- **Custom isomorphic engine**: flat typed state graphs (`to`/`when`/`do`/`emit`/`effect`), mutation-syntax actions over `structuredClone` drafts, declared emits, snapshot persistence. It runs identically on the server and in the browser, and it is a few KB, not a statechart library.
- **Engine effects**: async I/O declared on transitions, host-scheduled after commit. The session lock is never held during I/O. Completions re-enter the normal event path and reach live pages over SSE. At-most-once and non-durable: a crash mid-effect loses it. Durable, retried effects are deferred work.
- **`.stator` compiler + native dev server**: SFCs compile to server render modules (and client modules for islands) on import, with scoped CSS. A live-reload dev loop runs your app from its source tree exactly as production runs a build, with compile-error overlays (code frames included) and an auto-injected inspector toolbar.
- **Production build**: `buildApp` compiles to a `dist/` of plain TS served with no Vite, bundles islands to hashed assets with a route→island manifest, and `loadProductionHead` injects the right script tags per route.
- **Event payload schemas**: `events({ ADD: v.object({ … }), RESET: null })` declares a machine's events as a map of Standard Schema validators (Valibot, Zod, ArkType). The event union is inferred from the map, and every event that arrives from outside is checked against its schema before any guard runs.
- **Keyed collections**: `collection<V>({ name })` on the `collection` subpath is a named, in-memory set of records that server code writes and pages and machines read: the home for state the app is told about. `read(collection.entry(key), …)` patches when that key changes, `each(collection, …)` renders a row per member, and a machine reads one through `peers`, while a flow hears its `changed`.
- **Keyed `each`**: `each(read(cart, (c) => c.lines), (line) => …, { key: (l) => l.id })` emits per-item insert/remove/move patches from a server-side diff, and rows keep identity (focus, transitions) across reorders. The row is an entry, and `read(line, …)` or `read:text={line.name}` makes a row field live, text or attribute, patching in place without re-rendering the row. A plain array is rendered once with `map`.
- **Shared machines**: `lifecycle: 'shared'` is one instance for every session, closed to browsers until its `access` rule says who may reach it. With a `key` it has an instance per key, named `Machine.at(key)`, filled by `load` and let go when nobody needs it.
- **Flows**: what happens between machines is a `defineFlow({ from, event, send })` in `flows/`: it hears a fact a machine emits and says what to send, with `to(Machine, event)` or `to(Machine.at(key), event)`. Machines read each other through read-only `peers` and never send to one another. `Sessions` and a keyed collection are sources too, and a flow ends sessions with `endSession` / `endSessions`.
- **Wire protocol**: documented in [`WIRE.md`](./WIRE.md), and defined in a single shared module both sides typecheck against.
- **SSE live routes**: `live: true` opens a per-connection stream, and every state change fans out patches to connections whose route reads a touched machine, across sessions. `app.dispatch` pushes server-originated updates (webhooks, cron) through the same path.
- **Data GET routes**: `defineDataRoute` serves JSON/XML/text computed from the machines a route reads: dispatch-free by construction, content type from the URL's extension (`rss.xml.ts` → `/rss.xml`, `[id].json.ts` → `/:id.json`), strong ETags with bodyless 304s for polling consumers.
- **Images**: `images: { dir }` in `stator.config.ts` mounts an image endpoint over a directory: the URL's extension picks the delivery format, widths and crop aspect ratios come from allowlists, and variants cache on disk with content-hash ETags behind a swappable `ImageTransformer` (sharp by default). `<Image>`/`<Picture>`/`getImage()` on the `components` subpath render CLS-safe markup with `srcset` and art direction.
- **Component libraries**: a published package can ship compiled `.stator` components with their own scoped CSS. A consuming app picks the styles up per route, only for the components it renders, in dev and in the production build alike.
- **Persistence**: session machines go through a `Store` adapter (`InMemoryStore` default, `RedisStore` + write-through `CachedStore` in-box), and shared machines opt in with `persist: true` through a `SharedStore` (`RedisSharedStore` in-box).
- **Typed dispatch**: machines are addressed by imported def, events check against the machine's declared union, on both server and client.
- **Editor tooling**: a Volar-based language server + VSCode extension (syntax highlighting, TS/CSS intelligence across regions) in [`editors/vscode`](./editors/vscode).

## Layout

```
packages/stator/         # the framework (@statorjs/stator)
  src/
    engine/              # defineMachine, events, createActor — isomorphic core
    collection/          # keyed collections
    server/              # routing, HTTP, SSE, stores, effects, dispatch, images
    template/            # html`...`, read, each, when/match, directives
    compiler/            # .stator → server module + client module
    build/               # production build + head injection
    client/              # page runtime + island runtime (StatorElement)
    components/          # <Image>, <Picture>, JsonLd
    cli/                 # the stator CLI (dev, build, start, check, test, secret)
    wire/                # the patch/directive protocol, shared by both sides
packages/create-stator   # `pnpm create stator` scaffolder
packages/language-server # Volar-based .stator language server
editors/vscode           # VSCode extension (grammar + LSP client)
examples/minimal         # one machine, one page
examples/todomvc         # server-owned todos
examples/desksmith       # the tutorial's companion app (cart/checkout, all .stator)
examples/live-poll       # shared-machine state + cross-session SSE
examples/with-auth       # accounts, guarded login, roles, session rotation
examples/weather         # live forecasts over SSE, a canvas island
examples/registration    # the forms pattern
examples/guestbook       # one shared page, signed with a plain form post
examples/indie-blog      # a content site: posts, feeds, webmentions, SQLite
examples/stockroom       # an editable inventory admin with per-row saves
examples/backoffice      # customer admin on Postgres: search, sort, pages, guarded writes
apps/store               # Plimsoll, the reference storefront behind the public demo
apps/landing             # the project landing page
apps/docs                # developer docs (Astro Starlight)
```

## Roadmap

Where this is going, and why each item is there, is in [ROADMAP.md](ROADMAP.md): upcoming example starters, docs recipes, and the primitives our own apps showed were missing.

## Known limitations

The full list, with the reasoning, is in [Why Stator](./apps/docs/src/content/docs/introduction/why-stator.md#when-not-to-yet). In short:

- **Single replica.** SSE fan-out, shared machines and keyed collections are in-process. Horizontal scaling over a Redis backplane is designed and not shipped.
- **Flat machines.** No nested, parallel or history states and no `invoke`.
- **Effects are at-most-once.** A crash between commit and completion loses the effect and the machine stays in its pending state. Durable effects are deferred work.
- **No optimistic updates.** A server-state event is a round trip. State that must be instant belongs in a client island.
- **Frontmatter, guards and selectors are synchronous.** A page cannot `await` a query in frontmatter. Read through a synchronous storage API, `defer()` an async region, or load through a machine's entry effect.
- **Templates must parse as TSX.** This is a permanent design constraint, and it is what keeps the compiler and language server small. There is no modifier syntax (`on:click.prevent`).
- **Frontmatter is plain TypeScript, not TSX.** No JSX in the fence. Conditional markup lives in the template (`when()`/`match()`), and a not-found page cascades to `routes/404.stator`.
- **A shared machine is closed until it says who may reach it.** Its `access` rule decides which sessions read it and send to it, and with none no browser does. An event only server code should send is marked `serverOnly`. Guards are what make an app secure: who may send an event is the machine's guard to say, from `sender()` and never from the event's payload.
- **A flow reaches a session machine only in the session the fact came from.** Delivering an event to another session's machines is deferred work.
- **Machine state is working state.** Sessions never outlive the code that made them: a change to a machine's code resets its sessions the next time they are loaded, in dev and prod alike. Durable facts belong in your own store, written by effects and reloaded on entry.

## Scripts

| from repo root   | what it does                                       |
|------------------|----------------------------------------------------|
| `pnpm install`   | install workspace deps                             |
| `pnpm --filter stator-example-desksmith dev` | run an example with the dev server |
| `pnpm test`      | full test suite (Redis tests skip without a server)|
| `pnpm test:redis`| only the Redis integration tests (localhost default)|
| `pnpm typecheck` | `tsc --noEmit` across the workspace                |
| `pnpm lint`      | Biome (lint + format check)                        |

## Deploy (Fly.io + Upstash Redis)

The reference app in [`apps/store`](./apps/store) deploys on Fly.io with Upstash Redis for session storage. It runs on a single small machine that is always on, because SSE connections need the process running.

```bash
fly launch --no-deploy --copy-config        # adopts fly.toml; pick app name
fly secrets set REDIS_URL='rediss://default:<pw>@<host>:6379'
fly secrets set STATOR_SECRET='<what `stator secret` prints>'
fly deploy
```

Environment variables:

| | |
|---|---|
| `STATOR_SECRET` | Required in production. Signs the session cookie, and the app does not start without it. `stator secret` prints a new one. |
| `REDIS_URL` | Upstash / Fly Redis connection string. `rediss://` for TLS. |
| `PORT` | Listen port. Defaults to `3000`. Fly sets this automatically. |
| `NODE_ENV` | `production` enables the Secure cookie flag. |
| `LOG_LEVEL` | `silent` / `debug` / `info` (default) / `warn` / `error`. `stator test` defaults it to `silent`. |
| `SESSION_TTL_SECONDS` | Per-session idle TTL. Defaults to `86400` (24h). |
| `STATOR_SECURE_COOKIE` | `1` / `0`. Overrides `NODE_ENV` cookie behavior. |
| `STATOR_SHUTDOWN_TIMEOUT_MS` | Drain deadline for in-flight requests on SIGTERM/SIGINT. Defaults to `5000`. |

The demo's `/admin` route is intentionally open. It exists to demonstrate cross-session SSE, and no PII is collected anywhere (product ids and quantities only).

## License

MIT. See [LICENSE](./LICENSE).
