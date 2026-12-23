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

---

## Rebuilt on first-party forms (2026-12-21)

The form island is gone. `templates/reg-form.stator` is a server component: one `<form>` bound with `machine.submit`, `error:for` under each field and `error:form` for the sold-out line. 204 lines came out and 63 went in, and the client machine, the `dispatch()` call, the `FormData` reading and the refusal mapping are all deleted. Run in headless Chrome: register, duplicate email, a schema failure, a sold-out party, the browser's own validation, and the edit page, 22 checks, all passing. Entries below are what the rebuild turned up.

### 11. A form's event was refused by the route's event gate (browser) — FIXED IN-STACK

Every `machine.submit` form answered 403, "route offers no event REGISTER". The gate reads a route's offered events from `send({ type })` and `dispatch()` calls in source, and `submit('REGISTER')` was neither. The unit tests posted through a stubbed `fetch`, so only a real page found it. The gate now reads `submit`'s first argument.

### 12. A committed form has nowhere to go and nothing to say (build) — CLOSED IN-STACK

The island reset the form, showed "You're on the list, Ada." and, on the edit page, went back to `/`. A `machine.submit` form resets and that is all. On the live desk page the new roster row is the acknowledgement, which is enough. On the edit page nothing visible happens after a save: the values stay, the page stays, and the visitor is not told it worked. This is the flash question the forms spec left for after the retrofits, and the edit page is the case that asks it. What would have helped: a place to go on commit (`submit('UPDATE', { id }, { to: '/' })`), or an element the runtime shows once on commit, the mirror of `error:form`.

**Resolution (2026-12-21)**: both were built. The register form carries `<p role="status" done:form>You're on the list.</p>`, shown on commit and hidden on the next submit, and the edit form is bound with `{ reset: false, to: '/' }`. The acknowledgement no longer names the visitor, since the text is the author's and fixed at render. A message that follows the visitor to the next page is still not built.

### 13. One form for create and update was not checked (build) — FIXED IN-STACK

`on:submit={id ? desk.submit('UPDATE', { id }) : desk.submit('REGISTER')}` is the natural way to share a form, and the check only recognised a bare call, so the form was silently unchecked. The check now follows a conditional and checks the form against each event.

### 14. A select with mapped options failed the check (build) — FIXED IN-STACK

`<select name="ticket">{TICKETS.map(...)}</select>` was typed as sending `string`, which the event's picklist rejects. The options are data, so nothing can be known about them. Such a select is now of unknown type: its name is checked and its values are not.

### 15. A control that is not part of the event must lose its name (build) — KEPT STRICT

The terms checkbox is the browser's to enforce and no field of `REGISTER`. With `name="terms"` the check reports a control the event has no field for. The fix is to drop the name: `required` still gates the submit, and a control with no name sends nothing. It reads as a rule worth one sentence in the forms guide.

**Decision (2026-12-21)**: the check stays strict. A looser mode, where the event's fields are the minimum and extra controls are allowed, is a possible later option.

### 16. Blur validation left with the island (build) — ACCEPTED

The island ran the shared field schemas on blur. A server template cannot, so a short name is now found by the server on submit and shown in the same place. The starter's "one set of schemas on both tiers" point becomes "one set of schemas, at the door". An app that wants the instant check keeps an island, as the forms guide says.

### 17. The form component takes the machine as a prop (build) — NOTE

A component cannot call `Stator.machines`, so the page passes `desk` in and the component types it `InstanceOf<typeof DeskMachine>`. The check works through the prop. It is one more prop at each use, and the type import is easy to get wrong the first time.

## After the forms decisions (2026-12-21)

`done:form`, `{ to }`, `{ reset }` and the reset of a committed form were removed. The page runtime does nothing to an accepted form, and the server says what happens with a state or a route. The starter was rebuilt on that: the desk has a `registered` state the page shows in place of the form, and the edit form posts to a route that saves and goes back to the desk. Entry 12's resolution is replaced by this.

