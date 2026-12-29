# backoffice example — paper-cut log

The evidence artifact for first-party forms (3.4) and for one `each` and families (3.5): every place building a database-backed admin on the 3.3 surface was awkward, surprising, or needed a workaround. The app is `examples/backoffice`: customers in Postgres (PGlite, async driver, SQL tagged templates, no ORM), with search, sort, pagination and role-guarded writes.

Format: what happened → what it cost → what would help. Dated; append as found.

Two results that are not paper cuts, recorded because the design discussion asked:

- **No keyed collection was needed.** The list is a per-request query in a `defer`, the edit form reads one row, and nothing is shared and reactive across visitors. A collection would have been a cache with no reader.
- **No rows are held in a machine.** The two session machines hold identity and the outcome of the last write. The "guard decides, effect writes, completion reports" split held for every write.

---

## 1. Sign-in cannot be a guard when the database is async (2026-12-20, build) — BY DESIGN, docs gap only

**Adjudicated (Tony, 2026-12-20)**: intended. A session that is not signed in is redirected to a sign-in flow, and that flow lives in a route, which can await. The route verifies, establishes the session and redirects back. Nothing to change in the framework.

What is left is documentation. The authentication recipe and `with-auth` verify the password inside the `LOGIN` guard, which only works with a synchronous driver, and the recipe's one named anti-pattern is a bare identity-granting event. The route-verified shape needs exactly such an event (`SIGNED_IN { staffId, name, role }`), made safe by `serverOnly`, and the wire test forges it to prove the 403. **Would help**: the recipe showing the route-verified sign-in as the shape for an async database, with the `serverOnly` grant named as the supported exception.

**Documented**: the route-verified sign-in is in the authentication recipe ("With an async database, the route verifies").

## 2. `seed` cannot read the row again (2026-12-20, build) — BY DESIGN, but ending another person's session has no API

`with-auth` seeds a fresh machine by reading the user row by the id in the claims, so nothing but the id is trusted from the session. `seed` is synchronous, so here it cannot query, and the claims carry `name` and `role` and are trusted as they stand.

**Adjudicated (Tony, 2026-12-20)**: the claims are the durable fact for the life of a session. A role change ends that person's sessions and they sign in again. A fresh session is safer than correcting the role in place, because a session can hold other state that was built for the old role and an in-place fix relies on the developer scrubbing all of it.

**What is left**: the persistence guide should say this. Then the app needs a way to do it. Claims live in the store under the session id, so deleting the session does revoke them, but an API route can only rotate or clear the session that made the request. Nothing maps a staff id to its session ids, and app code has no handle on `disposeSession`. An admin who demotes someone else cannot end that person's session today without keeping their own index and reaching into the store. Not built here, since the example has no staff editing.

**Documented**: the persistence guide's section on what survives a deploy says the claims are the durable fact and a role change ends the session. The missing API is on the roadmap.

## 3. Three guards wanted the session's claims (2026-12-20, build)

`CREATE`, `UPDATE` and `DELETE` on `EditorMachine` each ask one question: is this person an admin. The answer is in the session's claims. A guard sees context, the event and peers, so the role has to be copied into `StaffMachine` and read as `peers.StaffMachine.canEdit`.

**Cost**: `StaffMachine` exists mostly to put the claims where a guard can reach them. It is 70 lines, plus `seed` to rebuild it from the claims it mirrors. Effects already receive `meta.session.claims()`, so the two halves of one write see identity through different doors. **Would help**: `helpers.session.claims()` in guards. The count asked for in the design discussion is three guards out of three.

## 4. `committed: true` is not "saved" (2026-12-20, build)

A dispatch answers once the guard has passed. The row is written afterwards, in the effect, and an email that is already taken is found only then. So the form island gets `committed: true`, cannot yet say whether the save worked, and has to wait for a second signal.

**Cost**: this is most of the island. An `asked` flag so the form acts only on the outcome of its own write. The outcome stored in machine context. Both form pages made `live`, which holds an SSE connection open for the length of an edit only to hear one answer. A 15-second `after` on `saving` so a write that never reports does not strand the session. About 60 lines in the island and 25 in the machine exist for this. Without JavaScript the customer form does nothing. **Would help**: the forms spec's "a submit waits for its effect, and the completion can answer the form" covers this case exactly. This app is the test for it: the unique-email path should need no `live`, no stored outcome and no flag.

