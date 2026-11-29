# registration starter — paper-cut log

The evidence artifact the reactive-model spec's decision gate reads ([[isomorphic-reactive-model-read-for-display-on-for-events]], Minor C): every place building a form-heavy app on the minimal surface (`ref:` + `on:` + `read()` + platform constraints) was awkward, surprising, or forced a workaround. Draft-ergonomics primitives are promoted FROM this log or not at all — "a docs recipe" is an acceptable terminal answer.

Format: what happened → what it cost → what would have helped. Dated; append as found; adjudicated at the gate.

---

## 1. A refused dispatch carries no reason (2026-08-09, build) — CLOSED BY 3.1

**Resolution (2026-11-28)**: refusal reasons shipped ([[refused-dispatch-reasons]]). The desk's guards call `refuse('invalid' | 'duplicate' | 'full', …)` from a typed `refusals:` vocabulary; the island's `dispatch()` gets `result.refusal`, the Checks machine maps its `issues` into the existing per-field `read()` slots, so a duplicate email shows under the email field and a sold-out party gets its own sentence in the alert line. No new template syntax, no context on `DeskMachine`; the response is a 422 and the inputs keep the visitor's typing. The inline seats editor shows the reason through the platform's validity bubble.

The desk refuses REGISTER for three distinguishable reasons — shape-invalid, duplicate email, sold out — but the wire only says `committed: false`. The island already knows the shape answers (it ran the same rules), so the real loss is duplicate-vs-full: the form can only say "the desk refused this — the event may be sold out, or this email is already on the roster."

**Cost**: one vague sentence where two precise ones belong. **Would help**: a typed refusal channel on dispatch (`{ committed: false, reason }` from a guard-declared vocabulary), or a blessed refusal-as-state pattern that doesn't force the always-commit + lastResult contortion (which we rejected here: it makes `committed` meaningless to the caller). Ties to the server-only-events / origin-trust design thread.

## 2. Cross-session edits don't reach an uncontrolled input (2026-08-09, build)

The row-seats editor is uncontrolled by doctrine. Another desk resizing the same party updates the roster (and any read()-driven text instantly), but not this input's value — it shows the stale draft until reload. The snap-back path has the same shadow: it restores `this.attrs.seats`, the render-time truth, which another session may have moved since.

**Cost**: acceptable for this app (rare collision, visible seat counter), but it's the sharpest edge of "never write a focused control" — the unfocused, untouched case arguably COULD be written safely. **Would help**: a safe-writeback helper with the focused/composing rules baked in (the model spec's design notes describe exactly this) — a candidate for promotion if more apps hit it.

## 3. Island templates can't see module constants (2026-08-09, build) — CLOSED BY 2.1

**Resolution (2026-08-11)**: island server fences shipped ([[island-frontmatter-server-fences]]) — the shell renders with the fence's bindings in scope, so `reg-form.stator` now imports `TICKETS` itself and the smuggling prop is deleted from both routes. This cut was one of the two pieces of evidence that promoted the feature.

The ticket `<select>` wants its options from `TICKETS` in `lib/rules.ts` — single source of truth — but an island template's server shell only sees `props` (the script's imports are client-scope). Worked around by threading `tickets={TICKETS}` from the route.

**Cost**: a prop that exists only to smuggle a constant; non-obvious failure mode (dangling identifier at render) if you guess wrong. **Would help**: island frontmatter imports usable in the shell, or a documented "constants come in as props" note in the client-components guide.

## 4. Attrs-less islands rejected ALL shell props (2026-08-09, build) — FIXED IN-PR

`<RegForm tickets={TICKETS} />` failed typecheck: the `.d.ts` emitter only opened the `[prop: string]: unknown` tail when `static attrs` existed, so an island with none got `Record<string, never>` — contradicting the pinned hydrate contract (shell props). First app to pass props to an attrs-less island found it. Fixed in `compiler/dts.ts` + regression test, this PR.

## 5. Island dispatch double-applied keyed inserts (2026-08-09, browser) — FIXED IN-PR