### 18. A route cannot pass a guard's refusal back through its envelope (build)

`dispatch` hands the route `{ committed, refusal }`, and the form shows a refusal it is answered with. The envelope a handler returns carries `patches` and `directives` only, so the save route answers with `Response.json({ committed: false, refusal }, { status: 422 })` by hand. What would have helped: a returned `{ refusal }` answered as a 422.

**Fixed in-stack**: a handler that returns `{ refusal }` is answered 422 with it, and the save route does that.

### 19. A form that leaves the page loses the typed fields and the check (build)

Moving the edit form to a route means its fields arrive as text. The route needs its own schema that reads `seats` from digits and `updates` from a checkbox that is sent or not, next to the event's schema that says the same thing in typed form. Nothing compares the form's controls with the route's `body` schema, so a misspelled control name is found at runtime.

### 20. Two forms cannot share their controls (build)

The register form and the edit form have the same fields and are bound differently. The check reads a form's controls from the template that holds the `<form>`, so moving the fields to a component would leave the register form unchecked. The fields are written twice in `reg-form.stator`.

### 21. A form that stays, clears and keeps its place has no answer (design)

An add form above a growing list wants its fields emptied after each commit, with the form still on the page. A state change that swaps the form out and back does it in two steps, with a click between. The starter takes the two steps ("You're on the list." and a button back). An app that wants the one-step version has no way to ask for it from the server.

### 22. A state that outlives the page (note)

`registered` is session state, so a reload still shows "You're on the list." until the visitor goes back. That is honest, and it is also a state with one reader, which the starter's own README warns against for the edit mode.

## The auth example on route forms (2026-12-21)

`with-auth` had five plain HTML forms and a query-string ladder of four errors on the sign-in page. Every form now carries `data-stator-enhance`, each route declares a `body` schema, and a handler that says no returns `{ refusal }`. The ladder is gone. These came out of it.

### 23. A refused form with no client runtime gets a bare answer (design)

The query-string ladder worked with JavaScript off: the route redirected to `/login?error=…` and the page rendered the sentence. A refusal is a 422 with a JSON body, or a 204 when the handler returned it to a plain HTML post, so a visitor with no runtime now sees raw JSON or nothing. The spec puts a form that works with the runtime absent out of scope for 3.4. This is the first example that gave it up to get the new display.

### 24. A component can carry a route form's error element (note)

`<Field>` renders `error:for` for its own input, so each form on the sign-in page got its field errors with no markup of its own. This works because nothing checks a route form's controls. The same component inside a `machine.submit` form would leave that form unchecked (entry 20).

### 25. A checkbox in a `body` schema is awkward to write (build)

An unchecked box is not sent. `v.pipe(v.optional(v.string()), v.transform((sent) => sent !== undefined))` reads it, and the object's output type still marks the key optional, so the handler writes `membersOnly === true`. Both examples hit it. What would have helped: a documented recipe, or a helper for a posted checkbox and a posted number.

### 26. Posting a notice reloads the page to empty its form (design)

The post form sits above the live wall and wants to be empty after each post. The route answers `navigate` to `/`, the page the visitor is already on, and the reload is what clears the form. It is entry 21 again from the route side: the only ways to clear a form are to render it again or to load the page again.

## The admin example, and what the forms cannot reach yet (2026-12-21)

`backoffice` has two forms. The sign-in form moved to a route form with a returned refusal, as `with-auth` did. The customer form stayed an island.

### 27. A form whose answer arrives after the request cannot be bound in the template (design)

Saving a customer starts a database write in an effect. The dispatch is answered "committed" as soon as the guard allows it, and what the database made of it (a taken email, a deleted row, success) arrives later over the live connection. The island waits for that outcome, shows a problem under the email field, and goes back to the list when the write worked. A form bound with `machine.submit` could show the guard's refusal and nothing after it: the later problem is machine state with no way into `error:for`, and the machine cannot send the page to the list. A route form has the same limit, since a handler cannot wait for an effect. This is the case settlement and machine navigation were set aside for, and it is the common shape for any app with an async database.

