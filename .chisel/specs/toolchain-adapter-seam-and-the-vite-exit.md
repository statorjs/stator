---
title: Toolchain adapter seam and the Vite exit
status: shipped
created: 2026-08-15
updated: 2026-12-20
area: tooling
---

## What and Why

Stator's dev/build toolchain has a **two-layer split**: `stator dev` runs `tsx` (or the new CLI loader) as the OUTER process, which embeds Vite as an INNER middleware to compile `.stator`/routes. The split is a *module-graph fence*, not a directory: a file imported from both sides gets two transformed instances with divergent state — the documented `dispatchToApp` dual-instance trap, generalized. Production is already single-domain (plain TS, no server-side Vite; Vite only bundles client islands). So it's **dev** that is dual-domain.

Two concrete pains trace to the fence: no `.env` story (server secrets have no uniform home across the tsx/Vite boundary), and a reload gap (a `tsx`-side restart fires no browser reload, so a changed DOM↔slot-ID contract silently breaks patches). And the deeper structural issue: you can't tell which side of the fence a file is on without tracing its import path.

This spec records the decision to **exit Vite** and the disciplined path there — an adapter seam that keeps the core toolchain-agnostic, a phased migration (D → E), and the release sequencing that carries it. Full reasoning trail (options A–E, buy-vs-build, divergence roots) lives in the working memory `project_dev_tsx_vite_reload_gap`; this is the durable in-repo record.

## Success Criteria

- The core (`compile()`, Hono server, wire, scoped CSS) imports **nothing** from Vite — proven by a seam so an esbuild adapter could feed the same core the same inputs/outputs.
- The dev-server fence is gone: the server runs in dev exactly as in prod (native TS, no `ssrLoadModule`), so no dual-instance class and zero server dev/prod divergence.
- Raw-TS server packaging is kept (a 1.0 decision): `.stator` compiles to inspectable `.stator.ts`; validation (`stator check`) is decoupled from compilation.
- The Vite dependency is removable as a **one-impl swap** (island bundling Vite→esbuild), gated on evidence, not a rewrite.

## Constraints

- **Sole-maintainer robustness.** The one real counter to owning the pipeline is the dev-server long-tail (paths/symlinks/monorepos/sourcemaps/watch). It is materially smaller now: Node does native TS strip (unflagged 23.6, LTS 24) + native watch, and Stator's **server-canonical, no-HMR** shape means the dev loop is recompile→hard-reload, not incremental HMR. Owned surface = compiler + thin glue (CLI, loader hook, watch loop); heavy lifting stays Node's + esbuild's.
- **Non-breaking to app code.** The end state changes the dev/build ENTRY + scaffold, not app source. Ships via major-cutover-pairing.
- **Evidence-gated endpoint.** E (drop Vite) is committed only after Spike 1 (below) shows esbuild island bundling is acceptable.

## Approach

### The options frame (A–E), and why D→E

- **A** status quo — tsx-outer dev + plain-TS prod. The fence bugs.
- **B** Vite-*outer* dev — fence gone, but moves the server *into* Vite (wrong direction for an exit) and keeps a dev/prod execution difference.
- **C** full Vite dev+prod — one compile path, parity, but **loses raw-TS** and makes Vite load-bearing in prod. Rejected (raw-TS is a 1.0 decision).
- **D** don't run the server through Vite at all — dev compiles `.stator` → the real `.stator.ts`, runs it under native/tsx *exactly like prod*; Stator owns the watch→compile→reload loop; **Vite only bundles islands**. Fence gone, zero server divergence, raw-TS kept. "E minus the last step."
- **E** drop Vite entirely — esbuild bundles islands too. The whole fence/divergence/dual-instance class dissolves; one toolchain; lighter deps. Most Stator-aligned (Vite optimizes for the client-heavy, shared-module-graph, HMR world Stator's architecture avoids).

**Decision: endpoint E, reached via D.** B is skipped — it points *into* Vite. D is the concrete next step (delivers the fence fix + raw-TS + dev==prod now) and is a strict prefix of E; the only remaining step is swapping the island bundler.

### The adapter seam (what makes the endpoint a swap, not a fork)

Define a toolchain-adapter interface — `compileAndServe` / `bundleIslands` / `emitProd` — with Vite as impl #1 and esbuild as impl #2. The core never imports Vite; "lean into Vite" would only ever mean *deepen the adapter*, never couple the core. Success test: an esbuild adapter later feeds the same core identical inputs/outputs. Isolating island bundling behind `bundleIslands` is what lets D ship with a Vite island-bundler and E swap it in one place.

### Two decision locks (not one gate)

- **Lock 1 — the seam.** Committed at the *start* of the dev-pipeline work. Endpoint-agnostic; built identically whether islands end up Vite or esbuild.
- **Lock 2 — drop Vite (E).** Committed at the *tail* of the dev-pipeline work, at the D→E step. Deferrable without penalty — the seam makes it a one-impl swap, and deferring only means carrying the Vite *bundler* dep a little longer (the fence, two-compile-paths, and dev/prod server divergence all already died in D).

So the toolchain choice never blocks the *start* of the pipeline work — only Spike 1 evidence must precede shaping the seam.

### Deciding spike (runnable now — independent of config/middleware work)

- **Spike 1 (do first):** bundle a real multi-island example with esbuild `splitting: true`; compare total + shared-chunk bytes against the current Vite build (does the runtime dedupe across islands, or duplicate per island?).
- **Spike 2 (only if needed):** prototype a robust esbuild watch→compile→native-reload+serve loop for Stator's forgiving (no-HMR) shape.

Gating metric = **seam cleanliness + acceptable island bundles**, not the endpoint label.

### Ecosystem lock-out, re-examined (2026-08-19)

The main fear about dropping Vite is losing its client-island plugin ecosystem. Examined against the three asks devs actually raise, it mostly dissolves — because Stator is server-first and Vite already never touches server templates in prod, the "ecosystem" E forecloses is only the *deliberately-thin* client-island layer, and the concrete asks resolve to non-bundler mechanisms:

- **Image optimization** → a runtime server endpoint (a generic image route taking options as query params, cached with the ETag/304 conditional-GET Stator already ships), NOT a build-time plugin. Vite plugins were never the tool for the *server* version of this, and image state lives on the server anyway.
- **WASM** (viz libs, Squoosh-style in-browser codecs) → asset handling, not transformation. Vite's WASM support decomposes into: emit+hash the `.wasm` and rewrite its URL (esbuild's `file` loader + the `new URL(import.meta.url)` idiom cover it), a trivial `?init` fetch/instantiate helper, and correct `application/wasm` dev MIME. The one rough edge is Worker-hosted WASM (Squoosh's shape) — esbuild handles the URL idiom with more manual wiring. WASM needs the bundler's built-in *asset* handling (esbuild has it) + web-standard APIs (framework-agnostic), NOT a third-party plugin. Forward: the WASM ESM-integration proposal drops the bundler from the path once browsers ship it.
- **Tailwind** → a file-scanning global-CSS generator, decoupled from the module graph (it works with Rails/Django/PHP for this reason). Pointed at source globs (server templates *and* islands), it emits one stylesheet Stator links in every head — the exact slot `components.css` already uses [**2026-10-02**: that slot is now per-route, not one global file — `components.css` is production's dev-only/legacy single-file shape; a Tailwind integration emitting one global stylesheet would link it the way `static/` CSS already is (`guides/styling-and-assets`'s "Global CSS" section), separate from the per-route scoped-CSS artifacts `route-css.ts` produces — see spec `stator-component-libraries-publish-time-compile-per-component-scoped-css-usage-driven-aggregation`]. Needs no Vite; the standalone CLI/PostCSS is the correct server-first setup. The "misses server classes" failure is a footgun of wiring Tailwind through the `@tailwindcss/vite` *island* plugin (content scoped to the island graph, CSS delivery coupled to island loading) — which the exit nudges people OFF of. Stator can offer this first-class (run Tailwind over globs in `dev`/`build`, link the output).
- **Fonts** → files plus CSS; no bundler is involved anywhere, in any framework — `next/font` is a build-time fetch-and-emit, not a bundler transform. The jobs a font tool automates: self-hosting, `@font-face` generation, preload injection, metrics-adjusted fallbacks (`size-adjust`/`ascent-override`, the CLS half that makes `next/font`/fontaine genuinely valuable), subsetting. All expressible by hand today (the styling-and-assets guide carries the recipe as of 2026-08-26); the first-class shape, if evidence demands it, is a `fonts` declaration consumed at build/dev that emits the css and per-route preloads through the head pipeline `loadProductionHead` already owns — with fallback-metrics generation as the part worth first-classing.

