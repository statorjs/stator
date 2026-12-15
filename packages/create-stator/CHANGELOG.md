# create-stator

## 1.7.1

### Patch Changes

- `pnpm create stator` no longer prints Node's `DEP0190` deprecation warning while it installs dependencies. ([#334](https://github.com/statorjs/stator/pull/334))

## 1.7.0

### Minor Changes

- Starters declare their events with `events()`, which needs Stator 3.2. Every starter but `minimal` has an event with a payload, so each lists `valibot` in its dependencies; a schema refuses a malformed payload with a 422 before a guard runs, and the hand-written type checks in the starters' guards are gone. The registration starter keeps its shape rules as schemas in `lib/schemas.ts`, used by the desk machine and by the form island. ([#331](https://github.com/statorjs/stator/pull/331))

## 1.6.0

### Minor Changes

- 0c86adb: The scaffolder and its starters, readied for Stator 3.

  - A scaffolded app depends on `@statorjs/stator` `^3.0.0`.
  - It refuses to run on a Node older than 24, the framework's floor, before it creates anything.
  - A scaffolded app starts at version `0.0.0` and no longer carries files that belong to the framework's repository (an example's changelog and design notes).
  - The next-steps note points at `.env.example` when the template has one.
  - Every starter declares `engines.node >= 24`, uses `@types/node` 24, and drops the unused `tsx` dependency. `desksmith`, `live-poll` and `weather` have a README; the `minimal` README named a `typecheck` script that does not exist.
  - The package has a README.

## 1.5.3

### Patch Changes

- 9584603: Dependency refresh for 2.11: hono 4.13, @hono/node-server 1.19.17, sharp 0.35, esbuild 0.28, postcss 8.5.31. Picks up the upstream security fixes in each (hono CORS origin reflection, the libvips CVEs behind sharp, postcss source-map path traversal, node-tar via giget in create-stator).

## 1.5.3-next.0

### Patch Changes

- 9584603: Dependency refresh for 2.11: hono 4.13, @hono/node-server 1.19.17, sharp 0.35, esbuild 0.28, postcss 8.5.31. Picks up the upstream security fixes in each (hono CORS origin reflection, the libvips CVEs behind sharp, postcss source-map path traversal, node-tar via giget in create-stator).

## 1.5.2

### Patch Changes

- 7adbfa8: The template picker offers `registration` — the forms-pattern starter (two-tier validation, live roster, pre-filled editing).

## 1.5.1

### Patch Changes

- 9f3c287: Scaffolded apps now declare `@statorjs/stator ^1.6.0` (the range had trailed at `^1.4.0` since 1.5); a CI check keeps the scaffold range in step with the framework version from now on.

## 1.5.0

### Minor Changes

- a88a923: Scaffolding records template provenance in package.json — the source, ref, and resolved commit under a `stator.template` key — so template updates have a merge base. See the new "Updating from a template" recipe in the docs.

## 1.4.0

### Minor Changes

- 6746056: The weather example joins the template menu (`--template weather`): live forecasts over SSE, entry-effect data loading, and a canvas island. Scaffolded apps now pin `@statorjs/stator@^1.4.0`. Also fixes the desksmith and live-poll templates, which scaffolded broken — a fresh app's `pnpm dev` crashed on the undeclared `vite` peer, and typecheck failed on a tsconfig `extends` that only resolves inside the monorepo. All menu templates now carry self-contained tsconfigs and declare `vite`/`pino-pretty` like minimal and todomvc.

## 1.3.0

### Minor Changes

- 415c181: Scaffolding now offers to finish the job: an "install dependencies?" prompt
  that detects whether you launched via pnpm, npm, yarn, or bun (and installs
  with that), and a "initialize a git repository?" prompt (init + initial
  commit). Next-steps output uses your package manager's real commands and
  skips what's already done. Flags for scripts and CI: `--install/--no-install`,
  `--git/--no-git`, and `-y`/`--yes` to accept all defaults; non-interactive
  runs without flags skip both.
- b9ffd1c: Two more first-party templates: `desksmith` (the tutorial's finished app —
  catalog, cart, checkout, a client theme island) and `live-poll` (shared
  app-machine state pushed to every visitor over SSE — the smallest example of
  cross-session live views). The full reference storefront remains scaffoldable
  directly: `--template github:statorjs/stator/apps/store`.
- 8739e88: New `with-auth` template: a notice board with accounts — guarded login
  (wrong password is literally `committed: false`), hash-at-the-edge
  registration, role- and ownership-guarded actions, per-user durable state,
  and session rotation on login/logout. Requires Node 24 (`node:sqlite`).

## 1.2.0

### Minor Changes

- Templates are fetched, not embedded — and there are two of them now.

  - **New `todomvc` template**: the classic app with the official stylesheet,
    server-owned todos (reload-proof), a draft-input island, zero-JS in-place
    editing, filters as links, and unit tests included.
  - First-party templates now live in the monorepo's `examples/` directory and
    are downloaded at scaffold time, so they improve with every push — no
    scaffolder release required. `--template` also accepts any giget source
    (`github:user/repo/path`) for community templates, and `--ref` pins
    first-party fetches to a branch or tag. Scaffolding now requires network
    access.
  - Interactive prompts (clack): directory, template picker, spinner,
    next-steps summary. Fully non-interactive when arguments are passed.
