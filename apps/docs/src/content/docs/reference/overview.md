---
title: "overview"
description: "The package's subpath exports and what stability you can rely on."
sidebar:
  order: 1
---

The root, `@statorjs/stator`, exports the config-authoring surface only: `defineConfig` and the `StatorConfig` and `LogLevel` types. Everything else comes through an explicit subpath.

## Subpaths

| Subpath | What it is | Stability |
| --- | --- | --- |
| `.` (the root) | `defineConfig` and its types, the same as [`/config`](/reference/config/) | Stable |
| [`/config`](/reference/config/) | `defineConfig` and the `StatorConfig` type for `stator.config.ts` | Stable |
| [`/server`](/reference/server/) | App assembly, routing, flows, dispatch, sessions, stores | Stable |
| [`/server/runtime`](/reference/server/#runtime-subpath) | What compiled `.stator` output, the dev server and the build run on | Toolchain |
| [`/machine`](/reference/machine/) | The isomorphic state-machine engine (browser-safe): `defineMachine`, `events`, `serverOnly`, `createActor` | Stable |
| [`/collection`](/reference/collection/) | Keyed collections: `collection()` and its types | Stable |
| [`/template`](/reference/template/) | `html`, `read`, `once`, control flow, directives | Stable + Toolchain |
| [`/client`](/reference/client/) | Island authoring: `StatorElement`, `use`, `machine`, `dispatch` | Stable |
| [`/components`](/reference/components/) | Built-in server components: `Image`, `Picture`, `getImage`, `getPicture`, `JsonLd` | Stable |
| `/components.css` | The aggregated stylesheet of the built-in components' scoped styles | Not classified |
| [`/dev`](/reference/dev-and-build/#createdevapp) | The dev server: `createDevApp` | Stable |
| [`/build`](/reference/dev-and-build/#buildapp) | Production build, component-library compile and type sync | Stable |
| [`/register`](/guides/testing/) | Stator's TypeScript loader, for a process the `stator` CLI does not start (`node --import @statorjs/stator/register`) | Not classified |
| `/test-env` | The preload `stator test` gives every test file: silent framework logging, and DOM globals for a file that asks with `// @env happy-dom` | Not classified |
| `/editor` | Type-only. The `Stator.*` macro types the language server reads from the project's own install | Not classified |
| `/compiler` | The `.stator` compiler | Internal |

## Stability policy

A subpath marked **Not classified** has no stated tier yet. Use it only in the way the page that documents it shows.

There are three tiers:

- **Stable** — the documented authoring surface: every symbol with its own section on a reference page. Semver-stable; these break only in a major.
- **Toolchain** — everything on the [`/server/runtime`](/reference/server/#runtime-subpath) subpath, plus the symbols listed under the **"Lower-level exports"** heading on [`/template`](/reference/template/#lower-level-exports). They're public for one structural reason: compiled `.stator` output imports a few of them — always against the same package version that compiled it — and the framework's own tooling (the dev server, the build) shares the rest. These may change in a **minor**. Don't build application code on them; if one turns out to be genuinely useful, tell us and we'll promote it.
- **Internal** — `compiler`, plus the bundler glue the framework's own tooling imports. They exist as subpaths only for that tooling; their shapes may change in a minor. Don't build on them. In particular there is no bundler plugin surface: Stator reads no bundler config and accepts no plugins — see [Styling and assets](/guides/styling-and-assets/) for what to do instead.

The lower-level lists on [`/machine`](/reference/machine/#lower-level-exports) and [`/client`](/reference/client/#lower-level-exports) are **Stable** — they're type-level surface your app legitimately types against (`InstanceOf`, `EventOf`, `DispatchResult`, …), not runtime plumbing.

## TypeScript source, by design

The package ships its `src/` TypeScript directly — no `dist/`, no bundles. The dev server's loader, the island bundler, and the production server all consume TS natively, so a build step would only add a layer where sourcemaps and stack traces can lie. Your app's toolchain must be able to load TS, which every supported entry point already is.
