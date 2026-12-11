---
title: 'Mount files: one +mount.ts adds a package''s route table under a directory'
status: draft
created: 2026-12-10
updated: 2026-12-10
area: routing
---

## What and Why

A package that ships routes is mounted today one file at a time. IndiePub exports each page and handler as its own module, and a site adds a one-line file per URL, such as `export { GET } from '@indiepub/stator/pages/admin/activity.stator'`. [[no-route-injection-package-handlers-mount-files-and-the-layered-indiepub-shape]] chose this in August 2026 so that every route is named by a file in the app's tree.

The cost showed up in the first real consumer. In November 2026 tonysull.co had 86 such files (51 under `routes/admin`, 35 elsewhere), none with any content beyond the re-export. When a package release adds a page, every site has to add a file, and the only thing that tells the site so is a test IndiePub ships (`missingMounts`, over the runtime walk in `shippedMounts()`). The user is maintaining by hand a list the framework could derive.

This spec adds a mount file. One file in the app's tree, `+mount.ts`, names a route table exported by a package, and discovery expands the table into ordinary routes under that file's directory. A site's 51 admin files become one `routes/admin/+mount.ts`, and a package release that adds a page reaches the site with no new file.

It revises the third ground of the no-route-injection spec. That spec's principle was "read the tree, know the app", implemented as one file per route. The owner restated it on 2026-11-29: **a file in the app's tree must be involved, and tooling shows what routes that file adds.** The other two grounds have aged differently. "Stator cannot inject the interesting half" stopped being true in 3.0, when packages gained compiled pages with their own CSS, islands and contract check. "No plugin surface" still holds and this design keeps it: a mount file adds no hooks, no config key and no second program.

A catch-all route that dispatches at request time is not the answer, and that is why this needs framework support. A catch-all file is one route, and everything Stator derives per route is keyed to the route file: the `machines:` list and `live` flag, the CSS and islands found by walking its imports, the events `/__events` accepts for the page, the body limit, and the head extras. A dispatcher that imports every admin page gives every admin URL the union of all of them.

## Success Criteria

- A file named `+mount.ts` in `routes/`, at any depth, contributes the entries of the table it default-exports through `defineMount` and no route of its own. A `+mount.ts` with any other export shape is an error, not a skipped file. The directory it sits in is the URL prefix: `routes/admin/+mount.ts` mounts under `/admin`, and `routes/+mount.ts` mounts at the root.
- A table is an object literal whose keys are URL paths relative to the mount, in the same notation as route file names (`''`, `posts`, `posts/[id]`, `feed.xml`, `.well-known/webmention`, `og/[slug].png`), and whose values are `() => import('…')` thunks or `null`.
- Each entry becomes a route exactly as if a file existed at that path. `posts` under `routes/admin/+mount.ts` is treated as `routes/admin/posts.{stator,ts}`, and `posts/[id]` as `routes/admin/posts/[id].{stator,ts}`. Ranking, method merging and the same-method collision error are the existing rules, with no new precedence logic.
- An entry's module supplies everything a route file supplies today: its `GET`/`POST`/`PUT`/`PATCH`/`DELETE` exports, its machines and `live` flag, its CSS and islands, its offered events, its body limit and its head extras. Each stays per page; no mounted page carries another page's CSS, islands or events.
- A site replaces an entry by spreading the package's table and writing the key again, and removes one by setting its key to `null`. Both are visible in the one mount file.
- A mount file only replaces and removes. A key written after a spread must already exist in the spread tables, whether its value is a thunk or `null`; a key that does not is a build error naming it. So a typo cannot add a route, and when a package drops a page the site's stale override fails the build. A site's own new route is a file.
- Two spread tables that define the same key are an error unless a key written after both settles it.
- An entry whose module exports no route is an error. A file under `routes/` with no route is skipped, but a table entry is a claim that there is one.
- `+` is a reserved prefix under `routes/`: any `+name.ts` other than `+mount.ts` is an error, which keeps the prefix free for later.
- One static reader finds every mounted route and its module from source, and dev, `start` and `build` all use it, so they cannot disagree. A table it cannot read (a computed key, a spread of a function call, a value that is neither a thunk of a literal `import()` nor `null`) is a build error that names the file and line.
- `stator routes` lists the expanded routing as it stands in the local codebase: every route with its URL, methods, `live` and source, and for a mounted route both the mount file and the package module. `--json` prints the same list for tools. `stator check` stays pass or fail, and the dev banner keeps its count. A collision error names the mount file and the package for a mounted entry.
- Middleware, the SSE gate and the 404 cascade treat a mounted route as they treat any other. An unknown path under a mount falls through to the app's own `404` file.
- The existing per-file mounts keep working, so a site moves when it chooses and a package can support both.

## Constraints

