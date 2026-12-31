---
title: "stator CLI"
description: "The stator command: dev, build, start, check and test, and the flags they share."
sidebar:
  order: 2
---

The `stator` CLI is the entry point for a Stator app. A [`create-stator`](/introduction/installation/) project wires these as `package.json` scripts:

```json title="package.json"
{
  "scripts": {
    "dev": "stator dev",
    "build": "stator build",
    "start": "stator start",
    "check": "stator check",
    "test": "stator test"
  }
}
```

Every command finds `machines/`, `flows/`, `routes/`, `templates/` and `static/` by convention and reads an optional [`stator.config.ts`](/reference/config/).

## Commands

- **`stator dev`** runs the development server: live reload, the wire inspector, compile-error overlays and `.stator` compilation on import. Your app runs natively from its source tree, the same way `stator start` runs a build, with no bundler in the server path. It serves on `port` (default 3000) and shifts up if that port is taken. It needs no secret set. It makes one the first time and keeps it in `.stator/dev-secret`, which is not committed, so a session outlives a restart.
- **`stator build`** compiles the app to `dist/`: plain TypeScript, island assets bundled with esbuild, and a manifest. It runs `stator check` first, so a broken server import or a bad prop fails the build instead of shipping. When it has a previous manifest to compare against, it prints which machines' sessions the build resets on deploy, and it says when it has none. `--previous <path>` names the last deployed `stator-manifest.json` for a pipeline that builds from a fresh checkout (see [Dev and build](/reference/dev-and-build/#buildapp)).
- **`stator start`** serves a built `dist/` in production. It reads the same `stator.config.ts` as `dev`, and no bundler or compiler runs in the process. It does not start without a secret: set `STATOR_SECRET` where the app runs, or `secret` in `stator.config.ts`. `stator build` prints a note when none is set where it builds.
- **`stator check [dir]`** typechecks the whole stack. It is the single gate for whether your app is sound, and it ends in a pass or a fail. It runs four steps:
  - It regenerates the per-component `.stator.d.ts` declarations and the virtual TSX the editor checks.
  - It compiles every `.stator` file with the real compiler. This is the same call `dev` makes on import and the editor makes per edit, so a template the dev server would reject fails here too.
  - It checks the contract stamp of every library component the routes reach.
  - It runs `tsc` over the nearest `tsconfig.json`.

  An island is checked three ways:
  - Its `<script>`.
  - The compiled client module with the wiring the compiler generates for its template, so `on:click={save}` fails when `save` can't take the event.
  - Its template as the server shell it is, against the fence's bindings and the element class's members, so a misspelled `use()` field or a `read()` fallback of the wrong type fails. The shell's `props` are open there, since an island declares only its attrs.

  Errors in generated code are reported at the `.stator` line they came from.

  Two things are warnings, and warnings never fail the check:
  - Every use of Stator API marked `@deprecated` in your own files is listed with its file, line and the replacement.
  - A `read()` whose selector reaches a machine or a collection the read was not given, in the selector itself or in a function of yours that it calls. The read runs again only when its own sources change, so the page would keep the other's old value.

  `dir` narrows the `.stator` files checked, for a component library: `stator check src`. The generated files land under the root's `.stator/` either way. The contract check walks `<dir>/routes` when it exists (`--routes <dir>` overrides it) and is skipped with a note when it doesn't.

  Beyond types, it refuses three mistakes it reads from the source:
  - **A machine's value that reaches markup outside a `read`.** `{cart.total}`, a name the frontmatter set from a machine, and a frontmatter function that reaches one are each rendered once, so the page would keep the value when the machine changes. Write a `read`, or [`once`](/reference/template/#once) for a value rendered once on purpose.
  - **Flows that set one another off without end.** A chain of [flows](/guides/flows/) that leads back to where it began is an error that names each flow in it. A chain with a `when` on one of its flows or transitions is left alone.
  - **An event a flow or an `after` timer sends to a shared machine that a browser may send too.** A browser the machine's `access` rule lets in could send the same event and be taken for the server. Mark the event [`serverOnly`](/reference/machine/#declaring-events). A shared machine with no `access` rule, and a session machine, are not held to this.

  The last two are read from what is written plainly, a `to(Machine, { type })` with a literal type, so a flow or a timer written in a way the check cannot follow is not covered. The check is a net and not the guard. The guard is still yours to write.