**Seen in a browser (2026-12-21), twice**: a delete, and later a create, left the form stuck on "Saving…". Both writes had gone through. The cause is in the framework and not the example. A write commits twice: `saving` when the event is accepted, and `done` when the effect reports. The first reaches the page in the dispatch answer and the second over the live connection, and the client applies each when it arrives. The server sends the answer first, by 0.3 to 2.5 ms over 40 creates. A browser can still apply the later patch first: a scripted headless Chrome run of 30 creates saw `done` applied before `saving` 4 times. The page then shows `saving`, a state the server has left behind.

The form now keeps a finished outcome that arrives before the answer and acts on it once the answer says the write committed. With that, the same 30 creates all left the page, including the 4 that arrived out of order. That fixes this form. Any live page whose effect finishes quickly had the same exposure.

**Fixed in the framework**: every message on a live connection now carries its place in that connection's order, on both channels, and the page applies them in that order. The same headless Chrome run, 60 creates, then applied none out of order. In 13 of them the later patch arrived first and was held.

## 5. A live read cannot go inside a `defer` arm, so neither can an island that takes one (2026-12-20, build)

The edit form needs two things: the row, which is async and so arrives in a `defer` arm, and the write's outcome, which is a live read of `EditorMachine`. Passing `outcome={read(editor, …)}` to the island inside the arm is a compile error.

**Workaround**: a hidden `<output id="save-outcome" data-outcome={read(…)}>` beside the `defer`, which the island watches with a `MutationObserver`. The client-components guide sanctions this as "observing server-owned DOM".

**Cost**: an element that exists to carry JSON past a rule, an id two files agree on by convention, and an observer. The compile error was clear and named the fix. **Would help**: forms answering in place (cut 4) removes the need here. More generally an island in a `defer` arm is static markup with a live attribute on its own root, and the rule could allow that one position.

## 6. A row looked up in a `defer` can set the status, but nothing says so, and it cannot reach the head (2026-12-20, build; corrected the same day)

First logged as "cannot change the response". That was wrong: the response is not sent until every `defer` has resolved, so the deferred function can set `Stator.response.status`. The edit page now does, and the wire test asserts the `404` for an id with no customer.

What it took to find: reading `server/http.ts`. No guide or recipe mentions it. Three shapes failed first. JSX in a frontmatter helper is a compile error. A component rendered by the arm cannot touch `Stator.response` (a clear compile error). `const { response } = Stator` passes `stator check` and throws `ReferenceError: Stator is not defined` at render (cut 13). The shape that works is a frontmatter function that awaits the row, sets the status, and is passed to `defer`.

**Still open**: the page title cannot contain the customer's name, because the layout's `<title>` is rendered before the row exists. A redirect from the loader (status plus `Location`) should work by the same mechanism and has not been tried. **Would help**: a paragraph in the `defer` recipe: "the loader can set the status". Whether head content needs the row often enough to justify more is still the "async step before render" question, now with less evidence behind it than first claimed.

**Documented**: the `defer` recipe has "A missing row is a 404", and the routing guide points at it.

## 7. One session has one write in flight (2026-12-20, build)

`EditorMachine` is one machine per session, with one `saving` state. A second write sent while the first is in flight is not handled in `saving`, so it comes back `committed: false` with no reason, and the form says "Another save is still in flight". Two tabs editing two different customers share that one state and that one outcome.

**Cost**: acceptable for a form-at-a-time admin, and wrong the moment a list gets inline row actions (pause this customer, then that one). The alternative on today's surface is `stockroom`'s context map of phases per id, which puts the per-record workflow outside the chart. **Would help**: families. A write per customer id, each with its own `idle → saving → idle`, is what this machine wants to be. This is the app to rebuild on that API before it is frozen.

## 8. The "saved" notice is state that outlives its page (2026-12-20, build)

After a write the island navigates to the list, which shows "Ada Lovelace was updated." That sentence has to survive a navigation, so it lives in `EditorMachine`'s context and stays until it is dismissed or the next write starts. It shows again on every visit to the list in between.

**Cost**: a `CLEAR` event, a dismiss button, and a notice that is stale by the second page view. The other choice is a query-string notice (`/?saved=241`), which is what the publishing app does 26 times. **Would help**: this is the flash question the forms spec defers. One data point for it: the notice is wanted exactly once, on the next page render, and neither machine state nor the URL has that lifetime.

## 9. A helper around `dispatch` opens the page's event gate (2026-12-20, build)

The island first had `send(event)` wrapping `dispatch(EditorMachine, event)` for its three writes. `stator check` warned that the event type could not be read, so both form pages would accept every event their machines handle.

