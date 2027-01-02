<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" alt="Stator logo: a stator ring with inward poles around a rotor" width="56" height="56">
</picture>

# stator

> A server-canonical web framework where business logic lives in composable state machines that have no awareness of the UI, and the UI is a thin renderer binding machine outputs to DOM positions.

State lives in typed state machines on the server, and events are the only way it changes. Templates read machines. Each interaction POSTs an event, the machine transitions, and the framework diffs the affected bindings into a small JSON patch list. There is no client-side app state by default. Where the UI needs to respond instantly, a `.stator` file becomes an **island** (a client component): the same machine engine running in the browser as a custom element.

```
---
import Cart from '../machines/cart.ts'

const [cart] = Stator.machines([Cart])
---

<p>Items: {read(cart, (c) => c.itemCount)}</p>
<button on:click={() => cart.send({ type: 'ADD', productId: 'p1' })}>Add</button>
```

The docs are at [docs.statorjs.dev](https://docs.statorjs.dev), and a live demo is at [demo.statorjs.dev](https://demo.statorjs.dev).

## Quickstart

```bash
pnpm create stator my-app
```

It asks which template to start from (`minimal`, `todomvc`, `desksmith`, `live-poll`, `with-auth`, `weather` or `registration`), fetches it, and offers to install dependencies and start a git repository. Stator needs Node 24 or newer. Then run `pnpm dev` in the new directory. See [`packages/create-stator`](./packages/create-stator) for the flags.

## What's here

- **Typed state machines**: flat state graphs with typed events, guards, actions, selectors and async effects. Each event has a schema, checked when it arrives. The same engine runs on the server and in the browser.
- **`.stator` single-file components**: TypeScript frontmatter, a JSX-flavored template, scoped `<style>` and an optional client `<script>`.
- **Slot-level rendering**: `read(machine, selector)` binds a DOM position to state, and a change comes back as a patch for that position. Live lists patch row by row.
- **Session and shared machines**: a session machine is one visitor's own. A shared machine is one for everybody, or one per key, and is closed to browsers until its `access` rule says who may reach it.
- **Flows**: a machine reads others through read-only `peers`, and a flow says what one machine's fact sends to another.
- **Keyed collections**: named, in-memory sets of records that server code writes and pages and machines read.
- **Live routes**: opt-in SSE pushes patches to every connected page that reads a changed machine, across sessions.
- **Islands**: a whole-file custom element whose machine runs in the browser. The build keeps server code out of the bundle, and no file is marked client or server.
- **Routing**: file-based pages, command routes that dispatch, and data routes that serve JSON, XML or text with ETags.
- **Images and component libraries**: an image endpoint with `<Image>` and `<Picture>`, and published packages of compiled `.stator` components.
- **Persistence**: session machines go through a `Store` adapter (in-memory by default, Redis in the box), and shared machines opt in.
- **Toolchain**: the `stator` CLI (`dev`, `build`, `start`, `check`, `test`), a native dev server with an inspector, a production build that serves with no bundler, and a language server with a VSCode extension in [`editors/vscode`](./editors/vscode).

The wire protocol is documented in [`WIRE.md`](./WIRE.md).

## Documentation

- [What is Stator?](https://docs.statorjs.dev/introduction/what-is-stator/) and [Why Stator](https://docs.statorjs.dev/introduction/why-stator/)
- [Quick start](https://docs.statorjs.dev/introduction/quick-start/) and the [tutorial](https://docs.statorjs.dev/tutorial/01-setup/)
- [The mental model](https://docs.statorjs.dev/introduction/mental-model/)
- [Production](https://docs.statorjs.dev/guides/production/), for deploying an app

The docs source is in [`apps/docs`](./apps/docs). Run it with `pnpm --filter docs dev`. Design rationale and per-feature specs live in [`.chisel/specs/`](./.chisel/specs/), managed via the [Chisel](https://chisel.build) CLI.

## Known limitations

Stator runs on a single replica, has no offline mode and no optimistic updates, and its machines are flat. Machine state is working state, and durable facts belong in your own database. **Guards are what make an app secure**: a shared machine is closed until its `access` rule says who may reach it, and who may send an event is the machine's guard to say, never the event's payload. The full list, with the reasoning, is in [Why Stator](https://docs.statorjs.dev/introduction/why-stator/#when-not-to-yet).

## Roadmap

Where this is going, and why each item is there, is in [ROADMAP.md](ROADMAP.md).

## Working on Stator itself

```bash
pnpm install
pnpm --filter stator-example-desksmith dev
# open http://localhost:3000
```

You'll see Desksmith, a small shop. Click "Add to cart" and the header cart counter updates by slot patch, with no page reload. The theme toggle in the header is an island, and `/admin` in another tab is a live dashboard of every visitor's cart over SSE.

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
examples/rooms           # a link you share: a machine per room, who is here, one vote each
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

## Scripts

| from repo root   | what it does                                       |
|------------------|----------------------------------------------------|
| `pnpm install`   | install workspace deps                             |
| `pnpm --filter stator-example-desksmith dev` | run an example with the dev server |
| `pnpm test`      | full test suite (Redis tests skip without a server)|
| `pnpm test:redis`| only the Redis integration tests (localhost default)|
| `pnpm typecheck` | `tsc --noEmit` across the workspace                |
| `pnpm lint`      | Biome (lint + format check)                        |

## Deploy

The reference app in [`apps/store`](./apps/store) deploys on Fly.io with Upstash Redis for session storage. Its steps are in [`apps/store/DEPLOY.md`](./apps/store/DEPLOY.md), and the [Production guide](https://docs.statorjs.dev/guides/production/) covers the build, the secret and the environment.

## License

MIT. See [LICENSE](./LICENSE).
