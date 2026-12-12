---
title: 'Mount files: one +mount.ts adds a package''s route table under a directory'
status: archived
created: 2026-12-10
updated: 2026-12-12
area: routing
---

## What and Why

**Abandoned 2026-12-12, before anything was built.** The owner dropped this in favour of solving the problem outside the framework: the package that ships the routes also ships a command that writes the one-line mount files into the app's tree and keeps them up to date on upgrade. Every route stays a file under `routes/`, as [[no-route-injection-package-handlers-mount-files-and-the-layered-indiepub-shape]] has it, and Stator gains no feature. The reasons:

- The design is large for what it does: a static reader that follows imports, re-exports and spreads through package resolution, new manifest entries, two sources per route in every per-route lookup, a reserved `+` prefix and a new command. Its one consumer is IndiePub.
- A review against that consumer on 2026-12-12 found four things it leaves open. Machines have the same one-file-per-export cost (9 files on tonysull.co) and are not covered. A table spread at the root consents to every public URL the package adds later, and a new static key can outrank the app's own param route with no report. A module the site mounts at URLs of its own choosing (old permalink redirects) cannot be in a table. And the directory a mount sits in can disagree with the prefix the package assumes for its own links and gates.
- Generated files answer each of those, and a package upgrade that adds a URL shows up as a new file in a commit, which is the route snapshot this spec set aside.

What would bring it back: a second package that ships an application's worth of routes, or sites finding the generated files a burden. The text below is the design as it stood on 2026-12-10, kept for that case.

A package that ships routes is mounted today one file at a time. IndiePub exports each page and handler as its own module, and a site adds a one-line file per URL, such as `export { GET } from '@indiepub/stator/pages/admin/activity.stator'`. [[no-route-injection-package-handlers-mount-files-and-the-layered-indiepub-shape]] chose this in August 2026 so that every route is named by a file in the app's tree.

The cost showed up in the first real consumer. In November 2026 tonysull.co had 86 such files (51 under `routes/admin`, 35 elsewhere), none with any content beyond the re-export. When a package release adds a page, every site has to add a file, and the only thing that tells the site so is a test IndiePub ships (`missingMounts`, over the runtime walk in `shippedMounts()`). The user is maintaining by hand a list the framework could derive.

This spec adds a mount file. One file in the app's tree, `+mount.ts`, names a route table exported by a package, and discovery expands the table into ordinary routes under that file's directory. The file can also remove entries it does not want. A site's 51 admin files become one `routes/admin/+mount.ts`, and a package release that adds a page reaches the site with no new file.

It revises the third ground of the no-route-injection spec. That spec's principle was "read the tree, know the app", implemented as one file per route. The owner restated it on 2026-11-29: **a file in the app's tree must be involved, and tooling shows what routes that file adds.** The other two grounds have aged differently. "Stator cannot inject the interesting half" stopped being true in 3.0, when packages gained compiled pages with their own CSS, islands and contract check. "No plugin surface" still holds and this design keeps it: a mount file adds no hooks, no config key and no second program.

A catch-all route that dispatches at request time is not the answer, and that is why this needs framework support. A catch-all file is one route, and everything Stator derives per route is keyed to the route file: the `machines:` list and `live` flag, the CSS and islands found by walking its imports, the events `/__events` accepts for the page, the body limit, and the head extras. A dispatcher that imports every admin page gives every admin URL the union of all of them.

## Success Criteria