**Later (2026-12-23)**: the customer form moved to a route form whose handler awaits the write, and needed nothing new. See the backoffice log, entries 14 and 15. This entry now stands for a form bound with `machine.submit` only.

### 28. A page that accepts its own POST (candidate)

Entries 19, 21, 23 and 26 share a cause: a route form's answer is a directive or a refusal, never the form rendered again. A page that handles a POST to itself and renders again with the refusal would show errors with no client runtime, bring the form back fresh after a success with no reload, and keep the form and its schema in one file where the check can read both. With the runtime present the same answer would arrive as patches. It needs no new way to bind a form: a `machine.submit` form already names its machine, event and control types, so the browser can post it to the page it is on and the framework can dispatch before it renders. That makes it an enhancement a minor release can carry. The spec is "Forms without the runtime".

### 29. Helpers for posted fields, held (decision)

A client-side shim that sends `false` for an unchecked box was considered and turned down: it would make a route's input differ with and without the runtime, and it departs from what HTML sends. The fix belongs where the form is read, as schema helpers for a posted checkbox and a posted number. Two examples have asked for them. They wait for a third.

**The third asked (2026-12-23)**: `backoffice` wrote both by hand for its customer form. See the backoffice log, entry 16.

**Built (2026-12-23)**: `formBody(schema, { seats: formNumber(), updates: formBoolean() })` on `@statorjs/stator/server`, with `formList()` for a name posted any number of times. The readers wrap any Standard Schema, so the route uses the schema its event already has. The edit route here, the notice route in `with-auth` and the three customer routes in `backoffice` use them.

## The blog example on route forms (2026-12-21)

`indie-blog` had a ladder of six query-string errors on its admin page and a session machine event, `STASH_DRAFT`, that kept the compose form's text across the failed redirect. Both forms now post with `data-stator-enhance` and their routes return refusals. The ladder, the two draft events, the draft in the machine's context and its selector are gone.

### 30. A refused form keeps its picked file (note)

The redirect could never give a file input its file back, so the old page told the author to pick the photo again. The page no longer reloads, so the file is still picked when alt text is added and the form is sent again. Nothing was built for this.

### 31. A multipart form cannot use a `body` schema for its file rules (note)

The compose route reads `formData()` itself and builds its refusals by hand, one issue per field, because the photo's rules (type, size, alt text only when there is a photo) are about a `File` and about two fields together. A hand-written refusal was enough and reads plainly. The messages moved from the page's ladder into the route, next to the rule each one states.

## The store example on bound forms (2026-12-21)

`desksmith` checkout used "Set name" and "Set card" buttons and a `SET_FIELD` event with a guard per step. Each step is now a form bound with `machine.submit`, the two submit events carry their fields, and the schemas replaced the guards. Tutorial chapter 9 teaches it that way.

### 32. A pre-filled input in an arm reads stale when written as plain access (bug, fixed)

`value={checkout.paymentLast4}` in a `match` arm showed the current value when the arm was rendered by the visitor's own POST and an empty one when the same arm was rendered again over the live connection, after the charge was declined. The arm's closure holds the instance from the page's first render, and only `read()` resolves the current one during a live pass. `value={read(checkout, c => c.paymentLast4)}` is right in both. Nothing warns about the plain access, and it works often enough to pass a first test. A compiler warning was considered and set aside, because it would also flag reads that are fine and the cause could be removed. A property read during a live pass is now answered by the machine the pass is running against, as a `read()` is, so both spellings show the same value.

### 33. A multi-step form is the model at its best (note)

Step forms need a state per step anyway, so "the next state is the answer" costs nothing here: no reset question, no navigation, and going back refills the form from the session with two `read()`s. A decline arriving after the request sits beside a schema refusal on the same form, one through `read()` and one through `error:for`, and the difference is easy to explain. This is the example to lead with.