**Workaround**: three literal `dispatch` calls, with the helper taking the promise instead of the event.

**Cost**: small. The warning was specific and named both pages. Recorded because the natural refactor silently weakens a security gate, and the only signal is a warning. **Would help**: resolving an event's type through a local helper's parameter type when it is a union of literals.

## 10. `<fieldset disabled>` is a type error (2026-12-20, build)

`HTMLAttributes<'fieldset'>` has no `disabled`, so the idiomatic way to make a whole form read-only for a viewer fails `stator check`.

**Workaround**: `disabled={!canEdit}` on each of the five controls. **Would help**: add `disabled`, `form` and `name` to the fieldset attribute type. A bug, not a design question.

**Since**: a fieldset takes `disabled`, `form` and `name`.

## 11. An island attr named in the fence's props type rejects a live read (2026-12-20, build, not isolated)

With `static attrs = { outcome: (raw) => JSON.parse(raw) }` and `outcome: string` in `Stator.props<…>()`, passing `outcome={read(editor, …)}` failed with `ReadResult<string>` not assignable to `string | (string & ReadResult<string>)`. The attr was removed for cut 5 before this was reduced to a minimal case, so it may be a misuse and not a bug. It needs a reproduction before it is counted.

## 12. Editing the data module resets the machine that imports it (2026-12-20, dev)

Saving `lib/db.ts` logged "machine code changed — their sessions start fresh" for `EditorMachine`, because a machine's hash covers every module it reaches and the editor reaches the database module through its effects.

**Cost**: none that mattered, since the machine holds only the last outcome. Recorded because a machine that calls a data module will reset on every query edit during development, and an app that kept more in such a machine would notice. Working as designed.

## 13. Destructuring `Stator` passes the check and fails at render (2026-12-20, build)

`const { response } = Stator` in a route's frontmatter typechecks and compiles, then throws `ReferenceError: Stator is not defined` on the first request. `Stator.response` is rewritten by the compiler and `Stator` on its own is not a value.

**Cost**: one failed test run. **Would help**: a compile error for any use of `Stator` that is not a member access, naming the member form.

**Since**: a use of `Stator` on its own is a compile error at its line, which `stator check` reports.

---

## The customer form on a route form (2026-12-23)

The customer form was the one form left as an island after 3.4. It now posts to three command routes (`create`, `update`, `delete`) with `data-stator-enhance`, and each route awaits its write and returns a refusal. Nothing in the framework changed. The island, its client machine, the hidden element that relayed the outcome, the `saving` state and its 15-second timeout are gone, and the two form pages are no longer `live`. The example lost about 110 lines net while its tests grew.

### 14. A route that awaits the write answers everything in one response (result)

Entry 4 asked for a submit that waits for its effect. This form did not need it. The handler awaits the insert, so a taken email is in the same answer as a failed schema and a refused guard, and it lands under the email field through `error:for`. The out-of-order patches of entry 4 cannot happen, because there is one channel.

**What it means**: "a form answered by the effect its event started" has no evidence left in this app. What remains is a form bound with `machine.submit` whose write is an effect (registration log, entry 27). An app with a database can always choose a route form. The cost of that choice is entry 15.

### 15. With the write in a route, the guard is a question asked as an event (design)

The three guarded events of entry 3 were each the start of a write. Now the route writes, so the machine is only asked whether this person may: `CHANGE` has a guard and no target, no action and no payload. The handler dispatches it and returns its refusal.

**Cost**: it reads oddly. An event is something that happened, and this one is a permission check. A route also has `claims()`, so the handler could check the role itself in one line and the guard would not exist. The guard was kept because the rule then lives in the chart, is tested with a bare actor and is the same rule the page reads through `StaffMachine.canEdit`. **What it means for claims in guards**: the count of guards that wanted claims in this app is now one, not three, and that one is there by choice. The stronger form of the question is whether a route form should authorize in the route or in a machine, and the docs do not say.

### 16. The third app wrote the posted-number and posted-checkbox lines by hand (trigger)

`lib/schemas.ts` has a second version of the customer schema for what a form posts: `seats` is text turned into a number, `active` is a checkbox turned into a boolean, and the `id` of an edit is text turned into a number. Entry 29 of the registration log holds the helpers until a third app asks. This is the third.