- A file named `+mount.ts` in `routes/`, at any depth, contributes the entries of the table it default-exports through `defineMount` and no route of its own. The directory it sits in is the URL prefix: `routes/admin/+mount.ts` mounts under `/admin`, and `routes/+mount.ts` mounts at the root. A directory with params is a prefix like any other: under `routes/[tenant]/+mount.ts` every entry gets `tenant` as a file there would.
- A mount file is recognised from source, not by loading it: its default export is a call to `defineMount`, imported from `@statorjs/stator/server`, on an object literal. A `+mount.ts` with any other shape is an error, not a skipped file, and so is one that spreads no table.
- A table is an object literal whose keys are URL paths relative to the mount, in the same notation as route file names (`''`, `posts`, `posts/[id]`, `feed.xml`, `.well-known/webmention`, `og/[slug].png`). In a package's table the values are `() => import('…')` thunks. In a mount file every written value is `null`.
- A key is written exactly as the URL reads. `''` is the mount's own URL. A leading or trailing slash is an error, and so is a final `index` segment, which a table has no use for. A key is taken whole, so `feed.xml` is the URL `feed.xml` with no extension stripped. `[name]`, `[name].ext` and a terminal `[...rest]` mean what they mean in a file name. A key ending in a route file extension (`posts.stator`, `feed.xml.ts`) is almost certainly a file name written by mistake, and gets a warning. `404` is not a key: see Constraints.
- Each entry becomes a route exactly as if a file existed at that path. `posts` under `routes/admin/+mount.ts` is treated as `routes/admin/posts.{stator,ts}`, and `posts/[id]` as `routes/admin/posts/[id].{stator,ts}`. Ranking, method merging and the same-method collision error are the existing rules, with no new precedence logic.
- An entry's module supplies everything a route file supplies today: its `GET`/`POST`/`PUT`/`PATCH`/`DELETE` exports, its machines and `live` flag, its CSS and islands, its offered events, its body limit and its head extras. Each stays per page; no mounted page carries another page's CSS, islands or events.
- A site removes an entry by setting its key to `null` in the mount file. It replaces one by removing it and putting its own route file at that URL, so the replacement is a file in the tree like any other route.
- A mount file only removes. Every key written in it must be `null`, must come after every spread, and must exist in a table the file spreads. A key written before a spread is a build error: JavaScript would let the spread overwrite it, so the reader and the evaluated module would disagree about the same file. A key that names nothing is a build error naming it, and a thunk in a mount file is a build error that says to add a route file. So a typo cannot add a route, and when a package drops a page the site's stale `null` fails the build. A site's own new route is a file.
- Two tables spread into one mount file that define the same key are an error unless the file sets that key to `null`. A site that wants one of the two then adds a per-file mount for it. That brings back one per-file mount for the conflict, which is acceptable because two packages claiming one URL is rare.
- These stricter rules apply to mount files only. A package's table is plain JavaScript: it may add keys after spreading another table, later keys win, and a `null` there removes a key it spread.
- An entry whose module exports no route is an error. A file under `routes/` with no route is skipped, but a table entry is a claim that there is one.
- `+` is a reserved prefix under `routes/`, which keeps it free for later. Any other file discovery would walk whose name starts with `+` (`.ts`, `.js` or `.stator`) gets a warning in 3.x that names it, and is an error at 4.0.
- One static reader finds every mounted route and its module from source. Dev, `stator build` and `stator check` run it, and `stator start` reads what the build recorded from it, so they cannot disagree. `stator check` reports every mount error, because the type checker cannot: to `defineMount`'s types a hand-written thunk looks the same as a spread one, and a written key that names nothing is not an excess property. A table it cannot read (a computed key, a spread of a function call, a value that is neither a thunk of a literal `import()` nor `null`) is a build error that names the file and line.
- `stator routes` lists the expanded routing as it stands in the local codebase: every route with its URL, methods, `live` and source, and for a mounted route both the mount file and the package module. It also lists each removed entry with the mount file that removed it, since removing is the one thing a mount file does. `--json` prints the same list for tools. Methods and `live` come from the loaded route definitions, so the command discovers routes the way `stator dev` does and needs the app to load. `stator check` stays pass or fail, with mount errors among what fails it, and the dev banner keeps its count. A collision error names the mount file and the package for a mounted entry.
- Every walk that treats each file under `routes/` as a route skips `+mount.ts`: discovery does not load it, and the CSS, island and offered-events walks do not start from it. Only the reader opens it.
- Middleware, the SSE gate and the 404 cascade treat a mounted route as they treat any other. An unknown path under a mount falls through to the app's own `404` file.
- The existing per-file mounts keep working, so a site moves when it chooses and a package can support both.