#### The full plugin map (2026-08-26) — the standing answer to "can I add a plugin"

Every common Vite-plugin ask lands on one of three non-bundler mechanisms: **(a)** a runtime server route, **(b)** a framework-run build/dev step emitting into `static/` (the Tailwind-over-globs pattern generalized), **(c)** template/head helpers. The precedent worth naming: Next and Astro already route around their own bundlers for the two hardest cases — `next/image` is a runtime route, `next/font` is a build step, Astro's `_image` is an endpoint — because assets-by-URL is the natural shape. Stator starts there.

| Ask | Mechanism | Status |
|---|---|---|
| Images (resize/format/CLS) | (a) image route + (c) `<Image>` dimension helper | Route shape designed in the guide; evidence-gated |
| Fonts | (b) css/preload generation + (c) head injection | Recipe in the guide; first-class evidence-gated |
| Tailwind / Sass / PostCSS | (b) CLI over globs | Recipe shipped; first-class is Phase 4 |
| WASM / URL assets | seam asset contract | Shipped both impls (Spike 1 closed the esbuild half) |
| SVG components / icons | server templates render SVG natively; `raw()` | No mechanism needed |
| Env / define | `.env` → `process.env` | Shipped 2.4 |
| PWA / service worker | static manifest + a non-island client entry through the seam | Recipe; tiny seam extension if ever demanded |
| Precompression | (b) build step: brotli/gzip `dist/static/` | Unclaimed, cheap |
| Bundle analysis | esbuild metafile → `stator build --analyze` | Near-free once E lands |
| Markdown content | server-side reads at render (indie-blog does it) | De facto solved |
| Legacy browser targets | — | Non-goal |

What the esbuild route changes: nothing here gets harder, two things get easier — the metafile makes an analyzer a freebie, and once `stator dev`/`build` own the whole loop, mechanism (b) steps have a first-class home as pipeline stages instead of processes coordinated around Vite's lifecycle. That is the structural payoff of the exit for this whole table.

Pattern: image/WASM/Tailwind all *look* like client-island bundler-ecosystem needs and all resolve to non-bundler mechanisms in a server-first model. Each is a specific, testable line on the owned-pipeline checklist, not an open-ended ecosystem loss.

### The corrected D/E risk boundary

- **D removes the pain; E removes the least-painful part of Vite.** The dual-instance fence exists because the *dev server* imports the framework through Vite's module graph. Vite-as-island-bundler is an offline pass — never in the server graph, so it doesn't cause the fence. D kills the fence (server native in dev), keeps raw-TS, gets dev==prod. E then swaps an offline island bundler at the thin leaf layer.
- **D also fixes a footgun that exists today:** a Vite plugin on a *server* import runs only in dev (via `ssrLoadModule`) and vanishes in prod (server compiles via the Stator compiler, no Vite) — a silent dev/prod divergence. D compiles the server identically dev-and-prod, removing it.
- **E is lower-risk than "ecosystem lock-out" implies** — the island layer is intentionally thin (islands are leaves), minimizing both the plugin need *and* esbuild's splitting complexity (few/simple islands → esbuild's weaker code-splitting is more likely sufficient).
- **The one concern that survives is a D concern — the dev-server long-tail** (resolution, symlinks, watch, sourcemaps), the cost of owning the dev loop, mitigated by the no-HMR shape but not gone.
- **The native-TS-strip constraint is NOT incurred by D** (corrected 2026-08-19). The `stator` CLI already runs TS through its own **esbuild loader** (`module.register` + esbuild, `src/cli/stator.js`) — full TS transform (enums, namespaces, decorators), no erasable-syntax constraint, on any Node ≥18.19/20.6, no declared `engines`. D routes the dev server's `.stator`/app modules through that same loader instead of Vite — so it needs **no Node bump and imposes no user-code constraint**. Dropping the esbuild loader for Node's native `--strip` is a *separate, optional, later* step: it WOULD require Node 24 and constrain user code to erasable syntax — a capability *downgrade* (full TS → constrained TS) to shed one internal loader, so probably not worth doing even in a major. The Vite exit does not require it.

