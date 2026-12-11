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

- A file named `+mount.ts` in `routes/`, at any depth, contributes the entries of the table it exports and no route of its own. The directory it sits in is the URL prefix: `routes/admin/+mount.ts` mounts under `/admin`, and `routes/+mount.ts` mounts at the root.
- A table is an object literal whose keys are URL paths relative to the mount, in the same notation as route file names (`''`, `posts`, `posts/[id]`, `feed.xml`, `.well-known/webmention`, `og/[slug].png`), and whose values are `() => import('…')` thunks or `null`.
- Each entry becomes a route exactly as if a file existed at that path. `posts` under `routes/admin/+mount.ts` is treated as `routes/admin/posts.{stator,ts}`, and `posts/[id]` as `routes/admin/posts/[id].{stator,ts}`. Ranking, method merging and the same-method collision error are the existing rules, with no new precedence logic.
- An entry's module supplies everything a route file supplies today: its `GET`/`POST`/`PUT`/`PATCH`/`DELETE` exports, its machines and `live` flag, its CSS and islands, its offered events, its body limit and its head extras. Each stays per page; no mounted page carries another page's CSS, islands or events.
- A site replaces an entry by spreading the package's table and writing the key again, and removes one by setting its key to `null`. Both are visible in the one mount file.
- `stator build` knows every mounted route and its module without running the app. A table it cannot read (a computed key, a spread of a function call, a value that is neither a thunk of a literal `import()` nor `null`) is a build error that names the file and line.
- The tools list the expanded routing as it stands in the local codebase: every route with its URL, methods and source, and for a mounted route both the mount file and the package module. A collision error names the mount file and the package for a mounted entry.
- Middleware, the SSE gate and the 404 cascade treat a mounted route as they treat any other. An unknown path under a mount falls through to the app's own `404` file.
- The existing per-file mounts keep working, so a site moves when it chooses and a package can support both.

## Constraints

- A minor release, additive. No existing route file changes meaning. `+mount.ts` is a new reserved name in `routes/`; a file with that name today exports no method and is skipped.
- No config-declared mounts and no discovery of routes from installed dependencies. Both stay refused, for the reasons in the no-route-injection spec. Nothing is served unless a file in the app's tree asked for it.
- No committed route snapshot and no diff-on-upgrade check. The owner considered a lockfile-style snapshot that `stator check` would compare, and set it aside on 2026-11-29: showing the routing as it is locally is enough for now.
- No stopgap. Per-file mounts stay the supported way until this ships.
- Replacement is per entry, not per method. An entry is a module, so a replacement that exports only `GET` drops the package module's `POST`. The route listing must show methods so a dropped command is visible.
- The mount file answers nothing itself. It must not behave as a catch-all, or it would sit above the app's own `404` file in that directory.
- No release is committed. The discussion named "3.2, for example"; the roadmap commits 3.2 to event schemas only. This is a 3.x candidate.

## Approach

Designed in discussion on 2026-11-29 from a reading of discovery and the build on `main` at that time. Nothing is prototyped. The two line references below (`route-discovery.ts:162`, `body-limit.ts:170`) were rechecked on `main` at 3.1.0 on 2026-12-10; the rest is as read in November.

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

**The package side.** The table is a literal in a module the reader can reach from the import:

```ts
export const adminRoutes = {
  'activity':            () => import('@indiepub/stator/pages/admin/activity.stator'),
  'posts/[slug]':        () => import('@indiepub/stator/pages/admin/posts/[slug].stator'),
  'posts/[slug]/update': () => import('@indiepub/stator/routes/admin/posts/update'),
}
```

Thunks are used, not string paths, because they are type-checked, navigable in an editor, and resolve relative to the file they are written in. That last point matters once package entries and app entries share one object.

**Reading the table.** The reader parses source with the TypeScript API, as the offered-events scan already does (`build/offered-events.ts`). It accepts an object literal with literal keys, thunk-of-literal-import or `null` values, and spreads of an identifier that is imported from a module where it is itself such a literal. A spread is followed one hop. Later keys win, as in JavaScript, so the reader's result matches what the module evaluates to.

