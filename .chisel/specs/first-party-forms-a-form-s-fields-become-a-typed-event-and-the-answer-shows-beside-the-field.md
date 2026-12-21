---
title: 'First-party forms: a form''s fields become a typed event, and the answer shows beside the field'
status: ready
created: 2026-12-20
updated: 2026-12-20
area: template
---

## What and Why

A form is the most common thing a Stator app does and the part that takes the most code. A server template's `on:submit` sends an event whose payload was fixed when the page rendered, so it carries nothing the visitor typed. To send a field, an app writes a client island that reads the controls by hand, or posts to a command route that parses the form, checks it, redirects, and passes any error back in the query string.

The evidence is in every app built on Stator:

- The `registration` starter needs a 300-line island for five fields.
- The publishing package built on Stator has 48 `<form>` tags and 45 command routes, 26 files that read `?saved=` or `?error=` from the query and map codes to copy with a ladder of ternaries, and a session machine event (`STASH_DRAFT`) whose only job is to keep what was typed across a failed redirect.
- `desksmith` avoids inputs in its checkout and uses "Set name" buttons.
- `data-stator-enhance`, the attribute that posts a form to a route without a page load, appears in no guide.

The parts already exist. An event has a schema at its door (`events()`), a guard can refuse with a code, a message and issues by field (`refuse`), a command route can declare a `body` schema, both answer a failure with one 422 envelope, and the page runtime marks a dispatching element pending and retries under an idempotency key. What is missing is the join: a form whose fields become the event, and a place on the page for the answer.

This is the 3.4 release, on its own, ahead of one `each` and families. It is additive, so a breaking improvement stays possible at 4.0 once real apps have used it.

## Success Criteria

- A form in a server template sends its fields as a typed machine event with no island and no handler.
- One schema, the event's, types the form's fields, checks them at the door, and types the action that receives them.
- A form whose controls do not match the event it names is an error in the editor, in the dev overlay and in `stator build`: a required field with no control, a control the event has no field for, a control whose type cannot produce the field's type, an event the machine does not take from the browser.
- A field the schema rejects, a field a guard refuses and a field the database rejects are shown the same way, beside the field, with no code in the app.
- A form keeps what the visitor typed, refused or committed. What the page shows once a form is accepted is the state its machine moved to.
- A form posted to a command route with a `body` schema gets the same error display and pending state.
- `registration` loses its island. `with-auth` and `indie-blog` lose their query-string error ladders. `desksmith` checkout uses inputs.

## Approach

### What you write

A form names a machine and an event.

```
---
import Desk from '../machines/desk.ts'
const [desk] = Stator.machines([Desk])
---
<form on:submit={desk.submit('REGISTER')}>
  <input name="name" required />
  <input name="email" type="email" required />
  <p error:for="email"></p>
  <input name="seats" type="number" min="1" max="6" value="1" />
  <label><input name="updates" type="checkbox" /> Send me updates</label>
  <p error:form></p>
  <button>Register</button>
</form>
```

- `machine.submit(type, fixed?, options?)` is to a form what `machine.send(event)` is to a button. It is an expression evaluated at render and returns a descriptor, as `send` does.
- `fixed` holds the fields the page already knows: `on:submit={row.submit('RENAME', { id: row.id })}`. It is typed as a partial of the event's input, and a control cannot override a field it names.
- The machine is unchanged, and the event's schema is the one it already has:

```ts
events: events({
  REGISTER: v.object({
    name: v.pipe(v.string(), v.minLength(1)),
    email: Email,
    seats: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(6)),
    updates: v.boolean(),
  }),
}),
```

- The event must have a schema. `submit` naming an event declared as a type only (`events: {} as Events`) is a compile error that names the fix, since nothing would check what the visitor typed.
- The event goes to `/__events` as any event does: the per-route gate, `serverOnly`, the schema, then the guards.

### What a control sends

The control decides the value's type, and the page runtime reads it when the form is submitted. The event crosses the wire already typed, so the schema stays the natural shape (`seats: v.number()`) and the same event can be sent by a form, an island or server code.

- `type="number"` and `type="range"` send a number. An empty one sends nothing, so an optional number stays optional.
- `type="checkbox"` sends a boolean. Several checkboxes sharing a name send the list of checked values.
- `type="radio"` sends the checked value, typed as the union of the `value` attributes when they are literals.
- `<select>` sends a string, or the union of its literal options. `<select multiple>` sends a list.
- `type="date"`, `datetime-local`, `time` and `month` send the control's string, which is already ISO.
- Everything else sends a string. An empty optional text field sends an empty string.
- `name="address.city"` builds an object, and `name="tags[]"` builds a list.
- The button that submitted the form sends its `name` and `value`, as HTML does. No other button sends anything.
- A disabled control and a control with no name send nothing. A file input is a compile error (see Files).

