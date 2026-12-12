---
title: 'Implementation plan: 3.1, 3.2 and the road to 4.0'
status: ready
created: 2026-11-22
updated: 2026-12-09
area: planning
---

## What and Why

The plan for the next two minors and the major they lead to, with every decision made on 2026-11-22 folded in: what ships in each release, which work runs in parallel worktrees and which in series, and what was parked for lack of evidence. Each feature large enough to need one has its own spec; this file holds the order and the reasons for it.

(The filename says "through 3.3" from the first draft. The 3.3 "cached pages" release no longer exists; see Parked.)

| Release | Theme | What ships |
| --- | --- | --- |
| 3.0.x | patches | `stator dev` ignores `config.events`; a claims read always withdraws derived caching; the build-mismatch reload guard; the layout fingerprint; a fall-through page names its route |
| 3.1 | forms and the wire | refused-dispatch reasons over 4xx, client error-handling hardening, request body limits, `defineDataRoute`, the `reads` rename as aliases, the `node24` hash target, unlisted image widths answered by redirect; plus the fixes from the November review (see [3.1: fixes from the November review](#31-fixes-from-the-november-review)) |
| 3.2 | schemas | event payload schemas: bring your own Standard Schema validator, `warn` by default |
| any | rides the next release when merged | `stator inspect` / `stator viz`, the SEO recipe with `indie-blog`, the "Running scripts" recipe |
| 4.0 | schemas required | every `defineMachine` event has a schema; old `reads` names removed; `method` removed from `defineApiRoute`; 1 MiB default body limit; `zod` removed; root `media/` dir |

Specs:

- [`a-claims-read-always-withdraws-derived-caching`](./a-claims-read-always-withdraws-derived-caching.md) (patch)
- [`a-build-mismatch-reload-is-guarded-against-a-stale-cache`](./a-build-mismatch-reload-is-guarded-against-a-stale-cache.md) (patch)
- [`a-layout-fingerprint-reloads-a-page-whose-ids-no-longer-match`](./a-layout-fingerprint-reloads-a-page-whose-ids-no-longer-match.md) (patch)
- [`a-page-served-by-a-fall-through-names-its-route`](./a-page-served-by-a-fall-through-names-its-route.md) (patch; stacked on the fingerprint)
- [`refused-dispatch-reasons`](./refused-dispatch-reasons.md) (3.1; revised for 4xx)
- [`client-side-event-error-handling`](./client-side-event-error-handling.md) (3.1 hardening and bubbling events; the rest parked)
- [`request-body-size-limits-for-uploads-and-api-routes`](./request-body-size-limits-for-uploads-and-api-routes.md) (3.1)
- [`definedataroute-defines-a-data-route`](./definedataroute-defines-a-data-route.md) (3.1; replaces [`defineapiroute-takes-any-http-method`](./defineapiroute-takes-any-http-method.md), archived)
- [`the-reads-family-rename-ships-as-aliases-machines-on-routes-peers-on-machines`](./the-reads-family-rename-ships-as-aliases-machines-on-routes-peers-on-machines.md) (3.1)
- [`event-payload-schemas`](./event-payload-schemas.md) (3.2, cutover at 4.0; body being revised to its decision record)

Parked, each with a decision record saying why: [`presence-…`](./presence-a-read-over-live-connections-a-debounced-watch-and-the-crdt-boundary.md), [`per-visitor-content-on-a-cached-page-…`](./per-visitor-content-on-a-cached-page-late-routes-request-locals-and-the-load-time-sync.md), [`stator-exec-…`](./stator-exec-run-a-script-with-the-app-s-loader-and-config.md).

## Success Criteria

- Each release ships from `main` with every PR non-breaking; anything that could be breaking has a non-breaking shaping now and an entry in the 4.0 ledger below.
- No release resets sessions more than once, and each reset is stated in a changeset.
- Work in separate worktrees never edits the same region of a file at the same time; where two tracks must touch one file, this plan names which goes first.
- Every new primitive is exercised by an example before release: `registration` for refusal reasons and schemas.
- Nothing ships ahead of evidence. A feature whose motivation is a thought experiment or an unbuilt example is parked with a named trigger.

## Constraints

Three facts about the tree decide the order.

**1. Engine edits reset every session.** The engine hash covers every file under `src/engine/` except `engine/describe.ts`, plus a set of host files (`server/machine-hash.ts`, `ENGINE_CUT` and `ENGINE_HOST`). Any change to them discards every persisted snapshot in every app once on upgrade. So engine-touching work is batched per release:

- 3.1: refusal reasons (engine PR), the rename's engine half, the `node24` target, own-key handler lookup. One reset.
- 3.2: event schemas. One reset.
- New formatters and helpers stay out of `engine/` unless they have to be there (the chart formatters go under `cli/`).

**2. A few files are shared by almost everything.** Tracks that touch them run in series, in this order:

| File | Order of edits |
| --- | --- |
| `server/routing.ts` (`DefineApiRouteConfig`, the route object literal) | any method → body limits → reasons (hosts) → rename (route half) → schemas (doors) |
| `server/http.ts` | cache-bug fixes (`deriveCacheControl`, the `/__sse` build check) → body limits (one early middleware) → the middleware cache rule (the derived header, `query-route.ts` with it) → reasons (`/__events` statuses, log level) → schemas (`/__events` validation, the hand-written envelope check) |
| `server/route-discovery.ts` | `defineDataRoute` (the discovery messages) → islands under `routes/` |
| `engine/types.ts`, `engine/define-machine.ts`, `engine/actor.ts` | reasons (engine) → rename (engine half) → own-key handler lookup → schemas |
| `client/transport.ts`, `client/dispatch.ts`, `client/runtime.ts` | reload-loop guard → client reads 4xx bodies → hardening → reasons (client) with bubbling events |

Config plumbing (`src/config.ts`, `server/create-app.ts`, `server/dev.ts`, `server/dev-native.ts`, `cli/commands/start.ts`, `cli/commands/dev.ts`) is touched by body limits (`requests`) and schemas (`events.schemas`); the second to land rebases adjacent lines. `server/index.ts`, `tests/server-barrels.test.ts`, `reference/server.md` and `ROADMAP.md` are edited by every track; expect trivial conflicts.

**3. The example sweep is the last thing in 3.1.** The rename's third PR rewrites every example route, and `create-stator` fetches `examples/` from `main` while pinning the published version, so the sweep lands after 3.1 is on npm and before any new example work starts. It is regenerated by script, never rebased.

## Approach

### Now: patches

- **`stator dev` ignores `config.events`** (one line): `cli/commands/dev.ts` never passes `config.events` to `createDevApp`, so `events.gate` and `events.maxBytes` are ignored under `stator dev` (`start.ts` passes them). Ship it first so no feature branch carries it.
- **The two cache bugs**, both confirmed on 2026-11-22 with runnable tests (see Confirmed bugs below). They are patch-level and come before 3.1 in `server/http.ts` and `client/runtime.ts`. Fixes chosen 2026-11-22, each with its own spec: any claims read withdraws the derived header; the client guards the build-mismatch reload with a growing delay. Live pages stay cacheable.

### Confirmed bugs

Reproduced in an isolated worktree (`.claude/worktrees/agent-a2b1f92db79560741`, tests uncommitted under `packages/stator/tests/repro-*.test.ts`, `tests/fixtures/cdn-repro/` and `browser-tests/repro-stale-reload.mjs`). tonysull.co runs behind Cloudflare with CDN caching, so both apply to a real deployment.

**1. A page that peeks claims is marked `public` for everyone.** `readClaims` (`server/session.ts:64-66`) withdraws the cacheability proof only when claims are defined, so the anonymous render of a claims-peeking page goes out as `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=300` with no `Vary` and no cookie. The proof is true of that response and false of the URL: a shared cache may serve the stored anonymous HTML to a signed-in visitor.

- In every variant the signed-in visitor gets the anonymous page, with no error, for up to `s-maxage` plus the stale window.
- When the two renders allocate different slot or element ids (a plain `claims ? <a/> : <b/>` or `claims && <i/>` with machine bindings in an arm and shared bindings after it), patches computed for the signed-in render land on the wrong elements of the anonymous HTML. The repro shows "Total: 42" where the total is 7. `when()`/`match()` arms are id-scoped and miss safely, with a console warning.
- It does not need a live page: a non-live page gets the same mis-targeted patches on every `/__events` response.
- It is not a cross-user leak: the misplaced data comes from the visitor's own session.
- Not tested: a component chosen by claims.

Fix candidates: **Chosen: (a).** (a) withdraw the proof on any `readClaims` call, whatever it returns: about three lines, the only complete header-level fix, and claims-peeking pages lose derived caching; (b) `Vary: Cookie` on those pages: correct by the RFC, depends on the cache honouring it, and wrecks the hit rate; (c) lower `.stator` ternaries and `&&` into arm-scoped ids, as defence in depth; (d) stamp a layout fingerprint and refuse to patch on mismatch.

**2. A CDN-stale live page reload-loops after a deploy.** On a build-id mismatch `/__sse` sends a `reload` directive (`server/http.ts:564-568`) and the client calls a bare `location.reload()` (`wire/apply.ts:121-123`) with no guard. Live pages that read only app machines are CDN-cacheable, build id included, and `stator build` mints a new id every time (`build/build.ts`), so a cache that keeps serving the old HTML loops the tab: 25 of 25 reloads in happy-dom (the test's cap), and 217 page loads in 5 seconds in real Chromium behind a proxy that ignores request directives. A cache that honours the reload's `Cache-Control: max-age=0` ends it after one reload. Cloudflare does not: tonysull.co's zone answered `HIT` to requests carrying `max-age=0` and `no-cache` on 2026-11-22. The loop lasts until the edge entry expires. Non-live pages are not affected.

**Chosen: (b) alone**, since (a) would take every page of a site whose public pages are all live out of the edge cache. Fix candidates: (a) do not derive `Cache-Control` for live routes: one line, and live pages lose edge caching; (b) a client loop guard keyed on build and path in `sessionStorage`, with the handshake reload made distinguishable from other reloads: 20–30 lines; (c) a cache-busting navigation; (d) derive the build id from build content so a no-op redeploy does not trigger it; (e) purge the CDN on deploy, as documentation.

### 3.1: four lanes

```mermaid
graph LR
  subgraph "Lane A: routes (one worktree, in series)"
    A1[any method S] --> A2[body limits M] --> A3[body limits docs S]
  end
  subgraph "Lane B: engine (one worktree, in series)"
    B1[reasons: engine S] --> B2[rename: engine half M] --> B3[node24 target XS]
  end
  subgraph "Lane C: client (one worktree, in series)"
    C1[client reads 4xx bodies S] --> C2[hardening S]
  end
  subgraph "Lane D: CLI and docs (parallel, any time)"
    D1[inspect / viz M]
    D2[Running scripts recipe S]
  end
  A2 --> J1[reasons: hosts and wire M]
  B1 --> J1
  J1 --> J2[reasons: client refusals + bubbling events S]
  C2 --> J2
  J2 --> J3[reasons: typed vocabulary S-M] --> J4[reasons: registration + docs M]
  A2 --> E1[rename: route half M]
  J1 --> E1
  A1 --> D3[SEO recipe + indie-blog S-M]
  J4 --> R[release 3.1]
  E1 --> R
  B3 --> R
  R --> S[rename: example sweep L, scripted]
  D3 --> S
```

- **Lanes A, B and C start together** and share no files. Lane D runs beside all of them.
- **Reasons (hosts and wire)** is the join: it needs Lane A's `routing.ts`, `http.ts` and `api-route.ts` edits merged and Lane B's engine PR merged.
- **Reasons (client)** then needs Lane C, since it builds on the transport that reads 4xx bodies.
- **Rename (route half)** follows reasons in `routing.ts`; it and the rest of the reasons stack touch different files and run in parallel.
- **Reasons (typed vocabulary)** is the droppable PR if 3.1 runs long.
- **The SEO recipe** merges before the sweep, which rewrites the `indie-blog` routes it adds.

What each piece is, as decided:

- **Client reads 4xx bodies** (Lane C): `postEvent` parses the JSON body of a non-2xx `/__events` response instead of discarding it, so the server's 400 / 403 / 413 messages reach app code. A refusal is detected by its body, not the status alone: a 422 with no `refusal` object is a failed request.
- **Hardening** (Lane C): `dispatch()` never rejects (a malformed body rejects it today); each patch applies in its own `try`, so one throwing patch no longer drops the rest of its batch and the directives, and a `stator:patch-error` window event reports it; island dispatches show in the inspector.
- **Refusal reasons**: a guard calls `helpers.refuse(code, { message?, issues? })`, which returns `false`; `send()` returns `{ committed, refusal? }`; API-route `dispatch` and `dispatchToApp` carry it. A reason is transient data on the result, never machine state. **A response carrying a refusal is a 422**; a bare `committed: false` stays 200. `DispatchResult.ok` is `true` for a 422 refusal. The replay cache stores the status with the body (it hardcodes 200 today). A 422 on `/__events` logs at `debug`, not `warn`.
- **Bubbling failure events**: `stator:dispatch-refused` (new) and `stator:dispatch-error` fire from the element that sent the event and bubble, so any ancestor can act as a boundary and `window` listeners keep working. Chosen now because moving a public event's target later is breaking.
- **Body limits**: `requests: { maxBodyBytes }` in config and `maxBodyBytes` on a command route; a `Content-Length` pre-check plus a counting stream; 413. No default in 3.1 (one warning per route over 1 MiB); 1 MiB at 4.0.
- **`defineDataRoute`**: a data route's own definer with no `method` field, building the same definition as `defineApiRoute({ method: 'GET' })`, which is `@deprecated` on that overload only; `method` is removed from `defineApiRoute` at 4.0. Replaces "any method" (`method?: CommandMethod` on command routes), closed 2026-11-27.
- **Rename**: `Stator.machines([...])` and `machines:` on routes, `peers:` and `helpers.peers` on machines; both halves in 3.1; old names `@deprecated` and reported by `stator check`, removed at 4.0. No runtime warning: the dev server's once-per-process line was cut on 2026-11-27, because it needed every definition to record which spelling declared it. Internal field names stay until 4.0. One type-level break is accepted: a test that hand-builds `{ reads: stub }` helpers. No shipped codemod.
- **`node24` target**: one literal in `machine-hash.ts`. Measured on seven apps, outputs are byte-identical at both targets; only machines using syntax esbuild rewrote for Node 20 get a new hash.
- **`stator inspect` / `stator viz`**: import the app's machine modules (documented: this runs their top-level code), with no config load and no server. `stator check` stays static.

### 3.1: fixes from the November review

Added 2026-11-27. A nine-part review of the framework was written on 2026-11-21 against a tree from before 3.0.0, and rechecked against `main` at 3.0.4 on 2026-11-27: of 137 findings and sub-findings, 25 were fixed (most by the 3.0.0 hardening work), 17 partly, and 94 still stood, 13 of them rated high. None was on the roadmap. `main` already carries minor changesets, so the next release is 3.1.0 and there is no 3.0.x to put them in: the ones below ship in 3.1 as patch-level changesets. Each has a short spec of its own, written with the fix, and each brings the test whose absence let it through.

| Fix | Files | Runs |
| --- | --- | --- |
| A trust marker cannot be forged by a parsed JSON value | `template/` | beside wave 1 |
| A static attribute value reaches the browser as written (`"`, `${`, a backtick) | `compiler/lower.ts` | beside wave 1 |
| An `after` delay longer than the platform timer maximum fires on time | `server/timers.ts` | beside wave 1 |
| A failed app-store write while settling an app entry effect is logged, not fatal | `server/effects.ts` | beside wave 1 |
| `#` subpath imports resolve in the build as they do in dev | `build/` | beside wave 1 |
| Handler lookup uses own keys only | `engine/actor.ts` | on the engine stack, after the `node24` target |
| The derived `Cache-Control` and middleware (below) | `server/http.ts`, `server/query-route.ts` | after body limits, before reasons (hosts) |
| An island component under `routes/` is not loaded as a route | `server/route-discovery.ts` | after `defineDataRoute` |

**The middleware cache rule**, decided 2026-11-27. Three changes to the derived header, on pages and data routes alike:

- A `Cache-Control` already on the response, from middleware or the handler, is never overwritten. The config reference has always said a hand-set header wins.
- A request that carries `Authorization` never gets a derived header.
- A data route's 3xx is not marked `public`; the page path already stops at 2xx. The two copies of the rule become one.

Tracking every header and cookie read made in middleware was considered and rejected: it would withdraw caching from any site whose middleware reads a cookie for analytics. Middleware that gates on a raw cookie sets `no-store` itself, and with the first change that is honoured. A `claims()` gate has been safe since 3.0.4.

**What the engine fix costs.** Own-key lookup is one line in `engine/actor.ts`, and an engine edit resets sessions, so it is stacked on the engine lane and goes out with 3.1's one reset. The timer, effect, template, compiler and build fixes are outside the engine hash.

**Left out of 3.1**, each recorded in the roadmap under Runtime correctness with what it waits for:

- A re-entrant send (an emit listener sending back into the same actor) leaves state, timers and entry effects out of step. It needs a design (queue a send made during a send), and it is an engine edit, so it rides 3.2's reset.
- A live page bound only to a derived machine gets no patch when the session machine it reads changes. Design first.
- Moving a keyed row re-runs an island's `setup()`. Design first.
- Template syntax errors are never checked by the compiler. Large; needs its own spec.
- The `registration` and `indie-blog` starters. Not tied to a release, since scaffolds fetch examples from `main`; any fix must still run on the published version.

Droppable if 3.1 runs long: the island-under-`routes/` fix, after the typed vocabulary.

### 3.2: event schemas

One track, in series, starting while the tail of 3.1 is open (its first PR is new files and types):

- Events are declared with `events({ TYPE: schema | null })`; the type is inferred from the map.
- **Bring your own Standard Schema validator.** Stator ships no built-in and re-exports no vendor. Valibot is the default in docs and scaffolds and is an app-level dependency only.
- Validation runs once, where an event enters from outside: `/__events`, API-route `dispatch`, `dispatchToApp`. A failure is a 422 with `refusal: { code: 'invalid', issues }`, on the 3.1 channel.
- An event the browser may not send is declared `serverOnly<T>()` (typed, no validator: effect completions, timers, emit deliveries) or `serverOnly(schema)` (validated when a handler dispatches it). Both are refused at `/__events` as `serverOnly` events are today. There is no `unchecked<T>()`; a machine moves to `events()` whole.
- `events.schemas` defaults to **`warn`** in 3.2: dev boot lists every event without a schema. `stator build` and `stator check` do not import machines in 3.x; how they enforce the requirement is decided with 4.0.
- Stator's one use of `zod` (the event envelope) becomes a hand-written check.
- Schemas are stripped from machines an island runs with `use()`, so a validator ships to the browser only when island code uses a schema as a value.
- `registration` and `desksmith` move to schemas in the same release.

The PR breakdown is in the spec, revised to this record on 2026-12-10. The validator choice was reconsidered then and kept. Decided 2026-12-12: a schema edit resets that machine's sessions and a validator release short of a major does not (the spec's "Session resets"); the work is in the strip PR, and PR 1 does not wait on it.

### 4.0: the ledger

4.0 is planned, and its reason is that every event on a `defineMachine` machine must have a schema. It carries:

| Cutover | Shipped non-breaking in |
| --- | --- |
| `events.schemas: 'require'`; `{} as Events` and `unchecked<T>()` removed (client-only `machine()` machines exempt) | 3.2 |
| Old `reads` names removed; internal fields renamed | 3.1 |
| 1 MiB default request body limit | 3.1 |
| `method` removed from `defineApiRoute`; a `GET` export comes from `defineDataRoute` | 3.1 |
| `zod` removed from `package.json` | 3.2 |
| Root `media/` convention dir | 2.11 |

The full ledger, with candidates and open decisions, is in [`ROADMAP.md`](../../ROADMAP.md#40-ledger). One candidate was added on 2026-11-22: a route's 404 becomes final, with an explicit hand-off to a catch-all. A second was added on 2026-11-28: every file under `routes/` exports a route and a `_` prefix opts a file or directory out; its 3.x form is a warning from dev boot and `stator check`, which can reuse the warning path the rename's route half adds, and is not built yet.

### Sequencing summary

| Can run in parallel | Must run in series |
| --- | --- |
| Lane A (routes) ∥ Lane B (engine) ∥ Lane C (client) ∥ Lane D (CLI, docs) | cache-bug fixes → the 3.1 lanes that share their files |
| reasons (client → vocabulary → docs) ∥ rename (route half) | any method → body limits → reasons (hosts) → rename (route half) |
| schemas PR 1 ∥ the tail of 3.1 | reasons (engine) → rename (engine half) → `node24` target → own-key handler lookup |
| the review fixes outside the shared files (trust markers, attribute emit, timers, effects, `#` imports) ∥ everything | body limits → the middleware cache rule → reasons (hosts) |
| | client reads 4xx → hardening → reasons (client) |
| | 3.1 published → rename sweep → example work for 3.2 |
| | reasons merged → schemas at the doors |

At most four worktrees are busy at once on the planned 3.1 features (routes, engine, client, CLI/docs) and one in 3.2. The review fixes that share no files with them each take a worktree of their own.

**2026-12-12.** The mount-files spec is abandoned and archived; packages that ship many routes generate their mount files instead, so nothing is added to 3.x for it.

**Where 3.1 stands, 2026-12-10.** Closed: the `stator-vscode` publish and the landing redeploy are both done, and the mount-files spec (#319) is merged as a 3.x candidate with no release.

**Where 3.1 stands, 2026-12-09.** 3.1 is released: `@statorjs/stator` 3.1.0 and `@statorjs/language-server` 0.2.5 are published, with the Version PR (#280) merged. Merged since the note below: wave 2 (#298 to #304: the middleware cache rule, reasons in the hosts and on the wire, the island-under-`routes/` fix, the rename's route half, client refusals, bubbling dispatch events), wave 3 (#305 to #307: the "when an event does not go through" docs, the typed `refusals:` vocabulary, the registration starter), the pre-release review fixes (#308 to #313) and the shortened changesets with the linking changelog generator (#314). After the release, the root changelog story (#316) and the example sweep to the 3.1 names (#315) merged. Still to confirm for 3.1: the `stator-vscode` 1.4.3 publish and the landing redeploy. The SEO recipe that was to land before the sweep is not built and rides a later release. The four design-first highs (island re-setup on move, engine re-entrancy, live updates through a peer machine, template syntax errors) are still open.

**Where 3.1 stands, 2026-11-28.** Merged, waiting for the release: all of wave 1 (#283 to #297). That is body limits and their docs, `defineDataRoute` (it replaced any method, #282, closed); reasons in the engine, the rename's engine half, the `node24` target, own-key lookup; client reads 4xx bodies (with `DispatchResult` as a union on `ok`), hardening; and the review fixes for `match()`, long `after` delays, app-effect store failures, trust markers, `#` imports and static attributes. Being built, three worktrees: the middleware cache rule then reasons (hosts and wire); the island-under-`routes/` fix and the rename's route half with `stator check` reporting deprecated uses; the client follow-ups (`peers` in `client/use.ts`, its `send` type, inspector labels), client refusals, and bubbling events. Not started: the typed vocabulary, `registration` and docs for reasons, and one PR that shortens the 3.1 changesets and moves the changelog to PR links. Open, undecided: a GET route that may dispatch (OAuth callbacks, confirmation links), which `recipes/sealed-state.md` shows with a sample that cannot work; a 4.0 candidate is to let a command route be exported as `GET`.

## Parked

Each of these was specced or planned on 2026-11-22 and then parked for lack of evidence. The trigger is what would bring it back.

| Item | Why parked | Trigger |
| --- | --- | --- |
| Presence, with `planning-poker` | Motivation was the July thought experiment and an example that does not exist; no app has stepped outside the framework for it | A real app needing who-is-here. The smallest piece is the registry read (`presence.sessions()`) alone |
| Late routes, the load-time sync, request locals, the marker cookie | Evidence is Stator's own demo store and landing page; the design is large and unprototyped | A real storefront needing cached pages with a per-visitor region. The island recipe is the answer meanwhile. Note the open question below: bug 1's fix may revive part of this |
| `stator exec` | The gap was documentation and is closed; Node 24's `--env-file-if-exists` plus `--import @statorjs/stator/register` covers it | A real script needing the resolved config or what `boot.ts` sets up |
| `data-stator-failed` attribute | No example has asked for it; it can show only a generic message | An example with no islands wanting failure feedback |
| A built-in validator | A validator at the wire is a security boundary best left to a mature library; hello-world needs none | Evidence before 4.0 that bringing one is a real burden |
| Claims readable in layouts and components (the Admin link) | With the claims-caching fix, a layout that reads claims makes every page using it uncacheable; the link can be dropped instead | A layout needing per-visitor data that cannot be dropped. Options then: accept uncacheable pages, an island fetching a small data route, or the late-route sync |
| Connection-state UI, session-expiry signalling, a route-level error page | Separate designs, split out of client error handling | Their own design round. Known problems: a session that expires gives no signal; a build-mismatch reload discards typed input |

## Alternatives Considered

- **Put the rename in 3.2 with schemas.** Both releases reset sessions anyway. It lost because every example and doc written in between would use the old names and be swept later.
- **One worktree per feature for 3.1.** Refusal reasons, body limits, any method and the rename all add a field to the same interface and object literal in `routing.ts`; separate worktrees would mean hand-merging the same lines repeatedly.
- **Answer a refusal with HTTP 200.** The first draft did, to get past a client that discards non-2xx bodies. The client is fixed instead.
- **A wire-only schema requirement at 4.0.** It needs a coverage calculation over the event gate's offered list, which is by event type and not by machine, so it gives false positives on shared names. Requiring every event to have a schema needs no line.
- **Ship presence's registry read alone.** Smaller than the full design and enough to avoid a client heartbeat, but still ahead of any app asking for it.

## Open Questions

- **Claims in layouts: parked.** Decided 2026-11-22: the Admin link can simply go from the site footer, so nothing is built for it. The chosen answer to the IndiePub Admin link was to let a layout call `Stator.request.claims()` as a route can, "under the existing 2.12 caching rule". That rule was the bug, and with the fix a layout that reads claims makes every page using it uncacheable, which is the outcome the parked late-routes design existed to avoid. Options to weigh when this is picked up: accept uncacheable themed pages for sites that want the link; an island that fetches a tiny data route; or the late-route sync, which this is now real evidence for.
- **Session change under an open tab: confirmed 2026-11-22; patch specced** ([`a-layout-fingerprint-…`](./a-layout-fingerprint-reloads-a-page-whose-ids-no-longer-match.md)). The three patches are layered and all needed: the claims fix makes the cache header true, the fingerprint stops patches being applied to a mismatched page, and the guard makes both reloads safe behind a stale cache. Order: guard, then fingerprint; the claims fix is independent. A tab holding a page rendered under one session state gets patches computed under another, with no cache involved: sign-in in another tab (the rotated session's reconnect), claims set without rotation (the tab's own `/__events` response), sign-out, and Back after sign-in (a real bfcache restore, and the HTTP-cache re-show). Reproduced at server level, through the real applier, and in Chromium (`.claude/worktrees/agent-a4eac046b30ad0bf7`, `tests/repro-session-shift.test.ts`, `browser-tests/session-shift.mjs`, uncommitted). The cause is positional ids: a plain conditional or a component choice on any value that differs between the page GET and a later baseline render shifts the ids after it. `when()`/`match()` arms never misland, and `when(read(machine, …))`, the `with-auth` pattern, converges fully. It is not claims-specific and the claims-caching patch does not close it. Leading fix candidate: a layout fingerprint in the page, echoed on `/__sse` and `/__events`, with a reload on mismatch that goes through the build-reload guard; plus a compile-time diagnostic steering such branches to `when()`.
- **A page served by a catch-all is patched from the wrong route: confirmed 2026-11-22; patch specced** ([`a-page-served-by-a-fall-through-names-its-route`](./a-page-served-by-a-fall-through-names-its-route.md)). `/__sse` and `/__events` take the first route matching the path where GET falls through a 404. The fingerprint branch exempts 404 renders until this lands.
- **The event gate is by event type, not by (machine, type).** Tightening it is future work, independent of schemas.
- **Should "client reads 4xx bodies" ship in a 3.0.x patch?** A tab opened before the 3.1 deploy runs the old transport and reads a 422 refusal as "couldn't send". Nothing commits wrongly, and shipping the client change a release ahead narrows the window. It adds a field to `DispatchError`, which is a minor by the book.

## Implementation Notes

How this plan was made: five planning passes ran in parallel on 2026-11-22, one per feature area, each reading the code and writing a spec; the owner then walked through thirteen decisions, which parked three of the five areas' main features and reshaped the other two. Follow-up passes wrote the client error-handling spec, revised the reasons spec for 4xx, and reproduced the two cache bugs. Experiments run: the `node20`/`node24` byte comparison across seven apps; a body-limit prototype over a real socket on Hono; the two bug reproductions (happy-dom and real Chromium).

Loose ends across specs:

- Samples in the 3.2 spec use `Stator.reads` and `reads:`. Once the rename is in, they use the new names.
- `peers` means the machines a machine may consult; nothing else should take the word.
- The agent-tools spec plans a TypeScript-checker pass to extract event schemas. With schemas declared, the JSON Schema comes from the vendor's Standard JSON Schema support where it has one; update that spec when schemas land.
- The register spec (`stator-register-…`) is stale in three places (it says `stator test` spawns Vitest, names `module.register`, and describes a `dev-vite.ts` that no longer exists). Close it with a docs-only PR.
- `WIRE.md`'s error table lists only 400 and 404 today; the reasons work rewrites it.
- `wire/apply.ts`'s comment says a patch "can't land on the wrong content"; bug 1 shows that holds only for `when`/`match`/keyed scopes.
- The image-caching spec says tonysull.co deploys without a caching CDN. It runs behind Cloudflare with caching on.
- Several specs for shipped work still say `draft`.

PR lists with touched files and tests are in each spec's Implementation Notes. For the items without a spec:

- **`stator inspect` / `stator viz`** (one PR, M): `cli/run.ts`, `cli/node-env.ts`, new `cli/commands/inspect.ts` and `viz.ts`, new `cli/chart.ts` for the text and Mermaid formatters, docs in `reference/cli.md`. Both call `discoverMachines` then `describeMachine`. With no argument, `inspect` prints a table and `viz` a Markdown document with one diagram per machine; `inspect --json` for tooling. A name matches the machine's `name`, then the file stem, with an error listing valid names. Machine-level handlers render as a note, not as an edge from every state. The engine has flat states only, so no composite states.
- **SEO recipe** (one PR, S–M): new `recipes/seo-for-your-site.md`; `indie-blog` gains `routes/robots.txt.ts`, `routes/sitemap.xml.ts`, `revision` on its three feeds, `JsonLd` on posts, head props on its layout, and a test; `guides/api-routes.md` and `reference/server.md` document `revision`, which is undocumented outside the changelog. The head-prop threading it exposes is logged as evidence for `Stator.head`, which is not built now. Lands after any method (shared docs files) and before the rename sweep.
- **"Running scripts" recipe** (one PR, S, docs only): `node --env-file-if-exists=.env --env-file-if-exists=.env.local --import @statorjs/stator/register <script>` with a seed example, and `build.include: ['scripts']` for production.
- **`node24` target** (one PR, XS): `server/machine-hash.ts`, the `target` in the shared `MEASURE` options. No test pins a hash. Changeset: "Machine hashes are measured for a `node24` target, matching the Node floor. A machine whose code uses syntax esbuild rewrote for Node 20 (an import attribute, for example) gets a new hash, and its persisted sessions start fresh once on upgrade. Most machines hash the same as before."
