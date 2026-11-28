---
title: 'An island under routes/ is not a route'
status: shipped
created: 2026-11-28
updated: 2026-11-28
area: server
---

## What and Why

An app that keeps a client component next to the page that uses it (`routes/blog/like-button.stator`, imported by `routes/blog/[slug].stator`) works in `stator dev` and builds, then `stator start` exits with `stator start: customElements is not defined`.

The build compiles every `.stator` to a sibling `x.stator.ts`, and for an island it also writes the browser entry `x.stator.client.ts` beside it, so `dist/routes/` holds one. Route discovery (`walkRouteFiles` in `packages/stator/src/server/route-discovery.ts`) takes every `.ts` under `routes/` and imports each one to read its exports. The browser entry defines custom elements at top level, so importing it in Node throws and boot dies. Dev never sees the file: it loads `.stator` sources, and the island's module exports no `GET`, so discovery skips it as a utility.

Found in review 2026-11 (06-F1); rechecked against main at 7780195 (still present; the message changed from `HTMLElement is not defined` after #236).

## Success Criteria

- `stator dev` and `stator build` + `stator start` both serve a page that imports an island kept under `routes/`, with the island's script, and give the island no URL.
- Route discovery never imports a `x.stator.client.ts` file.

## Constraints

- Patch release. No API change, no change to the build's output layout.

## Approach

`walkRouteFiles` skips any file named `*.stator.client.ts`, the name the build gives a component's browser entry. The compiled island module `x.stator.ts` is still loaded and skipped for exporting no route, exactly as its `.stator` source is in dev, so dev and start agree.

Docs: `guides/routing.md` says a file under `routes/` that exports no route (a helper or a component, a client component included) gets no URL and works as an import.

## Alternatives Considered

- **Emit client entries outside `routes/` in dist.** Cleaner layout, but it moves a file the island walk, the offered-events scan and `isIslandShell` all find beside its module, for the same result. The review offered it as the better option; the skip is the smaller one.
- **Skip every `*.client.ts`.** Would also hide an app's own route named `x.client.ts` (URL `/x.client`). The suffix the build writes is enough.

## Implementation Notes

One PR, S.

- `packages/stator/src/server/route-discovery.ts`: `CLIENT_ENTRY_SUFFIX`, skipped in `walkRouteFiles`.
- `packages/stator/tests/island-under-routes.test.ts`: an app with `routes/page.stator` importing `./like-button.stator` (an island); `stator dev` serves `/page` with the island script and 404s `/like-button`; `stator build` writes `dist/routes/like-button.stator.client.ts` and `stator start` does the same as dev; `discoverRoutes` over a directory holding a throwing `w.stator.client.ts` never loads it.
- `apps/docs/src/content/docs/guides/routing.md`: one paragraph.
- Changeset, patch.