First browser run: a submitted registrant appeared TWICE in the roster; refresh fixed it. Root cause was framework-level: `clientId` (the page-load identity fan-out uses to skip the dispatching page's own SSE connection) was module-scoped — and the page runtime (prebuilt classic script) and island modules (Vite graph) are separate bundles, each minting their own. An island `dispatch()` therefore never matched the SSE connection's id, the originator skip never fired, and the origin page re-received the roster patches — keyed inserts are not idempotent. Every island dispatch on a live route had this; it was invisible until now because text/attr patches ARE idempotent. Fixed: `clientId` is a window-keyed page singleton (`client/client-id.ts`) + regression test.

## 6. Server-held edit mode: built, browser-tested, REVERTED (2026-08-09) — ADJUDICATED

The first edit flow held an `editing` snapshot in the desk machine and flipped the in-page form via two `when()` arms. It worked (arm-rendered island, server pre-filled inputs, wire-tested) — and browser use immediately exposed the flaw: **the mode survived refresh while the draft didn't** (uncontrolled inputs, by doctrine). A mode without its draft is worthless after refresh, and needing an in-form CANCEL_EDIT event to escape a view state is the same smell. Replaced by `/edit/:id` alone.

**The doctrine line this bought** (the log's first adjudicated rule): a mode earns machine residence only when guards or domain logic act on it — a checkout's guarded states qualify; a mode whose only consumer is one render region is ADDRESS-shaped and belongs to the URL (shareable, back-button = cancel, refresh-obvious, no escape event needed).

Side notes kept from the experiment: `when()` has no else arm (two complementary `when`s + instance-proxy access inside the arm covered it; an else ergonomic would read better), and arm-rendered ISLANDS (a #20-seam surface) now have no in-repo exerciser — a framework-test candidate, not a starter concern.

## 7. Pre-fill lives on the navigation pipeline (2026-08-09, build) — GOOD

`/edit/:id`: same island, navigation-rendered, non-live, param → read → 404, `value=` attrs in the HTML (wire-testable with curl, no browser needed). The island grew one `done` attr (navigate on committed save). No friction.

## 8. Flash messages: session state outlives its moment (2026-08-09, browser) — ADJUDICATED

"You're on the list, Tony." was desk session state — so it survived refresh indefinitely (empty form, stale success line). An acknowledgement is event-shaped and page-local; the durable truth is the roster row. Classic server-side flash (read-once state) would require mutate-on-render, which the model rightly forbids — so the confirmation moved into the island's client machine, where dying with the page is correct, not a loss. Second instance of the entry-6 taxonomy: classify state by consumer and lifetime, not by where it was convenient to put it. Bonus: the desk machine now holds NO context — a session machine that is pure guards + emits. **Open question for the log**: if real apps demand server-side flash (post-redirect confirmation), that's a primitive gap to evidence — nothing in the model supports read-once state today (guestbook fakes it with `?error=` query params, which is the address-shaped answer again).

## 9. `checked={false}` rendered a checked checkbox (2026-08-09, browser) — FIXED IN-PR

Third framework bug the starter surfaced: PLAIN attribute interpolation stringified booleans, so `checked={props.updates ?? false}` rendered `checked="false"` — a present (thus truthy) boolean attribute. Symptom: the opt-in "couldn't be saved" (opt-out round trips re-rendered checked). The read-binding and item-read paths already had boolean-absent semantics (`builder.omitCurrentAttribute()`); the static path simply never adopted them — so a static render disagreed with what a live patch of the same attribute would do. Fixed in `template/html.ts` + regression tests both tiers. Pattern note: all three framework bugs here were SEAM DISAGREEMENTS (d.ts vs hydrate contract, bundle A vs bundle B identity, static render vs patch semantics) — the starter's value is walking the seams.

## 10. read() display in the island needed nothing (2026-08-09, build) — GOOD

The four error lines and the refusal line are client-machine `read()` slots (Minor B) — declared union on the checks machine, per-field events, zero hand-wired DOM. The pattern held with no paper cut: this is the evidence FOR the fold.

---

## GATE ADJUDICATED — 2026-08-09, Stator 2.0 cut

Read in full at the decision gate. Outcome: **no draft primitive** — the pattern held (entries 5, 7, 9-good), both doctrine rules stand (6, 8), three framework seam bugs were found and fixed (4, 5, 9), and the one open gap (entry 1, refused-dispatch reasons) is promoted to the primitive-gap analysis under the origin-trust thread, not to draft sugar. `bind:`/`@set` removed in 2.0 the same day. This log stays as the worked example of the evidence doctrine: content generated the proof, the proof made the call.
