# registration — the front desk

An event registration desk, and Stator's forms proving ground. One shared roster (a shared machine, live over SSE on every open desk), a registration form that checks your typing as you go, and a desk that checks everything again before a seat is taken.

```bash
pnpm install
pnpm dev
# open http://localhost:3000 — in two windows
```

The roster and sessions live in memory, so a restart empties the roster. Set `REDIS_URL` to keep both (`stator.config.ts`).

## What it teaches

**Forms without two-way binding, and without an island.** The inputs own the draft, and the platform's `required` / `type=email` / `min` / `max` / `maxlength` guard it natively. Nothing ever writes into a control the visitor is typing in. The form is bound with `on:submit={desk.submit('REGISTER')}`: on submit its controls become the event's fields, typed by control, so `seats` arrives as a number and `updates` as a boolean. A refused form keeps the typing and shows the answer in place. A duplicate email lands in the `error:for="email"` element under that field, and a sold-out party in the form's `error:form` line. `stator check` and the editor compare the form's controls with the event's schema, so a misspelled or missing field is an error before the page runs.

**Two validation tiers, one set of schemas.**

- *Shape rules* (`lib/schemas.ts`) are [Valibot](https://valibot.dev) schemas. The desk machine declares its events with them (`events({ REGISTER: Registration, … })`), so Stator checks every payload before a guard runs, and what the guard reads is already trimmed and lowercased. A field the schema rejects is shown beside that field, the same way a guard's refusal is. The roster's events are `serverOnly<T>()`: they arrive from the desk, already checked, so they are typed and run no validator.
- *Truth rules* only the server can answer — duplicate emails, the seat budget — live in the desk's guard, read live from the roster (`peers: [RosterMachine]`), and resolve races at the roster itself: two desks can both pass their guards in the same instant; arrival re-checks decide who got the last seat.

**Nothing writes into a form.** A form keeps what was typed, refused or accepted. The register form is emptied by being rendered again: the desk goes to `registered`, the page shows that in its place, and coming back to `open` puts a new form on the page. The inline seats editor snaps back only after a refusal, on `change`, never mid-typing.

**Pre-filled controls.** Pre-fill is an attribute at render, never a live binding. A row's name links to `/edit/:id` — a plain navigable page whose form is server-rendered with the attendee's values. URL-addressable, refresh- and back-button-native, and deliberately not live.

**Live rows.** Every roster field an edit can change is a `read()` of the row, so an update patches that row in place on every open desk. The inline seats editor gets its value as a live attr and takes another desk's change only while you're not using it.

**Editing is an address, not machine state.** Holding an "editing" mode in the desk machine would let the *mode* survive refresh while the typing (uncontrolled inputs) didn't. A mode earns machine residence only when guards or domain logic act on it (a checkout's states qualify); a mode with one render-region consumer belongs to the URL.

**The server says what happens once a form is accepted.** The page runtime does nothing to an accepted form. Registering stays on the page, so its answer is a state: `REGISTER` takes the desk to `registered`, and the page renders "You're on the list." where the form was. Saving an edit leaves the page, so that form posts to a route (`routes/edit/[id]/save.ts`) with `data-stator-enhance`. The route sends `UPDATE` to the desk and answers with a `navigate` back to `/`, or with the desk's refusal, which the form shows under the field it names. A posted form sends text, so the route's `body` schema reads `seats` from digits and `updates` from a checkbox.

**The desk holds no context.** It is guards and emits, a routing layer, with one state for a registration just made. A refusal is the answer to one submit and is shown in the page, never stored.

## Layout

```
machines/roster.ts    the shared roster (shared machine, live, race-resolving re-checks)
machines/desk.ts      per-session desk (events declared with schemas, guards, reads the roster, a `registered` state)
lib/schemas.ts        the shape rules as schemas — shared by both tiers, tested
templates/reg-form.stator      both forms (a server component: machine.submit for register, a route form for edit)
templates/row-seats.stator     inline seats editor (uncontrolled, commit on change, live attr in)
routes/index.stator   the live desk page, roster rows inline
routes/edit/[id].stator  the standalone edit page (full server render, not live)
routes/edit/[id]/save.ts the route the edit form posts to (body schema, UPDATE, navigate)
tests/                schemas, roster, and the full wire arc
stator.config.ts      Redis persistence when REDIS_URL is set
```