## Constraints

- A minor release, additive. No existing route file changes meaning. `+mount.ts` is a new reserved name in `routes/`; a file with that name today exports no method and is skipped. Any other `+` file keeps working through 3.x with a warning.
- No config-declared mounts and no discovery of routes from installed dependencies. Both stay refused, for the reasons in the no-route-injection spec. Nothing is served unless a file in the app's tree asked for it.
- No committed route snapshot and no diff-on-upgrade check. The owner considered a lockfile-style snapshot that `stator check` would compare, and set it aside on 2026-11-29: showing the routing as it is locally is enough for now.
- No stopgap. Per-file mounts stay the supported way until this ships.
- Removal is per entry, not per method. An entry is a module, so `null` removes every method it exports. A site that replaces a page's `GET` and wants to keep the package's `POST` re-exports it from its own file. The route listing must show methods so a dropped command is visible.
- A mount file holds no thunks of its own. A page compiles as a route only when its path has a `routes` segment (`build/source-id.ts:14`, `server/dev-loader.ts:95`), so a replacement page has to live under `routes/`, where discovery already serves it at its own path. A thunk pointing at it would serve it twice, and one pointing outside `routes/` would name a component with no `GET`.
- `404` is refused as a key. A package's not-found page for its subtree would sit above the app's own `404` file there, which is the catch-all behaviour the mount must not have. A `[...rest]` key is allowed and ranks as a catch-all does, below every static and param route and above a `404` file.
- The framework never calls a table's thunks and never evaluates a mount file to learn what it mounts. Thunks are there for the type checker and for editor navigation; the reader takes the import specifier out of each one and the framework loads that module through its own loader. Two things force this: the build never loads route modules, and dev reloads through a cache-busting loader that a thunk's own `import()` would bypass.
- A URL served by two modules of one table is not supported. A table key maps to one module. A package re-exports both methods from one module, and a site can already put a file beside a mounted entry to add a method.
- The mount file answers nothing itself. It must not behave as a catch-all, or it would sit above the app's own `404` file in that directory.
- No release is committed. The discussion named "3.2, for example"; the roadmap commits 3.2 to event schemas only. This is a 3.x candidate.

## Approach

Designed in discussion on 2026-11-29 from a reading of discovery and the build on `main` at that time. Nothing is prototyped. The line references below were rechecked on `main` at 3.1.0 on 2026-12-10; the rest is as read in November. The open questions from the first draft were settled with the owner on 2026-12-10. A review against `main` the same day found that a thunk in a mount file has nowhere to point, that the only-removes rule missed keys written before a spread, and that a runtime brand contradicts the static reader. This revision makes a mount file remove-only, recognises it from source, and fills in the key grammar.

**The app side.** A mount file imports the package's table and exports it, with any removals:

```ts
// routes/admin/+mount.ts
import { defineMount } from '@statorjs/stator/server'
import { adminRoutes } from '@indiepub/stator/routes'

export default defineMount({
  ...adminRoutes,
  'media': null,        // remove
  'posts/[slug]': null, // replaced by routes/admin/posts/[slug].stator
})
```

`defineMount` returns its argument. Its types say only that values are thunks or `null`, which gives completion and catches a wrong value shape. The rules that matter (only `null` is written, after every spread, for a key that exists) are the reader's, reported by `stator check`, dev and the build. The reader recognises the call in source, which is how a mount is told from a mistake everywhere. Nothing checks a brand at runtime.

**The package side.** The table is a plain literal in a module the reader can reach from the import. It is not wrapped in a call, so the reader has nothing to see through; `satisfies MountTable` checks it:

```ts
export const adminRoutes = {
  'activity':            () => import('@indiepub/stator/pages/admin/activity.stator'),
  'posts/[slug]':        () => import('@indiepub/stator/pages/admin/posts/[slug].stator'),
  'posts/[slug]/update': () => import('@indiepub/stator/routes/admin/posts/update'),
} satisfies MountTable
```