**Found while writing it**: `v.pipe(v.optional(v.string(), ''), v.transform((sent) => sent !== ''))` types the field as a boolean that is always present. The form `v.optional(v.string())` with `sent !== undefined`, which the forms guide and two examples use, types the key as optional, and every reader then writes `=== true`. The default is the better recipe until there is a helper. A checkbox with `value=""` would defeat it.

**Built (2026-12-23)**: `formBody` with `formNumber()` and `formBoolean()`. The three routes read `seats`, `active` and `id` with them, and the second customer schema is gone.

### 17. The "saved" notice is now most of the machine (note)

Entry 8 stands. With the write lifecycle gone, `EditorMachine` is a permission guard and the last write's name, kept so the list page can say "Ada was updated" after the redirect. That is a flash message held as session state, and it is still there on the next visit until it is dismissed.

### 18. A write holds the session for as long as the database takes (note)

A route handler runs under the session's lock, and this one awaits the database inside it. A second save from the same session now waits for the first. Under the island it was refused (entry 7). Waiting is the better behaviour for a form-at-a-time admin, and it means a slow write delays that session's other requests. Not measured.

### 19. What the form gave up (note)

- **Checks before sending.** The island ran the schema in the browser. The form now relies on `required`, `min` and `max` and on the server's answer, which arrives in one round trip.
- **"Saving…" on the button.** The label no longer changes. The form carries `data-stator-pending` and the stylesheet dims the button.
- **Nothing checks the form against the route.** A control whose name is not in the `body` schema, or a field with no control, is found by running it. The form check covers `machine.submit` forms only.

### 20. Three routes that differ in one line (note)

`create.ts`, `update.ts` and `delete.ts` are the same handler around a different query: ask the machine, attempt the write, record it, navigate. The shared part is in `lib/write.ts`, and each route is still 20 lines. A list with row-level actions would add a route for each action.

---

## The row-level edit spike (2026-12-23)

A spike on the branch `spike/backoffice-row-edits`, not merged. It asks what a list with actions on its rows costs on today's surface, and whether the cost points at families. Two kinds of action were built. Pause, resume and seat buttons finish within their request. A push to a billing provider is slow, can fail, and retries with a longer wait each time, so each customer's push has a workflow of its own. All of it was run in headless Chrome.

### 21. An action that finishes in its request needs no machine per row (counterexample)

Each row has a small form posted to a route with `data-stator-enhance`, and the route awaits the write and answers `reload`. That is the whole feature: two 21-line routes and the forms.

- The row's form carries `data-stator-pending`, so each row shows its own wait with no code.
- Two rows clicked together both land.
- The reload keeps the search, the order, the page number and the scroll position, and took 21 to 37 ms from click to ready against the in-process database.
- A row deleted by someone else answers with a refusal, shown in that row.

**Cost**: the whole page loads again for one changed cell, and keyboard focus goes back to the top of the page, so pressing `+` three times means finding the button three times. **For families**: nothing here wants them. The row has no state that outlives the request.

### 22. A row from a query cannot show live state, whatever holds that state (design, the main finding)

The list comes from an async query, so it is rendered in a `defer`. A `read()` inside a `defer` arm is a compile error. So a row cannot show that its push is running, cannot disable its own button while it runs, and cannot show its own failure. The pushes are listed in a panel beside the table, which is the sibling slot the compile error recommends.

**For families**: a family would not change this. An instance is read with `read()` too, so `row.of(customer.id)` inside the deferred table is the same compile error. And the family cannot be the table's source, because the table is searched, sorted and paged by the database across 240 rows, while instances exist only for the few rows with a workflow in flight. What a database-backed list needs is a way to join the two at render: rows from the query, live state from a machine, by key. That is a change to `defer`, or a list form that takes both, and it is needed with or without families.

### 23. A workflow per record, with retries, on today's surface (result, and the real pain)

`machines/jobs.ts` is the collections-of-workflows recipe: one app machine, a map of jobs by customer id, a `phase` on each, and every handler at machine level. Three pushes ran at once, one succeeded, one failed and succeeded on its second try after 1.5 s, and one failed three times with waits of 1.5 s and 3 s. Every admin's page showed each step live. It is 108 lines.

What it cost, which is the evidence for families:

- **The chart says nothing.** The machine has one state, `open`. The workflow that matters (push, wait, push again, done or failed) is in a string field and five handlers, so the inspector and `describeMachine` show a machine that never moves.
- **The wait between tries is an effect that sleeps.** A state's `after` belongs to the machine and not to an entry. So the timer cannot be seen, cannot be cancelled when the job is dismissed, and is lost if the process restarts, leaving the job `waiting` forever.
- **Every handler starts by finding its record.** `const job = ctx.jobs[ev.id]` and a check that it is there, five times, and each guard reads the phase back out of the map.