### Checking the form against the event

A sender is already typed by the schema's input and a handler by its output (`engine/events.ts`). A form is one more sender.

The compiler reads the form's controls, whose names and types are static in the template, and builds the type of what the form sends. The virtual TSX that the language server and `stator check` already type-check gets one generated line per form, with each property mapped back to its control:

```ts
__form(desk.submit('REGISTER'), { name: '' as string, email: '' as string, seats: 0 as number, updates: false as boolean })
```

`submit` is typed so that the second argument must match the event's input, less whatever `fixed` supplied. TypeScript reports the rest, and the error lands on the control:

```
routes/register.stator:6:1   REGISTER needs `email`, and no control in this form is named `email`.
routes/register.stator:9:10  `seats` is a number in REGISTER. This control sends a string. Use type="number".
routes/register.stator:10:17 REGISTER has no field `updatse`.
routes/register.stator:6:28  'REGISTR' is not an event DeskMachine takes from the browser.
```

- Required and optional come from the schema: an optional field needs no control.
- A `serverOnly` event is not in the type `submit` accepts, so a form cannot name one.
- The first version reports TypeScript's own message at the right position. The sentences above are a second pass in `stator check`.
- The same control map (`{ seats: 'number', updates: 'boolean' }`) is kept in the build beside the per-route event gate. Nothing reads it at runtime in 3.4. It is what would let the server decode a plain urlencoded POST into the typed event later, with no schema introspection.

**What is not checked.** A form whose controls are rendered by `each`, or whose `name` is an expression, has no static control map. The check is off for that form and `stator check` prints a note naming it, so the gap is visible. This is the escape hatch for a form built from data, and the forms guide says so with the risk stated.

**An unchecked form fails loudly at runtime.** The schema still refuses a wrong payload with a 422. In dev, a schema refusal for a field the form has no control for is reported in the overlay as a bug in the form, and is not shown to the visitor as their mistake.

**Controls and components.** Pages own the controls and components wrap them. The raw `<input>` stays in the file that has the form, where it is checked, and a component supplies the label, layout and error slot around it:

```
<Field label="Email" error="email">
  <input name="email" type="email" required />
</Field>
```

`<Field>` renders its children and a `<p error:for={props.error}>`, with no new mechanism. Shared input styling is site CSS on the raw element. A component that renders the control itself (`<TextField name="email" />`) works at runtime. For the check, a component with a literal `name` prop counts as a control of unknown type, so a missing or misspelled field is still caught and only the type comparison is skipped. A component cannot declare what it sends in 3.4.

### Showing the answer

A refusal is the answer to one dispatch. It is not state, no machine stores it, and a reload shows a clean form. The runtime shows it in the DOM and clears it on the next submit.

```ts
when: (_ctx, ev, { peers, refuse }) =>
  peers.RosterMachine.has(ev.email)
    ? refuse('duplicate', { issues: [{ path: ['email'], message: 'That email is already registered.' }] })
    : true,
```

- `error:for="name"` marks where a field's message goes. On a 422 the runtime finds the issue whose path is that field and sets the element's text. The element is hidden while empty.
- `error:form` marks where a message about the whole submission goes: the refusal's `message`, or a default when the refusal has neither a message nor a matching field.
- The control gets `aria-invalid="true"` and `aria-describedby` pointing at its message, and the first invalid control is focused.
- A field with an issue and no `error:for` element reports through the browser's own validation bubble (`setCustomValidity` and `reportValidity`), so a form with no error markup still tells the visitor what is wrong.
- A schema failure and a guard refusal arrive in the same envelope and are shown by the same rule. An app that wants to tell them apart listens for the existing `stator:dispatch-refused` event, which already fires from the form and carries `refusal.source`.
- The message shown is the issue's message as written by the schema or the guard.

### Around the submit

- **Pending.** The form carries `data-stator-pending` while its POST is in flight, as a dispatching button does today, and a second submit in that time is ignored.
- **Nothing is written to a control**, whether the form was refused or committed. The draft is the visitor's, and the page runtime never resets a form.
- **Native validation first.** `required`, `min`, `pattern` and the rest stop the submit in the browser before any request, as they do now.

### Once the form is accepted

The page runtime does nothing to an accepted form. What happens next is the server's decision, and it is made with what already exists.

A form that stays on the page gets its answer from the machine's state. The event's transition moves the machine, and the template renders what that state shows:

```ts
states: {
  open: { on: { REGISTER: { when: /* … */, to: 'registered', emit: 'REGISTERED' } } },
  registered: { on: { ANOTHER: { to: 'open' } } },
}
```

```
{match(read(desk, (d) => d.state), {
  open: () => <form on:submit={desk.submit('REGISTER')}>…</form>,
  registered: () => <p role="status">You're on the list.</p>,
})}
```

- The success message is a state's markup. No directive marks it.
- A form is cleared by being rendered again. Coming back to `open` puts a new form on the page, with its rendered values.
- A form whose state does not change keeps its fields as typed. Text the visitor typed was never server state, so no patch reaches it.

A form that leaves the page posts to a command route, and the route answers with a `navigate` directive, as a sign-in does. `machine.submit` takes no options.

### The same form against a command route

For a write with no rules beyond its schema, and for any form with a file:

```
<form method="post" action="/admin/contacts/save" data-stator-enhance>
  <input name="email" type="email" />
  <p error:for="email"></p>
  <input name="avatar" type="file" />
</form>
```

- `data-stator-enhance` is the attribute that exists today. It is documented and given the same error slots and pending state. The runtime does not reset the form.
- The route's `body` schema answers 422 in the same envelope, so `error:for` works unchanged.
- This path posts real FormData, so its schema is form-shaped and does its own coercion.
- Without the attribute it is a plain HTML form and works with no JavaScript, as it does today.

### Files

A machine event is JSON and cannot carry a file. A `type="file"` control inside a form that uses `machine.submit` is a compile error that names the fix: post the form to a command route.

### An error only an effect can find

A guard is synchronous and sees context, the event and peers. A unique email or a stock level needs the database, so that rule is enforced by the effect and fails after the POST has answered. On a live page the completion event patches the page. On a page that is not live the visitor is told nothing.

A form's POST therefore settles: the response waits for the effect that the event's transition started, up to a deadline, and carries the patches of the completion event as well. A completion transition can both commit and answer the form:

```ts
REGISTER: { to: 'saving', effect: async (_ctx, ev) => {
  try { await attendees.insert(ev); return { type: 'SAVED' } }
  catch (e) { return isUnique(e) ? { type: 'TAKEN', field: 'email' } : { type: 'FAILED' } }
} },
// in `saving`
TAKEN: {
  to: 'open',
  answer: (_ctx, ev) => ({
    code: 'duplicate',
    issues: [{ path: [ev.field], message: 'That email is already registered.' }],
  }),
},
```

- The machine leaves `saving`, and the answer is returned in the form's response and shown by `error:for`, so the message lands under the field whether a guard or the database found it.
- `refuse` keeps its one meaning: nothing committed. `answer` is for a transition that does commit and still has something to tell the form that started it.
- An answer with no form waiting (the deadline passed, or the event came from server code) is dropped. It is not state.
- The deadline is 5 seconds. Past it the response answers as it does today (`committed: true`, no completion), and a live page still gets the patch when the effect finishes.
- This is the smallest part of settlement, which the families plan also needs. It is specified here for one case only: one event, the one effect its transition declares, one completion.

## Out of scope

- Two-way binding, and events on each keystroke. The input owns the draft.
- Optimistic display of a submit that has not been answered.
- A form that works with the page runtime absent. See Alternatives.
- A flash message that survives a redirect. A form that answers in place shows its machine's state, and one that leaves posts to a route. A message on the page it lands on is still not built.
- Client-side schema validation in a server template. An island that imports a schema still does this, as the forms guide describes.
- A form that targets an app machine directly. It goes through a session machine, as every browser event does.
- A component that declares the controls it renders.

## Alternatives Considered