### Semver: the exit is non-breaking, and 2.5.1 locked the last door

- Removing Vite is **non-breaking** — it swaps the app's dev loader (Vite → the esbuild loader already carried by the CLI); app source and the CLI surface are unchanged.
- The one undocumented surface that *could* have made it breaking — the dev server reading a user `vite.config.*` while the prod build set `configFile: false` — was closed in **2.5.1**: `createDevApp` now sets `configFile: false` too. A Vite plugin configured there already never survived `stator build` (worked in dev, vanished in prod); 2.5.1 removed the dev half of that divergence. So by 2.6 there is **nothing observable to break** — the Vite exit is cleanly non-breaking, no major required for it. (A 3.0 remains the batch home for the *unrelated* deferred cutovers — the `reads`-family rename, removing the flat config keys, the `/__events` blanket-reject — but the Vite exit rides a minor.)

### The E gate, rewritten

Replace "esbuild `splitting` bundle size acceptable" with concrete, testable items:

1. esbuild emits+hashes a `.wasm`/asset and the `new URL(import.meta.url)` glue resolves; the dev server serves `application/wasm`.
2. Prototype ONE worker-hosted WASM island end-to-end (the Squoosh stress shape).
3. Tailwind-over-source-globs → global stylesheet → head link works (ideally first-class, so users skip the island-plugin trap).
4. Island split *quality* measured (shared chunks, waterfalls, CSS), not only size.
5. Native-TS-strip constraint on user code accepted + documented.
6. A cheap revert path to the Vite island bundler preserved.

E is a values bet (toolchain singularity vs a thin residual of island-plugin optionality) these items can decide — the byte-count spike alone can't.

### The two targeted fixes (symptom-level, complementary to D)

Independent of the re-architecture, and already scoped:
- **`.env`:** `createDevApp` / `createApp` load `.env` → `process.env` themselves (server secrets belong in `process.env` — the only home uniform across tsx/Vite AND dev/prod; `import.meta.env` is Vite-transform-time and absent in prod). This is the env feature (2.4).
- **reload:** a build-id the client checks on SSE (re)connect; mismatch → hard reload. Reuses the wire's version-locked-runtime concept. This is the version feature (2.5).

### `.env` scope (2.4, decided 2026-08-17)

- **Files:** `.env` (committed defaults) then `.env.local` (gitignored overrides, wins). No mode matrix — Stator has no `mode` concept, and the 90% split is default-vs-local. Real shell `process.env` wins over both (standard precedence).
- **Mechanism:** native `process.loadEnvFile()` (Node ≥24 is the floor) — **zero dependency**, same lean-on-platform stance as raw-TS packaging and the native test runner. No `dotenv`.
- **Where:** `createApp`/`createDevApp` load at boot (before config resolution / the `LOG_LEVEL`/`PORT` reads); the CLI also loads *before* importing `stator.config.ts` so a config file may reference `process.env.*`. Never bundled into `dist`; examples gitignore `.env*`.

### Typed env (`defineEnv`) — DEFERRED, design note

Load-only ships in 2.4. A typed/validated accessor (`defineEnv({ STATOR_SECRET: z.string().min(1), PORT: z.coerce.number().optional() })` → boot-time validation with one aggregated error, returns a typed frozen object; zod is already a dependency) is **deferred** per evidence-before-primitives ([[project_two_way_binding_2_0]] — the `bind:` lesson). Rationale:

- **The validation core is cheap; the authoring/access surface is the real cost** — where the schema lives, how it's read (module singleton vs `stator(c).env`), and the load-before-first-read ordering. Those calcify, so shape them from evidence, not a guess.
- **Architectural simplifier:** server-canonical → islands get props/patches, never an env injection, so **a secret cannot leak to the client by construction**. The public/private boundary that is the *bulk* of SvelteKit's `$env/*` and Astro's `astro:env` is MOOT here — a Stator typed-env is much smaller (server-only validation + coercion + existence typing), which is exactly why it can wait.
- **The one sharp edge is covered locally:** a missing signing secret reads as `undefined` and fails confusingly. 2.4's signed-cookie work validates its own secret at config/boot time (clear error), so no framework-wide system is needed to neutralize the dangerous case.
- **Promotion trigger:** an app whose env surface makes untyped `process.env` + hand-coercion a *logged* paper cut. `indie-blog` is already near the line (7 vars, 2 secrets, coercion) — if it or the next real app logs the friction, build it then, with the schema/access shape the evidence reveals.

## Release sequencing (2.2 → 2.6)

One story per minor; middleware+security co-cut so the middleware API is validated by its first consumer before it freezes.

1. **2.2 — App config + CLI.** `stator.config.ts` (nested shape — see [[config-api-and-the-extensibility-boundary]]) + `stator dev/start/build/check`. This CLI *is* Phase 0 of the adapter seam (the user-facing toolchain seam; `stator build` runs `check` first, killing the silent-prod-break class). Already built on `feat/stator-cli`.
2. **2.3 — Security & middleware round.** A multi-PR release, one capability per PR, all into 2.3.0:
   - **PR A** *(merged)* — cross-site guard + `trustedOrigins` + strict posture.
   - **PR B** *(merged)* — the `middleware.ts` seam (`defineMiddleware`/
     `dangerouslyDefineMiddleware`, discovery, ordering, `stator(c)`, raw-Hono
     break-glass) + `cors()` / `securityHeaders()` + `origin`/`host`/`cors` config.
   - **PR C** *(next)* — session **identity primitives**: claims, middleware
     session-lifecycle ops, establish-once session + double-create fix, thin cookie
     surface. Validated by upgrading the `with-auth` starter. See
     [[session-identity-and-auth-primitives]].
   - **PR D** *(shipped, reshaped)* — the explicit **`serverOnly` event declaration**:
     a machine lists event types no client may dispatch; `/__events` rejects them with
     403 (dev **and** prod — the declaration is explicit, so no false positives and no
     dev/prod divergence). Closes the forged-completion hazard cheaply, with no compiler
     analysis. Dogfooded on `apps/store` (cart charge completions) + a
     "Server-only events" recipe. The originally-proposed **compiler-derived
     client-dispatch allowlist** was cut from 2.3 and **re-slotted to after the
     pipeline release (now 2.6)** (see below): it needs the owned build pipeline (its
     output is a build artifact) and the introspection-manifest substrate, and its
     prod-only-403 failure mode fights the dev==prod goal the pipeline work chases.
     `serverOnly` usage becomes the evidence for whether the automatic version ever
     earns the compiler lift. Design: `.chisel/docs/client-dispatch-allowlist.md`.