A family would give each push a real chart, a per-instance `after` and no lookups. Instances would be created by the first push and completed on dismiss, a handful at a time, which is the size and lifecycle the families spec describes.

### 24. Reaching an app machine from a row takes three names for one intent, and loses the refusal (design)

A browser cannot send to an app machine, and neither can a route. So "push this customer" is `PUSH` on the session machine, an emit `PUSH_ASKED`, and a subscription that dispatches `START`. "Dismiss" is the same three again. The compile error that says so is clear.

**Cost**: the app machine's guard refuses a second push for a customer whose push is running, and that refusal reaches nobody. The session machine's event committed, so the route answers 200 and the form shows nothing. **For families**: unchanged unless a route can dispatch to an instance and get its answer.

### 25. The guard that was a question is an event again (note)

Entry 15 called the editor's `CHANGE` a permission check dressed as an event. `PUSH` has the same guard and is a real event: it emits. The oddness of entry 15 belongs to writes a route performs itself, not to routes in general.

### 26. `formNumber()` refused a field narrowed to two values (bug, fixed)

The seat buttons send `by` as `1` or `-1`, and the route's schema is `v.picklist([1, -1])`. `formNumber()` was typed for `number` exactly, so naming it for that field was a type error. Both readers now follow the field's type. Fixed on its own branch.

### What the spike says about families

- **Not needed** for actions that finish in their request (21). This is most of what a CRUD admin does.
- **Needed for one thing it showed**: a slow per-record job with retries (23). Today's version works and is honest about its limits, and its two real defects are the invisible chart and the timer that cannot be cancelled or restored.
- **Not sufficient**: the larger obstacle to live state in a row is the `defer` (22), and the gateway hop loses refusals (24). Families fix neither.

---

## The row actions in the example (2026-12-24)

The actions of entry 21 were built into the example, with the row as a component, `templates/customer-row.stator`. The billing push was left in the spike.

### 27. A row from a query is a component with no help needed (counterexample)

`<CustomerRow customer={customer} canEdit={staff.canEdit} />` inside the `map` of the deferred table worked the first time. The row's forms, their `error:form` slots and `data-stator-pending` all work from inside the component, and `stator check` passed with no change. The row takes plain data as a prop and reads no machine.

**What it means for one `each`**: nothing in this list would use it. A row as a handle is for a live list held in a machine. This list is rendered from a query on each request, so its rows have nothing to stay in step with. An app whose lists live in a database meets entries 21 and 22 and never meets the limit one `each` lifts.

### 28. A row component splits the table's styles in two (note)

Styles are scoped to the file that declares them. The cells are in the row component and the headings are in the page, so the padding and the rule under each line are written twice, once for `td` and once for `th`. A change to the table's spacing is two edits.

### 29. The reload is a new document (measured)

A `reload` directive on this page loads the document again. The browser keeps the scroll position, and keyboard focus goes back to the top, as entry 21 said. Pressing `+` three times from the keyboard means finding the button three times. This is the cost a database-backed list pays for every action on a row, and it is the first thing a fix for such lists should answer.

## The keyed row spike (2026-12-24)

A spike on the branch `spike/keyed-row`, not merged. It asks what it takes to change one row of a list that came from a query without loading the page again. It was built with nothing new in the framework and run in headless Chrome.

### 30. One row replaced in place, with three small parts (result)

- The row's root carries its key: `<tr data-row={customer.id}>`.
- The route answers with an `event` directive that names the row, in place of `reload`.
- A 25-line script, `static/row-refresh.js`, hears the event, fetches the page again at its current URL, and swaps in the one row with that key.

Three presses of `+` from the keyboard added three seats, in the same document, with focus still on that button and the scroll position kept. Two rows sent together were both replaced. A refusal still shows in its row. Each swap took 5 to 6 ms against the in-process database.

**What the route and the template say to each other**: one key. The route never renders anything and does not know the row's markup. The page stays the only place that says what a row looks like, for the first load and for every change.

### 31. What the cheap version costs (measured)

- **The whole page is rendered for one row.** The server runs the list query and sends 32 KB to replace a row of 1.5 KB.
- **The wait shows a gap.** The form's `data-stator-pending` is taken off when the route answers, and the row is swapped when the second request returns, 4 ms later here. On a slow connection the row would look finished, with its old value, for the length of that request.
- **A change can move the row.** With the list ordered by seats, adding a seat put the row on another page. The script found no such row in the fresh page and loaded the document again, which is right. A row that moves within the page is replaced where it stood, so the order on screen is wrong until the next load.
- **Nothing else on the page hears about it.** The count under the table, or a total, is not replaced.