**Expansion.** `discoverRoutes` ends with `sortRoutes(mergeByUrlPath(routes))` (`server/route-discovery.ts:162`). Each table entry becomes a `DiscoveredRoute` before that call, with its URL built from the mount's directory plus the key, through the same path rules `filePathToRoute` applies to a file. That gives the as-if-a-file rule with no new ranking:

- **An app file at the same URL** merges by method, as `about.stator` and `about.ts` do today. `routes/admin/posts.ts` exporting `POST` beside a mounted `posts` page exporting `GET` is one route. The same method from both is the existing hard error.
- **Params rank as usual.** A mounted `posts/[id]` is `/admin/posts/:id`, so the app's static `routes/admin/posts/new.stator` wins over it, and both beat a catch-all.
- **A root mount** needs nothing special. A site's own `routes/feed.xml.ts` collides with a mounted `feed.xml` like any two files would, and the site resolves it by replacing or nulling the key.

**Per-route artifacts.** An expanded route carries two sources: the mount file that asked for it and the module that implements it. The CSS and island walks (`build/route-css.ts` and library islands) and the offered-events walk start from the module, which already works for package modules because reachability follows package paths. The body limit lookup (`server/body-limit.ts:170`) and head extras read `route.filePath` and assume one file per route, so `DiscoveredRoute` gains a field for the mount file and those lookups use the module. Error messages use both: "mounted by `routes/admin/+mount.ts` from `@indiepub/stator`".

**Tooling.** There is no command that lists routes today; the dev banner prints a count. This adds a listing (a `stator routes` command is the working name) with one line per route: URL, methods, `live`, and source. The dev banner and inspector can draw on the same data.

**What a package has to do**, using IndiePub at `1.0.0-beta.85` as the worked case:

1. **Author the table.** Every route is already its own module (`./pages/*.stator`, `./routes/*`). The table can be generated at the package's build from the walk `shippedMounts()` does at runtime. Entries whose URL differs from the package path need an explicit key: the `admin/posts/{update,destroy,syndicate}` handlers are mounted under `posts/[slug]/`.
2. **Keep the thunks out of the bundler.** Pages ship as source and handlers as tsup output, so a table in `dist` with relative imports would be rewritten. Package self-references (`import('@indiepub/stator/pages/…')`) marked external avoid that and read the same to the static reader.
3. **Test the table against what ships**, so a page cannot be released without an entry. This replaces the per-site `missingMounts` check.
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
- **`[...path].ts` as the mount's file name.** The rest param would never be bound, and the file reads as a catch-all route when it is not one. `+mount.ts` is an unambiguous marker for discovery, the build and the listing.

## Open Questions

- **The export shape.** A default export through `defineMount` was proposed and not confirmed. The wrapper gives discovery a brand to check, type-checks keys and values, and leaves room for options. The alternative is a named `mount` export of a plain object.
- **One reader or two.** Discovery loads route modules at runtime, while the build needs the table without running the app. Either both use the static reader, or runtime discovery evaluates the mount file and a check asserts the two agree. Using the static reader everywhere leaves one source of truth.
- **How far the reader follows.** One hop through an imported const covers the IndiePub case. A package that composes its table from several consts, or re-exports it through a barrel, needs a rule: follow further, or require the exported table to be the literal.
- **Whether a table entry declares its kind.** The November review noted that telling a route from a component by its path is fragile, and package pages live outside any app `routes/` directory. An entry may need to say it is a page. Not rechecked against the 3.1 compiler.
- **A URL served by two modules.** File routing lets `about.stator` and `about.ts` share a URL. A table key maps to one module. tonysull.co had no such case in November 2026, so an array value or a second key form can wait for a real one.
- **Typed keys.** Whether `defineMount` can check that an overriding key exists in the spread table, so a typo adds a route instead of replacing one.
- **Where `null` on an unknown key lands**: ignored, or an error from the reader.
- **The listing's name and home**: a `stator routes` command, a section of `stator check`'s output, or both.
- **Mounts inside mounts.** Whether a package table may itself be assembled from another package's table. Nothing needs it yet.