- A minor release, additive. No existing route file changes meaning. `+mount.ts` is a new reserved name in `routes/`; a file with that name today exports no method and is skipped.
- No config-declared mounts and no discovery of routes from installed dependencies. Both stay refused, for the reasons in the no-route-injection spec. Nothing is served unless a file in the app's tree asked for it.
- No committed route snapshot and no diff-on-upgrade check. The owner considered a lockfile-style snapshot that `stator check` would compare, and set it aside on 2026-11-29: showing the routing as it is locally is enough for now.
- No stopgap. Per-file mounts stay the supported way until this ships.
- Replacement is per entry, not per method. An entry is a module, so a replacement that exports only `GET` drops the package module's `POST`. The route listing must show methods so a dropped command is visible.
- The framework never calls a table's thunks. They are there for the type checker and for editor navigation; the reader takes the import specifier out of each one and the framework loads that module through its own loader. Two things force this: the build never loads route modules, and dev reloads through a cache-busting loader that a thunk's own `import()` would bypass.
- A URL served by two modules of one table is not supported. A table key maps to one module. A package re-exports both methods from one module, and a site can already put a file beside a mounted entry to add a method.
- The mount file answers nothing itself. It must not behave as a catch-all, or it would sit above the app's own `404` file in that directory.
- No release is committed. The discussion named "3.2, for example"; the roadmap commits 3.2 to event schemas only. This is a 3.x candidate.

## Approach

Designed in discussion on 2026-11-29 from a reading of discovery and the build on `main` at that time. Nothing is prototyped. The line references below were rechecked on `main` at 3.1.0 on 2026-12-10; the rest is as read in November. The open questions from the first draft were settled with the owner on 2026-12-10.

**The app side.** A mount file imports the package's table and exports it, with any overrides:

```ts
// routes/admin/+mount.ts
import { adminRoutes } from '@indiepub/stator/routes'

export default defineMount({
  ...adminRoutes,
  'posts/[id]': () => import('./custom-post.stator'), // replace
  'media': null,                                      // remove
})
```

`defineMount` returns a branded value, which is how discovery tells a mount from a mistake, and it type-checks the keys and values.

**The package side.** The table is a plain literal in a module the reader can reach from the import. It is not wrapped in a call, so the reader has nothing to see through; `satisfies MountTable` checks it:

```ts
export const adminRoutes = {
  'activity':            () => import('@indiepub/stator/pages/admin/activity.stator'),
  'posts/[slug]':        () => import('@indiepub/stator/pages/admin/posts/[slug].stator'),
  'posts/[slug]/update': () => import('@indiepub/stator/routes/admin/posts/update'),
} satisfies MountTable
```

Thunks are used, not string paths, because they are type-checked, navigable in an editor, and resolve relative to the file they are written in. That last point matters once package entries and app entries share one object.

**Reading the table.** The reader parses source with the TypeScript API, as the offered-events scan already does (`build/offered-events.ts`). It accepts an object literal with literal keys, thunk-of-literal-import or `null` values, and spreads of an identifier. It follows an identifier through imports and re-exports to the literal that declares it, and through the spreads inside that literal, for as long as the same rule holds, with a guard against cycles. A table a package builds by spreading another package's table therefore needs no design of its own. Later keys win, as in JavaScript, so the reader's result matches what the module evaluates to, with the two stricter rules from the criteria on top: a key after a spread must exist in it, and two spreads may not both define a key.

**One reader.** The build does not load route modules: it walks the built `routes/` directory and keys CSS, islands and offered events by file (`build/route-css.ts:64`, `build/library-islands.ts:65`). So it needs each entry's resolved module path, which a thunk cannot give. Runtime discovery does load modules, through a loader the caller passes (`discoverRoutes(routesDir, bust)` at `server/dev-native.ts:462`, so dev sees edits). Both therefore take the entry list and module paths from the reader, and discovery loads each module with that same loader.

**Route or component.** An entry does not say which it is. The compiler decides by a `routes` segment in the path (`build/sync.ts:75`), and a package's pages are compiled by its own `build:lib` where they sit under its `src/routes/`, so they reach the app as modules with a branded `GET`. Discovery checks the brand as it does for a file.

**Expansion.** `discoverRoutes` ends with `sortRoutes(mergeByUrlPath(routes))` (`server/route-discovery.ts:162`). Each table entry becomes a `DiscoveredRoute` before that call, with its URL built from the mount's directory plus the key, through the same path rules `filePathToRoute` applies to a file. That gives the as-if-a-file rule with no new ranking:

- **An app file at the same URL** merges by method, as `about.stator` and `about.ts` do today. `routes/admin/posts.ts` exporting `POST` beside a mounted `posts` page exporting `GET` is one route. The same method from both is the existing hard error.
- **Params rank as usual.** A mounted `posts/[id]` is `/admin/posts/:id`, so the app's static `routes/admin/posts/new.stator` wins over it, and both beat a catch-all.
- **A root mount** needs nothing special. A site's own `routes/feed.xml.ts` collides with a mounted `feed.xml` like any two files would, and the site resolves it by replacing or nulling the key.