### 32. The unit is the list, not the row (design)

The last two costs go away if the fresh page's list is compared with the one on screen by key: rows that are the same are left alone, so focus and scroll hold, and a row that moved, left or arrived is handled. The wire already has keyed `insert`, `remove` and `move` for a live list. So the shape that fits is "render this part of the page again and bring the screen in step by key", with the row's key as what makes that cheap, not as the address a route replies to.

**Not built**: the route answering with the row's markup. No API renders a component from a route, the route would have to know which template draws the row, and it could not tell that the row had moved.

**Set aside.** Rendering the list again to find what changed is the comparison Stator avoids. The route knows which row it wrote, so the change should be sent for that row alone. The shared list spike below does that with a machine.

## The shared list spike (2026-12-24)

A spike on the branch `spike/backoffice-shared-list`, not merged. It asks what the list costs when one machine holds every customer and everyone looking shares it. An app machine stands in for a machine keyed by organisation: it is that machine with one key. `machines/customers.ts` reads the table when it starts, takes `SEATS` and `ACTIVE` as events and writes each through with an effect. The page is live, with a keyed `each` over a selector that searches, orders and pages the rows by the URL. Run in headless Chrome with two admins and a viewer in separate sessions. The example's own tests were not updated and the routes and row component of entries 27 to 29 are left unused.

### 33. Fine-grained updates and fan-out with nothing new (result)

- One press of `+` sent the pressing page one text patch of 70 bytes, in the same document with focus kept. Click to patch applied took 10 to 19 ms.
- A second admin with the list ordered by seats got two patches, the text and a `move`, 146 bytes, and the row took its new place. This is the sort order the keyed row spike could not handle, and it needed no code.
- A page that was not showing the row was sent nothing.
- Pause and resume from one admin showed for the other, and each write was in the table afterwards.
- A viewer's event was refused by the guard with its message.

The whole feature is a 95-line machine, two events on the session machine to pass the change on, and the table. No route, no form, no `defer`.

### 34. What the shared machine cost (measured)

Every event clones the rows, and every live page runs its own search and order again on each commit.

| rows | one event | one page's view | rows as JSON |
|---|---|---|---|
| 240 | 0.35 ms | 0.06 ms | 0.03 MB |
| 2,400 | 3.1 ms | 0.2 ms | 0.34 MB |
| 24,000 | 30 ms | 2 ms | 3.5 MB |
| 240,000 | 350 ms | 34 ms | 36 MB |

So a list of a few thousand rows is comfortable and tens of thousands is not. The view cost is per open page: at 2,400 rows, a hundred open pages add 20 ms to each event.

### 35. The shared machine's refusal reaches nobody (design, the same as entry 24)

A browser cannot send to an app machine, so the page sends `SEATS` to the session machine, which emits, and the shared machine subscribes. Removing a seat from a customer with one seat, and a change to a customer that does not exist, are both refused by the shared machine's guard. Both came back `200` with `committed: true`, because the session machine's event committed. The rule that matters lives in the machine that cannot answer.

**Would help**: a page or a route sending to the shared machine and getting its answer.

### 36. The permission check sits one machine away from the data (design)

The guard that asks "may this person change a customer" is on the session machine, because that is where the role can be read, through `peers`. The shared machine trusts whatever arrives. With a machine per organisation the question becomes "may this person change a customer of this organisation", and its natural home is the shared machine's guard, which is handed no claims.

**Would help**: claims readable in a guard, which the roadmap left waiting for a case like this.

**Since**: a guard reads `sender()`, the system or a person with claims, and an event a session machine passes on keeps the sender of the first one. The shared machine's guard can ask the question itself.

### 37. A live row in a component passes the check and fails at render (bug in the check, and the case for one `each`)

Moving the row into a component with `read(row, …)` inside it passed `stator check`. The page then answered 500: `read() must be called with a machine instance produced by the framework`. The message does not say that a row's read cannot cross a component, and the check said nothing. The row stayed inline in the page, as `stockroom`'s does.

**Since**: `stator check` reports the read at its line in the component, and the render error says what a row's read needs. A row still cannot be a component.

### 38. A value read when the page rendered goes stale in a handler (note)