3. **2.4 — Typed env + `.env` loading** (the loader is the real gap; direction pre-decided). Carries the auth-primitive **part 2**: **signed cookies** (= sealed state) via the env secret — see [[session-identity-and-auth-primitives]]. The `.env` loader is one of the two targeted fixes below — independent of the Vite exit, so it ships first.
4. **2.5 — Deploy-aware clients (version/build-id)** (reload handshake). The second targeted fix — also independent of the Vite exit.
5. **2.6 — Own the dev/build pipeline (the Vite exit).** Adapter-seam interface + Option D (server native, fence dead, raw-TS kept), Vite behind `bundleIslands`. Spike 1 gates D→E *within* this release: acceptable → swap islands to esbuild and drop the Vite dep (E); marginal → ship D, defer the swap. Either way the fence + raw-TS wins are banked.

**Reorder rationale (2026-08-17):** the Vite exit was moved from 2.4 to *last*. Its two symptom-level pains — no `.env` story, the reload gap — have targeted fixes that are **independent of the re-architecture** (see below), so env (now 2.4) and build-id reload (now 2.5) ship as quick non-breaking wins *before* the larger, spike-gated pipeline work. This continues the 2.3 auth-primitive thread (signed cookies) sooner and de-risks the schedule: the Vite decision no longer blocks user-visible features. Trade-off accepted: the two fixes land on today's two-watcher setup rather than the owned loop, so they're band-aids the pipeline release later subsumes — cheap and worth it for the earlier delivery.