**Per-route artifacts.** An expanded route carries two sources: the mount file that asked for it and the module that implements it. The CSS and island walks (`build/route-css.ts` and library islands) and the offered-events walk start from the module, which already works for package modules because reachability follows package paths. The body limit lookup (`server/body-limit.ts:170`) and head extras read `route.filePath` and assume one file per route, so `DiscoveredRoute` gains a field for the mount file and those lookups use the module. Error messages use both: "mounted by `routes/admin/+mount.ts` from `@indiepub/stator`".

**Tooling.** There is no command that lists routes today; the dev banner prints a count. `stator routes` prints one line per route: URL, methods, `live`, and source, with `--json` for tools. The inspector can draw on the same data.

**What a package has to do**, using IndiePub at `1.0.0-beta.85` as the worked case:

1. **Author the table.** Every route is already its own module (`./pages/*.stator`, `./routes/*`). The table can be generated at the package's build from the walk `shippedMounts()` does at runtime. Entries whose URL differs from the package path need an explicit key: the `admin/posts/{update,destroy,syndicate}` handlers are mounted under `posts/[slug]/`.
2. **Ship the table as a literal the reader can read.** Pages ship as source and handlers as tsup output, and a bundler may rewrite or inline a table that passes through it. The table is generated at build as its own unbundled file, with package self-references in the thunks (`import('@indiepub/stator/pages/…')`).
3. **Test the published table**, by running the reader over the file as it ships and comparing its targets with what the package ships, so a page cannot be released without an entry and a bundler change cannot make the table unreadable. This replaces the per-site `missingMounts` check.
4. **Raise the Stator peer floor** to the release that has mounts. The per-module exports stay, so a site on per-file mounts is unaffected.

IndiePub would export two tables: `adminRoutes` for `routes/admin/+mount.ts`, and one for the root mount covering the feeds, webmention, Micropub, IndieAuth, `.well-known`, the Open Graph card and the subscribe flow. The owner settled on a single root `routes/+mount.ts` with full-path keys for those on 2026-11-29.

## Alternatives Considered

- **A catch-all dispatcher** (`routes/admin/[...path].ts` with a `GET` that picks a page). One route, so one machines list, the union of every page's CSS and islands, and since 3.1 every admin event offered on every admin URL. It is tolerable only for handlers with no CSS, islands or offered events, and the owner wants no stopgap.
- **Generated mount files.** Keep one file per route and have a command write the missing ones on upgrade. Closest to the August wording, but it is 86 files of noise, an extra step on every upgrade, and regeneration fights any file the user moved or deleted.
- **A mount that names a package directory.** Discovery would walk the package's directory with the normal file conventions, so there is no table to author. The package's file layout becomes its public URL contract, IndiePub would have to reorganise (the `posts/[slug]` handlers, and pages and handlers living in different trees), and there is no natural per-entry replace. It could be added later as sugar that produces a table.
- **Mounts in `stator.config.ts`** (`mounts: { '/admin': adminRoutes }`). Refused by the August spec and still refused: config says how the app runs, not what it serves, and a config mount has no place in filesystem precedence.
- **Routes discovered from dependencies.** Installing a package would add its routes. This is route injection, with no file in the tree involved.
- **One admin page that switches sections with `match()`.** The same union problem as the dispatcher, and sections stop being real URLs.
- **An `omit` list for removing entries.** Replaced by `null` values, which sit beside the replacements in the same literal and need no second mechanism. The owner chose `null` on 2026-11-29.
- **A committed route snapshot checked by `stator check`.** It would make an upgrade that adds a URL show up as a diff. Set aside for now, as noted under Constraints.
- **A named `mount` export of a plain object**, with no `defineMount`. Without a brand, a mount file with the wrong export is indistinguishable from a utility file and would be skipped silently.
- **Evaluating the mount file at runtime and checking it against the static read.** Two sources that must agree, and calling the thunks bypasses dev's cache-busting loader.
- **Letting a mount file add keys.** Then a mistyped override silently adds a route beside the one it meant to replace, and types cannot tell the two apart.
- **Following a spread one hop only.** An arbitrary limit that a barrel re-export or a table built from two consts would hit.
- **An entry that declares itself a page or a handler.** Not needed: the module is already compiled and its exports are branded.
- **`[...path].ts` as the mount's file name.** The rest param would never be bound, and the file reads as a catch-all route when it is not one. `+mount.ts` is an unambiguous marker for discovery, the build and the listing.

## Open Questions

- **How the build keys a mounted route's artifacts.** The manifest's per-route CSS and island entries are keyed by the route file under the built `routes/` directory. A mounted route's module is in a package, so the key has to become the module path or the URL. Not yet read closely enough to choose.
- **Whether dev watches the table.** A package linked into a workspace can change its table while the dev server runs. Whether that re-runs discovery, as an edit under `routes/` does, is undecided.
- **Which release.** Nothing is scheduled.