The first pause button sent `active: !row.active`. That value is fixed at render, so after one patch the button would have sent the same thing again. The event became a toggle with no value. `stockroom` says the same of its stepper. Nothing warns about a handler that closes over a row's field.

### 39. A branch on who is signed in, inside a live row (note)

`staff.canEdit ? <button> : null` inside the row gets a warning that the branch is chosen once. That is what is wanted here, since a role does not change while the page is open. Written as `when(read(…))` it would be a live branch in each of twenty rows.

### 40. A write that goes round the machine leaves the list stale (found by the tests)

The customer form still writes through its routes, straight to the table. The shared machine is not told, so a customer created, edited or deleted there does not show in the list until the process restarts. Four of the example's tests fail on this branch for that reason and for the forms the page no longer has. Once a machine holds a copy of the rows, every write in the app has to go through it or tell it, and nothing checks that they do.

### What the spike says

For a list small enough to hold, a shared machine gives everything the row actions wanted and that a reload could not: one cell patched, the order kept right, and every viewer in step. The four gaps are the ones named before it ran: a key for the machine (one per organisation), loading on first use and release when idle, a send that gets the shared machine's answer, and claims in its guard. A fifth turned up: a row cannot be a component, which is what one `each` is for.

## Rebuilt on a machine per organisation (2026-12-28)

The example now has two organisations and holds each one's customers in an instance of `OrgCustomers`, on the generic machines work for 4.0: `lifecycle: 'shared'`, `key`, `access` and `Machine.at(key)`. The session machine that passed row actions on is gone, and so are the two action routes.

### 41. The four gaps the spike named are closed (result)

- **A key.** `OrgCustomers.at(org)` is an instance per organisation. A second organisation was a seed change and nothing else.
- **A send that gets the answer.** The row's buttons send to the shared machine, and the page that pressed gets its answer: one patch, of the cell that changed, for a press that worked, and a 422 with `forbidden` and its message for a viewer who sent the event anyway. Entry 35's `200, committed: true` for a refused change is gone.
- **The check beside the data.** The guard reads `sender()` in the machine that holds the rows. Entry 36's check one machine away is gone.
- **Who may see it, in one place.** `access: (claims, key) => claims?.org === key` is asked for the page, the connection and every event. No query in a page repeats it, and a test that sends Umbra's page an event for Northwind's list is refused.

A row is a component again (entry 37), since a row is an entry.

### 42. The first reader sees an empty list (design, for `load`)

An instance starts when its first reader names it, and its entry effect loads the rows after that render. So the first person in an organisation to open the list is sent a page with no rows and "Loading customers…", and the live connection then inserts every row. A page that is not live would stay empty until it was loaded again. The example's tests had to wait for the load before reading the list.

**Since**: `load`. A route's render stays synchronous, and the wait happens before it: a page's machines are named by a function of the request, the framework awaits the `load` of every instance it names, and then renders once. The example's instance is `load: async (org) => ({ state: 'ready', context: { rows: await orgCustomers(org) } })`, the first person to open an organisation's list is sent the full list, and the tests no longer wait.

### 43. A page must name a key even when it has none (rough edge)

The list page takes the organisation from the session's claims, and wrote `OrgCustomers.at(claims?.org ?? '')`. The empty string does not fit the key's schema, so a visitor with no claims would have been told the page is not found.

**Since**: `at()` takes `undefined` and `null`. With no key it names nothing, the machine is handed over closed, and the page's `canReach` says no, so the page answers as it does for anyone who may not reach the instance. The page is `OrgCustomers.at(claims?.org)`.

### 44. A write that goes round the machine still leaves the list stale (entry 40, not closed)

The form routes write the table and then tell the instance, with `SAVED` and `REMOVED`. That is three places to remember, and nothing checks them. A fourth write added later, or one made by another program, would leave the list wrong until the process restarts. The row actions do not have the problem, because the event is the write.

### 45. A key in a list is a string, and an id is a number (rough edge)

The first version keyed a row by `String(customer.id)` and the row component turned `row.key` back into a number for its event. The first half was a mistake of mine: `each`'s `key` takes a number. The second half is real: a row's `key` is always text.

Keeping the key's own type on the row was tried and set aside. The row function comes before the options in `each(list, row, { key })`, so the type checker settles the row's type before it has seen what `key` returns, and the row's key came out as `string | number`. That is no better to use than text.

**What to write**: `const id = once(row, (c) => c.id)` in the row. It reads the id off the customer, typed as the number it is. The key is for the framework to find the row again, and the record is where the id lives.