**Post-pipeline (2.6), evidence-gated — compiler-derived client-dispatch allowlist.** The automatic version of PR D: the compiler enumerates every client dispatch site (template `on:` + island `dispatch`), derives the per-machine client-dispatch set, and enforces it at `/__events`. Deferred to *after* the pipeline is owned so its build artifact rides the owned build + the introspection-manifest substrate, and ideally surfaces first as a **dev-visible `stator check` lint** (sound tier) rather than a silent prod gate — no dev/prod divergence. Promotion bar: the manifest substrate landing *and* a justification beyond the manual `serverOnly` flag (real `serverOnly` usage that's painful to maintain by hand, or a non-security manifest consumer). Design: `.chisel/docs/client-dispatch-allowlist.md`.

env (2.4) and version (2.5) are the two targeted fixes — independent of each other and of the Vite exit (2.6), which is why they now ship ahead of it.

## Spike D — native server dev loop, no Vite (2026-08-20)

Prototyped the whole D server path against `examples/minimal` (server templates, **zero islands** — isolates the server loop): compile (`.stator`→`.ts`) → discover+wire+serve → edit → recompile → re-import → serve the change, with Vite never invoked. Harness ran under a copy of the shipped esbuild loader (`packages/stator/src/cli/loader.js`) registered via `module.register`, exactly as the `stator` bin does. Result: **D is feasible, and the one hard part (incremental module invalidation) is solved by the shipped loader plus one addition.**

**What the spike proved:**

1. **The server compiles and serves with no Vite.** `buildApp` compiles `minimal` in ~11ms cold with `islands = 0`, so its Vite branch (`buildClientAssets`, gated on `islands.length > 0`) is never entered. Wiring the compiled output through the *public* server API — `discoverMachines(dir, loader)` → `MachineStore` + `wireAppEffects` + `bootAppMachines` → `discoverRoutes(dir, loader)` → `buildHonoApp` — renders the page (`GET /` → 200, correct SSR). This is just `stator build` + `stator start`'s existing Vite-free path, run in a loop.

2. **Incremental invalidation is the only real gap, and the shipped loader already tolerates the fix.** The current Vite dev server gets module invalidation for free from `vite.ssrLoadModule`'s graph (this is *the fence*). The native equivalent is a cache-busting import: `import(pathToFileURL(file) + '?v=' + version)`. The shipped loader needs **no change** to accept it — its extension check tests `new URL(url).pathname` (strips the `?v=` query) and `fileURLToPath` ignores the query, so a cache-busted URL transforms and reads the real file.

3. **Entry-only cache-bust is insufficient — transitive edits stay stale.** Bumping `?v=` on the discovered entry (route/machine) re-imports *that module* fresh, but its static transitive imports (`route.stator.ts` → `import Layout from '../templates/layout.stator.ts'`) carry no query, so they resolve to the **cached** copy. Measured: a route-file edit surfaces (recompile ~4–5ms); a `route→layout` template edit does **not**.

4. **The fix is `?v=` propagation through `resolve`, scoped to app source.** Adding ~6 lines to the loader's `resolve` hook — inherit the importer's `?v=` onto app-relative children — makes the whole graph re-import fresh, and the transitive edit surfaces. **Critical constraint discovered the hard way:** propagation MUST stop at `node_modules` / the framework package. Versioning framework internals (e.g. `template/read.ts?v=3`) forks their singletons — the route's `read()` ran against a second render-context instance and 500'd. This is the **same dual-instance hazard as the Vite fence**, reappearing from the other side: the owned loop trades "framework loaded twice across two module systems" for "framework must be loaded exactly once, so version only app files." In an installed app the boundary is literally `node_modules`; scope propagation there.

5. **Compiled output imports `@statorjs/stator` by bare specifier**, so the dev loop must run the build output from **within the project's `node_modules` resolution** (as `stator start` does). An out-of-tree build dir fails with `ERR_MODULE_NOT_FOUND`. Not a constraint, just a wiring fact for where the dev-build dir lives.

**Design consequences for 2.6:**

- **The native loader = shipped esbuild loader + scoped `?v=` propagation in `resolve` + `.stator` compile-on-`load`.** The spike used AOT (`buildApp` writes `.stator.ts` siblings, then the loader transforms the `.ts`); folding compile into the loader's `load` hook (read `.stator` → `compile()` → esbuild) removes the disk round-trip and is the productionizing step. Note this is exactly the "`.stator` `node:test` loader hook" the shipped `loader.js` header already anticipates.
- **Invalidation model — two options, (a) proven here:** (a) in-process graph-wide `?v=` propagation scoped to the app dir — fast (~4–5ms recompile on `minimal`), matches today's *rebuild-without-restart* behaviour (`dev-server.test.ts:264` "live-reloads a template edit without a restart"), leaks superseded module versions into the ESM registry (dev-acceptable; bound with a periodic worker-recycle). (b) worker/process restart per change — what `tsx watch` does; robust and simpler (no version bookkeeping) but higher latency and drops in-memory app-machine state. Given Stator's no-HMR shape hard-reloads the browser regardless, (b) is a viable fallback, but (a) is proven and preserves the current no-restart feel.
- **Islands are untouched by this spike** (`minimal` has none) and keep bundling through Vite behind `bundleIslands` — consistent with D. Spike 1 (esbuild `splitting` for islands, the D→E gate) remains separate and open.

Method is cheap to reproduce (~10 min): copy an island-free example, `buildApp` it, wire the public server API with a cache-busting loader, edit a route then a transitive template, assert both surface. The scoped-propagation loader diff is the whole novelty.

## Stages 1–5 on `feat/vite-exit` (2026-08-21)

D is implemented behind `STATOR_NATIVE_DEV=1` (`stator dev`), in four stages. Stages 1–3 built the loop on a **mirror**: `buildApp` copied the app into `.stator-dev/<pid>/`, the server ran from the copy. Review of that branch found the mirror load-bearing in the wrong way — it silently changed `import.meta.url` semantics for app code (`examples/with-auth` created its SQLite file *inside* the throwaway mirror and lost it on exit), ignored every non-code edit (`static/*.svg`, `data/*.json`), compiled every template twice per full build, and carried a PID sweep + self-ignoring `.gitignore` to manage its own cruft. Stage 4 removed it.

**Stage 4 — no mirror, compile in the loader, a real seam.**

- `dev-loader.mjs` compiles `.stator` on `load` (framework compiler → esbuild) and runs the server from the **source tree**. `import.meta.url` is truthful in dev, `static/` is served in place, data files are read live. `?v=` propagation now covers `.js`/`.mjs` app modules too, and the boundary is both an app-root allowlist AND a `node_modules` denylist (pnpm realpaths the framework *out* of node_modules, a flat install leaves it *inside* the app root — each check covers the case the other misses).
- `sourceId(base, file)` is the one place the compile identity (`id` → scope hash, `kind`) is derived; the loader (hooks thread), the dev server's CSS scan (main thread), and `buildApp` all use it, so markup compiled on one thread matches CSS scoped on another.
- `bundleIslands` (`build/islands.ts`) is now a real function boundary — Lock 1. Pure inputs→outputs: island entries in (a `.stator` source or a prebuilt client entry); emitted files, rel→URL map, and the set of source modules that went in, out. Nothing is written or served inside it: `buildApp` writes the files under `dist/static/assets/`, the dev server holds them in memory and serves them (and the concatenated scoped CSS) on the production URLs with the production `<head>` shape. The Vite implementation is ~60 lines; E is swapping that one export. `routeIslandMap` (route → reachable islands) is shared the same way.
- The `modules` set the seam returns drives rebundling: an island rebundles only when an edit touches a module the last bundle contained, a file became an island, or the file set changed. Measured on `weather` (7 islands): a route edit is a ~190 ms write→visible path with no bundler involved; an island edit rebundles in ~125 ms server-side.
- Parity items ported from the Vite dev server: the `findPollLoops` lint; compile errors now cross the loader thread as plain text carrying `file:line:column` + code frame (`formatCompileError`), so the overlay shows the frame; cross-file named-region validation (`regionResolverFor`) runs on **every** compile path — previously it ran only in Vite dev, so a bad `child="x"` passed `stator build` silently. The `public/`-shadows-data-route warning is intentionally not ported: only Vite served `public/` at the root, so the shadow no longer exists in dev (nor ever did in prod).
- Tests: `tests/dev-native.test.ts` mirrors `dev-server.test.ts` case for case (render + scoped CSS + patches, raw Response passthrough, island shell + bundled script, machine stubbing in the bundle vs whole machine on SSR, data GET routes, param+extension routes, live reload) plus the native-only guarantees (`import.meta.url` under the fixture, dev reload client instead of `/@vite/client`). It drives the CLI in a subprocess because vitest's module runner intercepts `import()` and the loader hooks would never see it. `scripts/native-dev-smoke.mjs` runs on the three-OS CI matrix against `examples/minimal` (server loop) and the island fixture (bundle + per-route script injection).

**Stage 5 (2026-08-21) — importer-only invalidation + watch floor.** Whole-graph `?v=` propagation re-evaluated every app module on every edit: measured on `weather`, RSS went 326 → 584 MB over 200 edits (~1.3–2.9 MB/edit, still climbing) — and every `lib/` module's top-level side effects (a DB handle, a timer) re-ran per edit. Replaced with per-file versions: the dev server keeps a static reverse import graph (regex read of relative specifiers, rebuilt on structural changes, patched per edited file), bumps the changed files **and their transitive importers**, pushes the new versions to the loader over a `MessagePort` (acknowledged before re-import), and the loader stamps each app-local module with its own `?v=` at resolve time. Result: 332 → 411 MB over 500 edits, flat from ~150 on (~160 KB/edit amortised, the edited subtree only); an unrelated edit no longer re-runs a `lib/` module (tested: `lib/instance.ts` keeps its instance id across a template edit, changes when itself edited). Paths are realpath'd throughout (Node realpaths module URLs; the version map must key on what the loader sees). Watch floor tuned `awaitWriteFinish` 80→20 ms + debounce 40→20 ms: `minimal` route edit → visible median 80 ms (10 samples, 60–89), from ~190. Known limit: the graph is static, so a dynamically-imported app module is invalidated only when itself edited, not via its importers.

**SSE fan-out coverage (2026-08-21):** the fixture's env-gated `boot.ts` BUMPs the app tally on a timer; `dev-native.test.ts` opens `/__sse` for the live `/tally` route through the CLI subprocess and asserts a non-zero push arrives — server-originated dispatch and the SSE registry share one module instance, the property the Vite fence broke.

~~**Still open before the flag flips to default:** docs that still describe `stator dev` as Vite-backed (Phase 0 below), and the Windows leg of the CI matrix (unverified until the branch is pushed).~~ **Resolved 2026-08-23:** the branch PR's CI ran the native-dev loop green on macOS, Linux, AND Windows; the docs moved with Phase 1 below.

## E implementation plan (2026-08-21)

**Governing rule (decided 2026-08-21): Stator never exposes a bundler plugin surface.** No `vite.plugins`, no `esbuild.plugins`, no user `vite.config.*` — in D or E. A plugin the user configured would apply only to the island leaf and silently miss every server template (the Tailwind-through-`@tailwindcss/vite` failure), which is the one dev/prod divergence the whole exit exists to kill. Every "can I add a plugin" request is answered with a non-bundler mechanism that works identically on both tiers (Tailwind over source globs, image optimization as a server route, WASM as plain asset handling). Under this rule the bundler is an implementation detail of one export — which is what makes E a swap rather than a migration, and what makes the half-state (Vite kept, Vite visible) the one configuration to avoid.

Inventory of what references Vite today: code — `server/dev.ts` (the Vite dev server), `vite/{index,plugin,stub}.ts`, `build/islands.ts` (impl #1); tests — `dev-server.test.ts`, `vite-plugin.test.ts`, fixture `dev-vite-config/`; packaging — peer dep `^6 || ^7`, devDep, the `vite` keyword, the `/vite` subpath export, the package description; scaffolds — every `examples/*/package.json` + `apps/store` carry `vite ^6` (these are what `create-stator` copies, see ROADMAP "devDeps drift"); docs — 8 pages (`reference/overview` stability table lists `/dev` as "Vite-embedded" and `/vite` as Internal, `reference/dev-and-build` documents `DevApp.vite`, `reference/cli`, `guides/production`, `tutorial/01-setup`, `reference/server` "Lower-level exports" rationale, `guides/testing`, `changelog`); README (3 lines); ROADMAP (the exit entry, the `/server` runtime-tier split, the devDeps-drift entry).

### Phase 0 — close the affordance (ships with or before the default flip; no behaviour change) — DONE 2026-08-21

- Drop the `vite` keyword and reword the package description (`"Ships TypeScript source (Vite/tsx-native by design)"` → native loader).
- `vite/index.ts` header stops saying "add it to `plugins`"; `reference/overview` stability table: `/vite` is removed from the public table (Internal tier → no import path promised), `/dev` loses "Vite-embedded".
- New guide page — *Styling and assets without a bundler*: the rule above stated for users, with the three recipes (Tailwind CLI over `routes/ templates/` globs → `static/tailwind.css` linked from the layout; images as a server route with ETag/304; WASM via `new URL('./x.wasm', import.meta.url)` + fetch/instantiate). Cross-link from `guides/client-components`.
- Acceptance: `grep -ri vite apps/docs/src` hits only the changelog and the production guide's "no Vite at runtime" line. *(Phase 0 as shipped removes the invitation — keyword, header, stability table, the guide `guides/styling-and-assets` with cross-links from client-components and scoped-styles. The remaining "Vite-backed" descriptions of `stator dev` are accurate until the default flips and move with Phase 1.)*

### Phase 1 — flip the default to native (2.6.0) — DONE 2026-08-23

Prerequisites, each with a test: ~~bound `?v=` growth~~ **done (Stage 5: importer-only invalidation, 332 → 411 MB over 500 edits on `weather`, flat from ~150)**; ~~tune the watch floor~~ **done (20/20 ms; `minimal` write→visible median 80 ms)**; ~~native coverage for `dispatchToApp` + SSE fan-out~~ **done (env-gated fixture `boot.ts` + `/__sse` assertion in `dev-native.test.ts`)**; ~~Windows CI leg green on the smoke~~ **done (branch PR CI, all three OSes)**.

As shipped: `server/dev.ts` is now the dispatcher (holds `DevAppConfig`/`DevApp`, boots native by default, lazily imports the Vite impl — renamed to `dev-vite.ts` — under `STATOR_VITE_DEV=1`, kept one minor); `createNativeDevApp` is a deprecated alias that always boots native; `DevApp.vite` is a deprecated getter returning `undefined` with a one-time warning (`withDeprecatedVite`, unit-tested; removed in the 3.0 batch — it is the only observable surface the exit touches, and `/dev` is Stable tier). `STATOR_NATIVE_DEV` is gone (it never shipped). Docs moved off the Vite frame (cli, dev-and-build, tutorial/01, overview stability + packaging, server lower-level exports, README). Changeset: minor (`native-dev-default`).

Landed with the flip, found reviewing it: **the session carry-over bug** — both dev servers created the default `InMemoryStore` inside `rebuildStore`, so any machine-touching edit reset ALL sessions in the default config, contradicting the hydration policy's "no hash change → sessions carry over" log line. Fixed by hoisting the store to one instance per dev process; carry-over tests on both loops (the Vite-path test on its own `dev-carryover` fixture — both suites watch `dev-app`, so a persistence assertion there would race the other suite's machine edits).

Known cost, accepted: in-process `createDevApp` under vitest cannot run the native path (vitest's module runner intercepts `import()`, bypassing the loader hooks), so the six example/store wire-test suites pin `STATOR_VITE_DEV=1` with a comment. They migrate to the CLI-subprocess harness (the `dev-native.test.ts` pattern) in Phase 3 — added to its inventory below.

### Phase 2 — Spike 1 and the esbuild bundler (the E gate, behind a switch)

- `build/islands-esbuild.ts`: implementation #2 of `IslandBundler`. `esbuild.build({ entryPoints, bundle: true, splitting: true, format: 'esm', write: false, metafile: true, entryNames: '[name]-[hash]', chunkNames: 'chunks/[name]-[hash]', assetNames: '[name]-[hash]', loader: { '.css': 'css', '.svg|.png|.wasm|…': 'file' } })` with two plugins: `.stator` → `onResolve`/`onLoad` that compiles the client entry (the `CLIENT_QUERY` job), and `machineStub` → `onResolve` filtered to `machinesDir` into a stub namespace whose `onLoad` imports the machine for `{ name }` (the existing Vite stub's logic, ~40 lines). `modules` from `metafile.inputs`, `islandUrls` from `metafile.outputs[*].entryPoint`. The `.client.ts` prebuilt-entry form `buildApp` uses works unchanged.
- Selection: `bundleIslands` dispatches on `STATOR_ISLAND_BUNDLER=esbuild|vite` (default vite until the gate passes, then esbuild). Both implementations run the same contract tests: `build.test.ts`, `dev-native.test.ts`, the smoke.
- The gate, each item a test or a recorded measurement on `weather` (7 islands): (1) asset emit + hashed URL rewrite via `new URL(…, import.meta.url)` resolves from a served island — **verified for impl #1 (2026-08-21)** by the `wasm-probe` fixture island + `dev-native.test.ts` (hashed `.wasm` served as `application/wasm`); the seam now pins `assetsInlineLimit: 0` so assets are always files, the contract impl #2 must match; (2) one worker-hosted WASM island end-to-end (Squoosh shape); (3) Tailwind-over-globs recipe works with the native dev server (no plugin involved — proves the Phase 0 guide); (4) split *quality*: count shared chunks, depth of the import waterfall per route, CSS emitted per island, compared against the Vite output; (5) the native-TS-strip item is closed — N/A, the esbuild loader carries full TS; (6) revert path: the Vite implementation stays in-tree for one release behind the switch.
- Decision record: add a "Spike 1 results" section here with the numbers; E is committed only if (1)–(4) pass.

## Spike 1 results — esbuild island splitting (2026-08-26, branch `spike/esbuild-islands`)

**Headline answer: the runtime dedupes.** With `splitting: true`, esbuild puts the client runtime in ONE shared chunk imported by every island entry — no per-island duplication (verified by counting distinctive runtime marker strings across all emitted chunks: each appears exactly once in the whole output). The stop condition in "Risks" above does not trigger.

**What was built** (as Phase 2 specifies): `build/islands-esbuild.ts` (impl #2 of `IslandBundler` — `.stator` client compile as an `onLoad`, machine stubbing as an `onResolve` into a stub namespace with the Vite stub's exact `{ name }` logic, `modules` from `metafile.inputs`, `islandUrls` from `metafile.outputs[*].entryPoint`); impl #1 moved verbatim to `build/islands-vite.ts`; `bundleIslands` is now the dispatcher on `STATOR_ISLAND_BUNDLER=esbuild|vite`, default vite. Comparison harness: `scripts/spike-esbuild-islands.ts` (runs both impls over an app's islands, reports per-file raw+gzip bytes, chunk layout, runtime-marker counts, islandUrls/modules parity).

**Numbers** (minified, no sourcemaps; gzip totals):

- `weather` (7 islands, the densest consumer): Vite 10 files, 23.0 kB / 10.6 kB gz, runtime split across two shared chunks (dispatch 4.4 kB + element 5.7 kB + a trivial third); esbuild 9 files, **21.4 kB / 9.5 kB gz (−10% gz)**, runtime in one 10.4 kB shared chunk + a trivial second. Import waterfall depth is 1 from the entry either way.
- `apps/store` (1 island): Vite 15.5 kB / 6.1 kB gz; esbuild **14.5 kB / 5.8 kB gz**.
- Cold bundle time, single run, indicative: weather 541 ms (Vite) vs **23 ms** (esbuild); store 42 ms vs 11 ms. Matters for the dev loop's rebundle path (today ~125 ms server-side on an island edit).
- Contract parity: `islandUrls` keys identical on both impls. The `modules` list is a strict superset under esbuild (+4–5 files — `engine/types`, barrel indexes — inputs Rollup tree-shakes out of its module list); superset is the safe direction for the dev watcher (conservative rebundles), and output bytes show the extra inputs are still shaken from the code.

**The one contract gap found, and closed in impl #2:** esbuild does not rewrite `new URL('./x.wasm', import.meta.url)` to an emitted asset (Vite/Rollup do). Caught by `dev-native.test.ts`'s `wasm-probe` fixture — the exact seam contract gate (1) names. Fix: a load-stage rewrite in impl #2 turning each string-literal relative `new URL(spec, import.meta.url)` into a file-loader import (hashed emit, public URL export) — the same static-literal-only limit Vite has. Test green after.

**Correctness evidence:** the full package suite (664 tests) runs green with impl #2 swapped in as the only bundler (one unrelated SSE-timing flake, passing in isolation), and the three island-touching suites (`dev-native`, `build`, `resource` — 28 tests) pass under the switch in **both** positions. Real-browser execution of esbuild-bundled island code has independent precedent: the store's `picker.browser.mjs` harness has always bundled the compiled client module with esbuild for its Chrome run.

**Gate status:** (1) URL-asset emit — **pass** (wasm-probe, both impls); (4) split quality — **pass** (fewer chunks, smaller output, no duplication, equal waterfall depth); (5) N/A as recorded; (6) revert path — in place (the switch, Vite impl in-tree). Outstanding before committing E: (2) a worker-hosted WASM island end-to-end (Squoosh shape — also the one idiom `guides/styling-and-assets` flags as never exercised in tests), and (3) the Tailwind-over-globs recipe on the native dev server (bundler-independent, but it proves the Phase 0 guide). CSS *imported by island code* is untested in both impls — no example does it; scoped CSS ships server-side via `components.css` — noted, not gated.

**Verdict: provisional GO for E.** The only technical unknown named in "Risks" (split quality) resolved in esbuild's favor on every measured axis; E proceeds once gates (2) and (3) run.

### Phase 3 — remove Vite (the minor after the gate passes)

- Delete `server/dev-vite.ts` (the transitional Vite impl — `server/dev.ts` stays as the dispatcher-turned-plain-entry, losing the `STATOR_VITE_DEV` branch and the deprecated `vite` getter's Vite half); delete `vite/` (its `CLIENT_QUERY`/stub concerns now live in `islands-esbuild.ts`); delete `build/islands-vite.ts` (the current impl #1, moved out of `islands.ts` in Phase 2); delete `tests/vite-plugin.test.ts` (replaced by esbuild-plugin tests in Phase 2), `tests/dev-server.test.ts` (its cases already live in `dev-native.test.ts`) with fixtures `dev-vite-config/` and `dev-carryover/` (fold the carry-over case into `dev-native.test.ts` if not already equivalent — it already has one).
- Migrate the six pinned wire-test suites off in-process `createDevApp` (`examples/{registration,with-auth,live-poll,indie-blog,guestbook}` + `apps/store`) to the CLI-subprocess harness (`dev-native.test.ts` pattern) — they pin `STATOR_VITE_DEV=1` today because vitest's module runner bypasses the native loader hooks.
- Packaging: remove the peer dep, the devDep, the `/vite` export; `vitest` stays (test runner, unrelated). Remove `vite` from every `examples/*/package.json` and `apps/store` — this also resolves the ROADMAP "devDeps drift" ceiling (Vite 8) by removing the dependency rather than chasing the peer range; `scripts/check-scaffold-range.mjs` gets a guard that no example reintroduces it.
- Docs/README/ROADMAP: README "What's here" + Layout (`vite/` line), the 8 docs pages, ROADMAP exit entry → shipped, the `/server` runtime-tier split entry re-motivated (its ~45 plumbing symbols were public *because* the Vite module graph needed them importable — after E they can move to a `server/runtime` subpath without a dev-server seam to protect).
- Semver: minor. Non-breaking by the 2.5.1 argument (no user-configurable Vite surface survived into 2.6); `DevApp.vite` was already a deprecated `undefined` from Phase 1. Changeset + CHANGELOG story: "one toolchain".

### Phase 4 — what E unlocks (separate specs, evidence-gated)

- Compiler-derived client-dispatch allowlist rides the owned build (ROADMAP entry; `.chisel/docs/client-dispatch-allowlist.md`).
- `/server` runtime-tier split to a structural subpath (free while external usage is zero).
- Tailwind first-class (`stator dev`/`build` run the CLI over globs and link the output) — only if the Phase 0 recipe logs friction in a real app.

### Risks and the stop conditions

- **Split quality (Phase 2 gate 4) is the only technical unknown.** esbuild's splitting is ESM-only and coarser than Rollup's; with few, leaf-shaped islands it is expected to be fine, and the switch means a bad result costs nothing but the spike. If `weather` shows per-island duplication of the runtime, stop at D with Vite invisible — that is a complete, stable end state under the governing rule.
- **Scope creep is the real failure mode.** Island HMR, a plugin API, asset pipelines — any of these turns "own the dev loop" into "own a bundler". The answer to each is architectural (leaf islands, hard reload, non-bundler recipes), recorded here so the next request doesn't re-litigate it.

## Alternatives Considered

- **Buy Vite (stay), keep E reachable** — the prior lean (2026-08-14), driven by sole-maintainer robustness fear. Superseded by the current decision to exit, because platform maturity (Node native TS + watch) and Stator's no-HMR shape shrink the owned surface that motivated "buy."
- **B (Vite-outer)** — kills the fence but deepens Vite in the server; wrong direction for an exit. Rejected as a destination; not even used as a phase (D is the phase).
- **C (full Vite)** — parity at the cost of raw-TS packaging. Rejected.

## Open Questions

- ~~Spike 1 result: is esbuild `splitting` shared-chunk output acceptable for real multi-island apps, or does the runtime duplicate per island?~~ **Settled 2026-08-26** — dedupes into one shared chunk, smaller and faster than Vite on every measured axis; see "Spike 1 results" above. Remaining before E commits: gates (2) worker-WASM and (3) Tailwind-over-globs.
- ~~Exact shape of the watch loop / error-overlay Stator owns in D.~~ **Settled** — Spike D (scoped `?v=` propagation) and Stage 4 (compile-in-loader from the source tree, chokidar watch, in-memory islands, code-frame overlay); see the stages section above for what remains before the default flips.
- ~~`machineStub` (island machine-import stubbing) as an esbuild `onResolve`/ `onLoad` plugin; route→island manifest as an esbuild metafile.~~ **Settled** — both exist in `islands-esbuild.ts` (Spike 1).
- Whether `tsx` is dropped for Node-native TS at the same time or stays a swappable adapter until the min-Node floor rises.

## Implementation Notes

- Phase 0 (CLI + `stator check`) built on `feat/stator-cli` (uncommitted at time of writing); it doubles as the user-facing adapter seam.
- Cross-links: [[config-api-and-the-extensibility-boundary]] (2.2 config shape and the config/behavior rule), and the memory `project_dev_tsx_vite_reload_gap` (the A–E reasoning trail).

## Spike 3: the test runner (run 2026-11-08, branch `spike/node-test`)

Decision (Tony): Vite leaves and so does Vitest. `stator test` runs Node's own runner, and the suites lean on Node-native features rather than new dependencies: `node:assert/strict` for assertions (`partialDeepStrictEqual` where `toMatchObject` was, `match` where `toMatch` was), `node:test`'s `mock.method`/`mock.fn`/`mock.timers` for spies and fake timers, `--experimental-test-coverage` and `--watch` for the rest.

What the spike showed. `node --import @statorjs/stator/register --test tests/feed.node.test.ts` ran the guestbook wire suite with the native dev app booted in-process and no `STATOR_VITE_DEV`: 3 tests in 0.69 s. The hatch existed only because Vitest's module runner bypasses Node's loader hooks; `node --test` is plain Node, so the register loader (2.13) loads `.stator` and the framework's TypeScript, and Node 24 strips types in the app's own files. `node --import ./tests/env/happy-dom.ts --import @statorjs/stator/register --test tests/client-runtime.node.test.ts` ran a DOM suite on a happy-dom preload that copies a `Window`'s properties onto `globalThis`: 7 tests in 0.35 s. Per-file isolation is the runner's default (each file in its own process, in parallel), which the port-bound wire suites need.

Sizing the port. 158 files use Vitest (the framework's 126, the examples, the store, the language server). About 2,600 matcher calls, three quarters of them `toBe`, `toContain` and `toEqual`, so a codemod does most of it; the tail is `toMatchObject` (37), `toThrow` (66), `toMatch` (90) and the `vi.*` family: `waitFor` (23, a ten-line helper), `spyOn`/`fn` (25, `mock.method`/`mock.fn`), fake timers (26, `mock.timers`), `stubGlobal` (9, assign and restore), `resetModules` (2, hand-fixed). 22 files carry the happy-dom pragma; no snapshots anywhere.

Design points carried into the exit PR. The DOM environment stays per file: DOM globals in a server test could mask a `typeof window` branch, so the preload reads the test file it is about to run (`process.argv[1]` in the runner's child process, confirmed) and registers happy-dom only when the file carries an `// @env happy-dom` marker; `stator test` adds the preload for everyone and the marker decides. happy-dom itself stays a devDependency of the framework and an optional one for apps; Node has no DOM and this is the one dependency the runner cannot replace. `stator test` becomes `node --import @statorjs/stator/register --test <glob>` with the app's test glob and passes `LOG_LEVEL=silent` as it does today.