- **`stator test`** runs every `*.test.ts` and `*.spec.ts` in the app with Node's built-in test runner (`node --test`). Stator's TypeScript loader is registered, so packages built on Stator load from `node_modules`, however deep. Each file runs in its own process. A file with a `// @env happy-dom` line gets browser globals (with happy-dom as a dev dependency). Framework logging defaults to `silent`, and exporting `LOG_LEVEL` brings logs back while debugging. Arguments pass through: file paths to run only those, or Node's flags (`--watch`, `--test-name-pattern=saves`). Write a flag's value with `=`, since a value given as a separate word is read as a file to run. See [Testing](/guides/testing/#running-the-suite).
- **`stator build:lib [dir]`** compiles a component library for publishing. Every `.stator` under `dir` (default `src`) compiles to its sibling `.stator.ts` and `.css`, and one stylesheet is aggregated for the package's `./components.css` export from the directory's `index.ts` barrel. It runs `stator check dir` first, so a component with a type error is never compiled for publishing. Wire it into `prepublishOnly`. See [Component libraries](/guides/component-libraries/).
- **`stator secret`** prints a new secret, for `STATOR_SECRET` where the app is deployed or `.env.local` on your machine. It writes no file. An app [does not start in production](/guides/production/) without a secret.

## Flags

- **`--root <dir>`** is the app root. Default: the current directory.
- **`--port <n>`** is the listen port for `dev`/`start`. Precedence: `--port` > `$PORT` > `stator.config.ts` `port` > 3000.
- **`--host <addr>`** is the bind address for `dev`/`start`, over `stator.config.ts` `host`. `stator dev` binds `127.0.0.1` by default, since it serves the inspector. `--host 0.0.0.0` makes it reachable from a phone on your network. `stator start` binds every interface by default.
- **`--previous <path>`** (`build`) is the last deployed `stator-manifest.json`, used to report which machines' sessions this build resets. Default: the one in `dist/`.
- **`--routes <dir>`** (`check`, `build:lib`) is where the contract check walks routes from. Default: `<dir>/routes`, or the root's `routes/`.
- **`-h`, `--help`** prints usage.

## `NODE_ENV`

Each command sets `NODE_ENV` when nothing else has: `development` for `dev`, `test` for `test`, and `production` for `build`, `build:lib` and `start`. `check` leaves it unset. A value from the shell, your platform or a `.env` file always wins. Stator reads it for log format and level, the `Secure` session-cookie flag and the persistence warnings, and your app's own code sees the same value.

## Stopping

`SIGINT` (Ctrl+C) and `SIGTERM` (a deploy rollover, `systemctl stop`, a container stop) drain the server and exit `0`. A signal is a normal stop, not a failure. The drain runs in order:

1. Stop accepting connections.
2. Run the [`boot.ts`](/recipes/startup-and-background-work/) teardown, so no source can raise another event.
3. Hang up every [live connection](/guides/realtime-sse/).
4. Wait for in-flight requests.

Live connections are hung up, not waited for. An SSE response is one request that lasts as long as the page is open, so waiting for every connection to end would mean waiting forever. Dropping a live channel is cheap: the browser reconnects and re-syncs from the server's baseline, or reloads if it comes back to a newer build.

`STATOR_SHUTDOWN_TIMEOUT_MS` bounds the wait for in-flight requests and defaults to `5000`. When it expires, the remaining sockets are destroyed and the process exits anyway, with a warning that names the deadline. Keep it under your platform's own kill grace (`docker stop` allows 10s, and Kubernetes' `terminationGracePeriodSeconds` and systemd's `TimeoutStopSec` are usually longer). A second signal exits immediately without draining.

For a hand-wired entry (an unusual host, an embedded runtime), the functions under the CLI are exported: `createApp`, `createDevApp` and `buildApp`. See [server](/reference/server/) and [dev & build](/reference/dev-and-build/).