### 46. Three guesses that were wrong (notes)

Written from memory and corrected by the error each time: there is no `class:name` directive (there is `class:list`, which takes objects, arrays and strings together), the `Entry` type is exported from `/collection` and not `/template`, and the `read:` shorthand does not take a pair. Each error said what was wrong and none said what to write.

### 47. The event gate lets a viewer's forged event through (note)

A viewer's page draws no buttons, and the gate still accepts `SEATS` from it, because the gate knows which events a route's templates can offer and not which this render did. The guard is what refuses. That is the gate working as designed, and it means the guard is not optional.

### 48. The instance never lets go (not closed)

An organisation's rows stay in memory until the process restarts, and a restart reads them again on the first visit. `idle` is in the spec for a later step.

### 49. One page computes its view several times (note)

The page reads `c.page(query)` for the rows, the count, the empty message and the next link, and each read filters and sorts the organisation's rows. It was not measured in this rebuild. The spec's table from the shared list spike is the measurement there is.

### 50. A page's machines as a function of the request (DX note, 2026-12-28)

The list page first named its instance in the middle of the frontmatter. It now writes `Stator.machines((request) => [StaffMachine, EditorMachine, OrgCustomers.at(request.claims<StaffClaims>()?.org)])`, and the framework calls that before the render. How it reads in this page:

- **It replaced two lines with one statement**, and the line that read the claims into a variable for the key is gone, since the key is read where the instance is named.
- **The request has two names in one fence.** Inside the function it is `request`, and four lines later the page asks `Stator.request.canReach(customers)`. That is the cost of the function being a real function with a real argument. Writing `Stator.request` inside it is a compile error that says so.
- **Using a frontmatter variable for the key is the mistake to expect**, and it is a compile error naming the variable and saying to read from the request.
- **The function only reads, and the compiler holds it to that.** It runs for every request the page takes, so it has no body of statements and a key in it calls nothing but the request. A key that needs changing into another shape is changed by the key's schema.
- **Nothing was needed for a signed-out visitor.** `request.claims()?.org` is `undefined` for one, `at(undefined)` names nothing, and `canReach` says no.

### 51. Every form goes through the machine (2026-12-29)

The three write routes and the session's editor machine are gone. `CREATE`, `SAVE` and `DELETE` are events to the organisation's machine, answered with `working`, written by an effect, and finished by a second event that updates the rows and names `navigate: '/'`. Entry 48 is closed by `idle`: an instance nobody looks at is let go and `load` brings it back.

What it took from the framework: `sender()` in actions and effects, and `navigate` on a transition. Both were built for this.

What is still done by hand, and is the thing to watch:

- **A form in progress per person.** The machine keeps `writes` and `last` keyed by staff id, with a selector that takes the staff id and the customer. A page passes both in. Two tabs of one person share a slot. This is the bookkeeping a session machine would do for nothing, and it is in the shared machine only because a shared machine cannot tell a session machine anything.
- **A late refusal is not a refusal.** A taken email arrives after the submit was accepted, so `error:for` cannot show it. The template renders it from state, beside the `error:for` element for the same field.
- **No save without script.** A form bound with `submit` sends nothing without the page runtime.

### 52. A control with a changing `disabled` is taken to send nothing (rough edge)

`disabled={!canEdit}` on each input made the form check say the form supplies `{}` to its event, with nothing pointing at `disabled`. Wrapping the controls in `<fieldset disabled={!canEdit}>` passes, since the check does not look at a fieldset. The message should name the cause, and the two spellings should be judged alike.

### 53. A `match` arm cannot render nothing (rough edge)

`none: () => null` is a type error, where `when` and a ternary both take `null`. The arm is written `() => <></>`.

### What the rebuild says

The design holds for the case it was drawn from. The example lost a machine and two routes, the permission rule is one line, and the row actions are one line each. `load` closed the empty first page. What it wants next is a release when nobody is looking.

## Not yet exercised

- **The rebuilt list and forms in any browser.** The machine per organisation, and the forms that save through it, were run through the example's tests over HTTP and a live connection, and not in a browser. Tony signed in and looked at the list on 2026-12-29, before the forms moved.
- **Browsers other than Chrome.** The customer form was run in headless Chrome on 2026-12-23: field errors, a taken email, create, edit, delete, a row deleted while its form was open, and a viewer. Firefox and Safari have not been run.
- **A Postgres server.** Only PGlite has been run. The README's `postgres` driver notes are from that package's documented API.