- **FormData on the wire, with a schema that coerces.** The event's schema would have a form-shaped input and a typed output (`zfd.numeric()`, `zfd.checkbox()`). It works on the wire with no JavaScript and a file can ride along. It makes the event form-only, since an island sending `{ seats: 2 }` fails the schema unless it accepts both shapes. It needs a form helper for each validator, and Valibot, the documented default, has none. Its type check is weaker, since every control is a string and only names can be compared. And it leaves the unchecked checkbox and one-versus-many cases to each schema. Rejected for machine events. It is the right shape for a command route, which receives real FormData.
- **A plain POST with no runtime.** The control map makes the decode possible later. What stays unsolved is the answer: a re-render of the page from a POST with the submitted values written into controls, which is the writeback the forms pattern forbids, and a redirect after success with somewhere to carry a message. Not in 3.4. A form posted to a command route with no `enhance` works with no JavaScript today and is the documented path for that requirement.
- **Errors as machine state.** A machine could hold `errors` in context and the page `read()` them. It makes a transient answer durable, clones it on every transition, and writes it to the session store. The refusal design rejected this and nothing has changed.
- **A refused completion.** `TAKEN` could be refused with `refuse(code, { issues })`. A refusal commits nothing, so the machine would stay in `saving`. `answer` on a committing transition is the alternative chosen.
- **A `<Form>` component.** It would own the error slots and the pending state. A directive on the author's own markup does the same with no wrapper element and no props to learn.
- **A closure that receives the form** (`on:submit={(f) => desk.send({ type: 'REGISTER', ...f })}`). The handler runs on the server at render, not in the browser at submit.
- **Shipping in 4.0 with the schema requirement.** Forms are additive, and a major would make every app take the breaking ledger to get them and freeze the API before real apps have used it. Forms ship in 3.4 and are the reason to adopt `events()`. 4.0 then requires what most apps already did, and carries any cutover the soak shows is needed.

## Open Questions

- **Whether the field reader is also offered to an island** (`dispatch.form(Desk, 'REGISTER', formEl)`), so an island that runs client-side checks first can reuse it.
- **Multi-step forms.** The proposal is nothing new: each step is a form with its own event and the machine's states are the steps. `registration` or `backoffice` should confirm that before the release.

## Implementation Notes

Order of work:

1. `submit` and the field reader in the page runtime. Built. The schema requirement and the `serverOnly` refusal are render-time errors until step 4 makes them type errors. `on:` takes a descriptor directly, so `on:submit={desk.submit(...)}` needs no arrow function.
2. `error:for` and `error:form`. Built. An `error:form` element rendered with text keeps that text as its default, so an app can word it. An issue for a field the form has neither a control nor an element for is shown in `error:form`.
3. The same path for a form posted to a route. Built, for `data-stator-enhance`: error display and the pending guard. The `enhance` spelling and the reset it did were removed.
4. The control map and the generated check. Built, in part. The check runs in the editor and `stator check`, with TypeScript's own messages at the control. A missing field lands on the `<form>` tag. An unchecked form is a compiler warning at the control that makes it so. A file input in a `machine.submit` form is a compile error. Not built: the check in the dev overlay and `stator build`, the plain-sentence messages, the control map kept in the build, the dev-overlay report for a schema refusal the form has no control for, and `serverOnly` events and schema-less machines as type errors (both are render-time errors).
5. `done:form` and `to`, added after the registration rebuild. Built, then removed with the reset and `{ reset }`: see the decision record of 2026-12-21.
6. Settle and `answer`. Not built and not in 3.4: see the decision record of 2026-12-21.

The soak has three layers. The retrofits of `registration`, `with-auth`, `indie-blog` and `desksmith`. `backoffice`, rebuilt on forms. Then the publishing app and the site built on it, with a paper-cut log that decides what changes at 4.0 and whether a flash is needed. The forms guide is rewritten with a section on unchecked forms, and the tutorial gains a forms chapter.

## Decision record (2026-12-20, Tony)

- The control decides the value's type. FormData with a coercing schema was considered and rejected for machine events.
- A dynamic form turns the check off. It must fail loudly at runtime and the docs must state the risk.
- Pages own controls and components wrap them. Raw inputs styled by site CSS is the recommended idiom.
- A completion transition answers the form with `answer`. `refuse` keeps meaning nothing committed.
- No flash in 3.4.

## Decision record (2026-12-21, Tony, after the registration rebuild)

- The missing acknowledgement of a committed form is the finding that matters most. A success state of the form's machine answers it.
- Validation on blur stays an island's job. An app shares its schemas between the machine and the island.
- The server decides what a form does once it is accepted: reset, clear, navigate. The page runtime has no policy of its own and assumes nothing.
- That needs no new API. A form that stays on the page is answered by a state of its machine, which the template renders, and a form that leaves posts to a command route that answers with `navigate`. `answer` on a transition and navigation from a machine are not built.
- `machine.submit` takes no options. `{ reset }`, `{ to }`, the reset of a committed form and `done:form` are removed.
- There is no `enhance` attribute. A form posted to a route is marked `data-stator-enhance`, as before, and is never reset by the runtime.
- The pressed button sends its name and value, to match HTML.
- An empty text field sends an empty string. A schema that wants something says so (`v.minLength(1)`).
- Forms go straight to 3.4.0, with no `next` release.
- A control the event has no field for stays an error. A looser check, where the event's fields are only the minimum a form must supply, is a possible later option and is not built.
- Forms ship in 3.4, not 4.0.
