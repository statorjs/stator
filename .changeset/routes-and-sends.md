---
"@statorjs/stator": major
---

Five rules that were loose are now firm, and a page can end early.

**A route's 404 is final.** A GET is answered by the first route that matches and takes it, and a 404 no longer falls through to a catch-all. A page's 404 is shown by `routes/404.stator` when the app has one, and by the route's own markup when it has none. A data route's 404 is its own response either way.

**`pass()` hands a request to the next route.** A route that finds the request is not its own to answer calls `Stator.response.pass()` in a page, or `pass()` from a data route's helpers. Nothing after the call runs, and the next route that matches the path is tried. When every route passes, the request is not found. A route that relied on its 404 falling through to a catch-all calls `pass()` there instead.

**A page can stop without markup.** `Stator.response.notFound()` sets the status to 404 and stops the route, and a `return` with no value in a route's frontmatter ends it under whatever status it set, which is how a page answers a redirect too. Both read well after `return`: `if (!post) return Stator.response.notFound()`. Setting `Stator.response.status = 404` and going on to render still works, for a route that draws its own not-found markup.

**`Stator.response.redirect(to, status)` sends the visitor somewhere else and stops the route.** The status is said each time, 302 for a move that may change and 301 for one that will not, with 303, 307 and 308 taken too. The target is typed as a path on this site: a string written in place that starts with `/`, or what `safeLocalPath` returns, which is now typed `LocalPath`. A value from the request is a type error until it has been through `safeLocalPath`, and an external URL is one without `{ external: true }` as a third argument, so both are caught in the editor and by `stator check`. A target that would leave the site and got past the types throws.

**Every file under `routes/` is a route.** A file that exports none stops the app at start and names the file, where it used to be skipped and its URL a 404 with no explanation. A file or directory whose name starts with `_` is never loaded and never a route, so a helper or an island that has to sit beside a route is named `_helper.ts`. A route file named `_x.ts` no longer serves `/_x`.

**A machine's `send` outside a render throws.** In a template it describes an event for the page to send. Called anywhere else on the server it used to send outside the dispatch path, so nothing was saved and no page was told. Server code sends with `dispatch` in a command route, `dispatchToApp` for an app machine, and `emit` with `subscribes` between machines.

**An attribute spread refuses `srcdoc` and the runtime's own attributes** (`data-stator-*`, `data-event-*`, `data-slot`, `data-ref`), with an error. `style` and `class` spread as before.