Thunks are used, not string paths, because they are type-checked, navigable in an editor, and resolve relative to the file they are written in. That last point matters when one package's table spreads another's.

**Reading the table.** The reader parses source with the TypeScript API, as the offered-events scan already does (`build/offered-events.ts`). It accepts an object literal with literal keys, thunk-of-literal-import or `null` values, and spreads of an identifier. It resolves a package specifier with the conditions the runtime uses, never `types`, through the resolver the reachability walk already has (`resolveBare` in `build/reachability.ts`, which takes the `import`, `node` and `default` conditions), so the file it reads is the file that would run. It follows an identifier through imports and re-exports to the literal that declares it, and through the spreads inside that literal, for as long as the same rule holds, with a guard against cycles. A table a package builds by spreading another package's table therefore needs no design of its own. Later keys win, as in JavaScript, so the reader's result matches what the module evaluates to. The mount file itself is read with the stricter rules from the criteria: every written key is `null`, follows every spread and exists in a spread table, and two spread tables may not both define a key the file leaves in. With those rules the reader's result for a mount file is also what the module evaluates to, so a test or tool that imports the file sees the same table.

**One reader.** The build does not load route modules: it walks the built `routes/` directory and keys CSS, islands and offered events by file (`build/route-css.ts:64`, `build/library-islands.ts:65`). So it needs each entry's resolved module path, which a thunk cannot give. Runtime discovery does load modules, through a loader the caller passes (`discoverRoutes(routesDir, bust)` at `server/dev-native.ts:462`, so dev sees edits). Both therefore take the entry list and module paths from the reader, and discovery loads each module with that same loader.

**Production.** `stator build` runs the reader once and writes the expanded entries to the manifest, beside the per-route data it already records there. `stator start` takes them from the manifest and does not parse `dist/routes/+mount.ts` at boot, the way `createApp` already takes offered events from the manifest when there is one and reads source only when there is not (`server/create-app.ts:151`). An app started without a build runs the reader.

**Route or component.** An entry does not say which it is. The compiler decides by a `routes` segment in the path (`build/sync.ts:75`), and a package's pages are compiled by its own `build:lib` where they sit under its `src/routes/`, so they reach the app as modules with a branded `GET`. Discovery checks the brand as it does for a file.

**Expansion.** `discoverRoutes` ends with `sortRoutes(mergeByUrlPath(routes))` (`server/route-discovery.ts:162`). Each table entry becomes a `DiscoveredRoute` before that call, with its URL built from the mount's directory plus the key, through the same segment rules `filePathToRoute` applies to a file. The key skips that function's first step, which strips a file extension, since a key has none. That gives the as-if-a-file rule with no new ranking:

- **An app file at the same URL** merges by method, as `about.stator` and `about.ts` do today. `routes/admin/posts.ts` exporting `POST` beside a mounted `posts` page exporting `GET` is one route. The same method from both is the existing hard error.
- **Params rank as usual.** A mounted `posts/[id]` is `/admin/posts/:id`, so the app's static `routes/admin/posts/new.stator` wins over it, and both beat a catch-all.
- **A root mount** needs nothing special. A site's own `routes/feed.xml.ts` collides with a mounted `feed.xml` like any two files would, and the site resolves it by nulling the key.

**The mount file is not a route file.** Discovery loads every `.ts` under `routes/` today, and the CSS and island walks start from every file there (`build/route-css.ts:64`, `build/library-islands.ts:65`). The import scan those walks use returns `import('literal')` calls along with static imports (`build/imports.ts:129`), and the walk follows every specifier it is given. A walk started from the mount file would therefore reach the package's table and, through its thunks, every mounted page, and collect all of their CSS and islands under one key. So the name is excluded where those walks list files, as `*.stator.client.ts` already is in discovery.

**Per-route artifacts.** An expanded route carries two sources: the mount file that asked for it and the module that implements it. The CSS and island walks (`build/route-css.ts` and library islands) and the offered-events walk start from the module, which already works for package modules because reachability follows package paths. The body limit lookup (`server/body-limit.ts:170`) and head extras read `route.filePath` and assume one file per route, so `DiscoveredRoute` gains a field for the mount file and those lookups use the module. The body limit's log line guesses a page from a `.stator` suffix on that path, which a compiled package page does not have, so it reads the route's brand instead. Error messages use both: "mounted by `routes/admin/+mount.ts` from `@indiepub/stator`".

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
- **A mount that names a package directory.** Discovery would walk the package's directory with the normal file conventions, so there is no table to author. The package's file layout becomes its public URL contract, IndiePub would have to reorganise (the `posts/[slug]` handlers, and pages and handlers living in different trees), and there is no natural way to remove one entry. It could be added later as sugar that produces a table.
- **Mounts in `stator.config.ts`** (`mounts: { '/admin': adminRoutes }`). Refused by the August spec and still refused: config says how the app runs, not what it serves, and a config mount has no place in filesystem precedence.
- **Routes discovered from dependencies.** Installing a package would add its routes. This is route injection, with no file in the tree involved.
- **One admin page that switches sections with `match()`.** The same union problem as the dispatcher, and sections stop being real URLs.
- **An `omit` list for removing entries.** Replaced by `null` values, which sit in the same literal as the spread and need no second mechanism. The owner chose `null` on 2026-11-29.
- **A committed route snapshot checked by `stator check`.** It would make an upgrade that adds a URL show up as a diff. Set aside for now, as noted under Constraints.
- **A named `mount` export of a plain object**, with no `defineMount`. Without a call to recognise, a mount file with the wrong export is indistinguishable from a utility file and would be skipped silently.
- **A runtime brand on `defineMount`'s result.** The build never loads route modules, so it could not check one, and dev and the build would recognise a mount by different means.
- **Replacing an entry with a thunk in the mount file**, as the first draft had it. The replacement page has to live under `routes/` to compile as a route, where it is already served at its own path, so the thunk gives it a second URL. Removing the key and adding a file at that URL does the same job with nothing new.
- **Evaluating the mount file at runtime and checking it against the static read.** Two sources that must agree, and calling the thunks bypasses dev's cache-busting loader.
- **Letting a mount file add keys.** Then a mistyped key silently adds a route beside the one it meant to remove, and types cannot tell the two apart.
- **Erroring on every other `+` file in the minor that ships mounts.** An app with a utility named `routes/+helpers.ts` today would stop building, against the additive constraint. It warns until 4.0.
- **Following a spread one hop only.** An arbitrary limit that a barrel re-export or a table built from two consts would hit.
- **An entry that declares itself a page or a handler.** Not needed: the module is already compiled and its exports are branded.
- **`[...path].ts` as the mount's file name.** The rest param would never be bound, and the file reads as a catch-all route when it is not one. `+mount.ts` is an unambiguous marker for discovery, the build and the listing.

## Open Questions

- **How the manifest keys a mounted route.** The manifest's per-route entries are keyed by the route file's path relative to `routes/` (`offeredEventsLookup` in `server/create-app.ts` looks up `relative(routesDir, routeFile)`). A mounted route's module is in a package, so its real path is not under `routes/`. Now that the build writes the expanded entries to the manifest, the lean is to key each one by the path it stands for under `routes/` (`admin/posts/[id]` for the key `posts/[id]` under `routes/admin/+mount.ts`), which is the as-if-a-file rule applied to the manifest and cannot clash with a real file's key because it has no extension. The module path was the earlier lean and fits the dev-side lookups, which use absolute file paths (the event gate at `server/http.ts:856`, head extras, dev's live check at `server/dev-native.ts:391`). Not yet read: how the CSS, island and head entries are written, and whether one lookup key can serve both dev and the manifest.
- **Whether dev watches the table.** A package linked into a workspace can change its table while the dev server runs. Whether that re-runs discovery, as an edit under `routes/` does, is undecided.
- **Which release.** Nothing is scheduled.
