---
title: Forms and inputs
description: "A form sends a machine event or posts to a route, a refusal is shown beside the field it names, and the server says what happens once the form is accepted."
sidebar:
  order: 5
---

Stator has no two-way binding. The browser holds what the visitor is typing, and the form sends it once, when it is submitted. There are two ways to bind a form, and which one you want depends on what happens after it is accepted:

| The form | Bind it with | What happens next |
| --- | --- | --- |
| stays on the page | `on:submit={machine.submit('EVENT')}` | the machine's next state is what the page shows |
| goes somewhere else | `method="post"`, `action` and `data-stator-enhance` | the route answers with where to go |

Both show a refusal in the form, with what was typed still in it. Neither needs an island. The `registration` starter (`pnpm create stator --template registration`) uses one of each.

## The input owns the draft

Uncommitted typing is not machine state. The browser already gives the draft a home with cursor, IME and undo handled natively. Guard it with platform constraints, not events:

```astro
<input name="email" type="email" required maxlength="60" />
<input name="seats" type="number" min="1" max="6" value="1" />
```

## A form that sends an event

`machine.submit('EVENT')` binds a form to an event the machine declares. When the form is submitted, the page runtime reads its controls into that event and sends it:

```astro
---
const [desk] = Stator.machines([DeskMachine])
---
<form on:submit={desk.submit('REGISTER')}>
  <label>name <input name="name" required /></label>
  <label>email <input name="email" type="email" required /></label>
  <label>seats <input name="seats" type="number" min="1" max="6" value="1" required /></label>
  <label><input name="updates" type="checkbox" /> email me about schedule changes</label>
  <button type="submit">register</button>
</form>
```

```ts
// machines/desk.ts
events: events({
  REGISTER: browserAllowed(v.object({ name: Name, email: Email, seats: Seats, updates: v.optional(v.boolean(), false) })),
}),
```

A control's `name` is the field it fills. The event must be declared with a schema in [`events()`](/reference/machine/#declaring-events), because the schema is what checks the fields, and it cannot be `serverOnly`.

### What a control sends

The control decides the type of what it sends, so the event's schema keeps its natural shape (`seats` is a number) and the same event can come from a form, an island or server code.

| Control | Sends |
| --- | --- |
| `type="number"`, `type="range"` | a number, and nothing when empty |
| one `type="checkbox"` | `true` or `false` |
| checkboxes that share a name | the list of the checked ones' values |
| `type="radio"` | the checked value, and nothing when none is checked |
| `<select>` | a string |
| `<select multiple>` | a list |
| everything else | its string, the empty string included |

- `name="address.city"` builds an object, and `name="tags[]"` a list.
- The button that submitted the form sends its `name` and `value`, as it does in a form the browser submits. Two buttons named `intent` with the values `draft` and `publish` are one field of the event.
- A disabled control and a control with no name send nothing. A checkbox the browser should enforce and the event has no use for, such as agreeing to terms, is a `required` checkbox with no `name`.
- An empty text field sends `''`, so a field that must not be empty says so in its schema (`v.minLength(1)`).

A `type="file"` input in one of these forms is a compile error, since a machine event is JSON. A form with a file [posts to a route](#a-form-that-goes-somewhere-else).

### Fields the page already knows

`submit` takes the fields the page fixed at render as a second argument. A control cannot override one:

```astro
<form on:submit={todos.submit('RENAME', { id: todo.key })}>
  <input name="title" once:value={todo.title} />
</form>
```

A fixed field saves the form a hidden input. **It is not a check.** A request made by hand can carry any `id`, so the event's guard decides whether this sender may rename that row. The guard never takes who is sending from a field of the event. See [Dispatching events](/guides/dispatching-events/).

### The form is checked against its event

A control's name and type are static in the template, so the editor and `stator check` compare the form with the event's schema:

- A field the event needs and no control supplies is an error on the `<form>` tag.
- A control the event has no field for is an error on the control's `name`.
- A control whose type cannot produce the field's type is an error too: a text input for a `number`, or a `<select>` with an option the event does not accept.

A field fixed by `submit`'s second argument needs no control. The check reads the controls written inside the `<form>` in the same template. A component with a literal `name` prop counts as a control of unknown type, and a form whose controls are rendered in a callback such as `.map(...)` cannot be checked, which the compiler warns about at the control.

## A refusal is shown in the form

Mark where a field's message goes with `error:for`, and where a message about the whole submission goes with `error:form`:

```astro
<form on:submit={desk.submit('REGISTER')}>
  <label>email <input name="email" type="email" required /></label>
  <p role="alert" error:for="email"></p>

  <p role="alert" error:form></p>
  <button type="submit">register</button>
</form>
```

Both render hidden. When the form is refused, the page runtime:

- puts each issue's message in the element for its field, and shows it
- marks the control `aria-invalid`, points its `aria-describedby` at the message and focuses the first invalid control
- reports a field that has an issue and no element through the browser's own validation bubble
- puts the refusal's `message` in the `error:form` element, or an issue the form has no field for

When there is nothing else to show, the `error:form` element gets a default, which is the text you rendered it with or "That could not be submitted." Everything is cleared on the next submit.

A payload that fails the event's schema and a guard that calls [`refuse()`](/reference/machine/#refusing-with-a-reason) are shown by the same rule. The schema answers for shape. The guard answers what only the server can know:

```ts
// machines/desk.ts
REGISTER: {
  // `ev` has passed the schema: the email is trimmed and lowercased.
  when: (_ctx, ev, { peers, refuse }) => {
    const roster = peers.RosterMachine
    if (roster.attendees.some((a) => a.email === ev.email))
      return refuse('duplicate', { issues: [{ path: ['email'], message: 'That email is already on the roster.' }] })
    if (roster.seatsTaken + ev.seats > roster.capacity)
      return refuse('full', { message: 'Not enough seats are left for a party that size.' })
    return true
  },
  to: 'registered',
  emit: 'REGISTERED',
},
```

A field-level problem goes in `issues`, keyed by the field's name, and lands under that field. A problem with the whole submission goes in `message`, and lands in `error:form`. A refusal is the answer to one submit and is not state: the machine stores nothing, and a refresh shows a clean form. [When an event doesn't go through](/guides/event-failures/) has the refusal's full shape.

Style the states with plain CSS. The form carries `data-stator-pending` while its POST is in flight, and ignores a second submit in that time:

```css
input[aria-invalid='true'] { border-color: var(--error); }
form[data-stator-pending] button { opacity: 0.6; }
```

## Once the form is accepted

The page runtime does nothing to an accepted form. It is not emptied, nothing is shown, and the page does not move. What the visitor sees next is the state the machine moved to, so give the form's machine a state for it:

```ts
// machines/desk.ts
initial: 'open',
states: {
  open: { on: { REGISTER: { when: /* … */, to: 'registered', emit: 'REGISTERED' } } },
  registered: { on: { ANOTHER: { to: 'open' } } },
},
```

```astro
{match(read(desk, (d) => d.state), {
  open: () => <RegForm desk={desk} />,
  registered: () => (
    <div>
      <p role="status">You're on the list.</p>
      <button type="button" on:click={() => desk.send({ type: 'ANOTHER' })}>register another party</button>
    </div>
  ),
})}
```

Going back to `open` renders the form again, so it comes back empty.

**A form is reset when its event commits.** What was sent is not left in the form to be sent again, so a form that adds something is ready for the next one. The reset is the browser's own: each control goes back to the value it was rendered with. For a form that edits a record and stays on the page, render the saved value in the control's `value`. The patch for it lands before the reset, so the form shows what a reload would. A refused event leaves the form as the visitor typed it, to be corrected.

**A form whose event started an effect is not reset.** Where the event commits to a `saving` state and the database may still refuse what was sent, a reset at the commit would throw away what the visitor has to correct. The answer to the event says it started work, and the form keeps what was typed until the page moves on or renders it afresh. A form that should keep what was typed after any commit says so: `on:submit={desk.submit('REGISTER', {}, { reset: false })}`. A form posted to a route with `data-stator-enhance` is reset the same way when the route takes it, and opts out with `data-stator-reset="false"`. A route's answer carries no patches for the page, so an enhanced form that saves and stays where it is should either navigate back to its own page, which renders it afresh, or opt out. The `desksmith` starter's checkout is the multi-step version: a form per state, each bound to the event that leaves it. [The tutorial's last step](/tutorial/09-async-effects/) builds it.

When the next thing to show is another page, the transition says so with `navigate`, and the page that submitted the form goes there. See [Dispatching events](/guides/dispatching-events/).

## A form that goes somewhere else

A form that ends on another page posts to a [command route](/guides/api-routes/). `data-stator-enhance` has the page runtime send it, so the page stays put while the route decides:

```astro
<form method="post" action={`/edit/${id}/save`} data-stator-enhance>
  <label>name <input name="name" value={name} required /></label>
  <p role="alert" error:for="name"></p>
  <label>seats <input name="seats" type="number" value={seats} required /></label>
  <p role="alert" error:for="seats"></p>
  <label><input name="updates" type="checkbox" checked={updates} /> email me about schedule changes</label>

  <p role="alert" error:form></p>
  <button type="submit">save changes</button>
</form>
```

```ts
// routes/edit/[id]/save.ts
import { defineApiRoute, formBody, formBoolean, formNumber } from '@statorjs/stator/server'
import { Registration } from '../../../lib/schemas.ts' // the schema the UPDATE event uses

const EditForm = formBody(Registration, { seats: formNumber(), updates: formBoolean() })

export const POST = defineApiRoute({
  machines: [DeskMachine],
  body: EditForm,
  handler: async (request, { dispatch }) => {
    const id = String(request.params.id)
    const { committed, refusal } = await dispatch(DeskMachine, { type: 'UPDATE', id, ...request.body })
    if (!committed && refusal) return { refusal }
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
```

### Reading what a form posts

A posted form is text. A number arrives as its digits, a ticked checkbox as `on`, an unticked one not at all, and a `<select multiple>` as one value, several or none. `formBody` wraps the schema you already have and says how to read the fields that are not text:

| Reader | A posted field becomes |
| --- | --- |
| `formNumber()` | a number when it is a plain decimal one (`3`, `-2.5`, `1e3`), and no value when it is empty |
| `formBoolean()` | `false` when it was not posted, or is `false`, `0`, `off` or `no`. `true` when it is `true`, `1`, `on` or `yes` |
| `formList()` | a list, whether the name was posted once, several times or not at all |

- A reader only turns text into a value. Anything it does not recognise (`0x10`, `Infinity`, `12abc`, a boolean of `maybe`) is left as the text it was, and the schema refuses it with the message you wrote for that field.
- Rules stay in the schema: a minimum, a whole number, how many decimal places. So `Registration` above is the same schema the machine's event uses.
- The schema is any [Standard Schema](https://standardschema.dev), and a reader named for a field of the wrong type is a type error.
- A value that already has its type passes through, so the same route takes a JSON body.
- A checkbox with a `value` of its own (`value="agree"`) is not a yes or no. Its field is that string, optional.
- On a route the list is named `tags`, with no `[]`. A field name with a dot in it is not read as an object here.

Three things answer the form:

- **The `body` schema.** A body that fails it is refused before the handler runs, and each issue is shown under its field.
- **A returned refusal.** A handler that returns `{ refusal }` is answered 422 and the form shows it. Pass on the one `dispatch` handed back when a guard refused, or write your own: `{ refusal: { code: 'bad-credentials', message: "That email and password didn't match." } }`.
- **A directive.** `{ type: 'navigate', to }` sends the page there. `{ type: 'reload' }` loads the current page again, which is how a route form that stays comes back empty.

The `error:for` and `error:form` elements, the pending attribute and the second-submit rule are the same as for a form that sends an event. What differs is what is sent. The request is `FormData`, so every value is a string, and the route's schema does the coercion, as `seats` and `updates` do above. A file input works here, and [file uploads](/recipes/file-uploads/) covers it.

A route form's controls are not checked against anything, since its schema belongs to the route and not to an event.

## Pre-fill is an attribute at render

An edit form's values are server state, so they arrive as server-rendered attributes: `value` for text and numbers, `checked` for booleans, `selected` for options.

```astro
<input name="name" value={name} />
<input name="updates" type="checkbox" checked={updates ?? false} />
```

That is a prop or a value loaded for the request. A value that comes from a machine is written with [`once:`](/guides/templates/#a-value-rendered-once), which says the control starts from it and does not follow it:

```astro
<input name="title" once:value={todo.title} />
<RegForm desk={desk} once:name={attendee?.name} once:seats={attendee?.seats} />
```

`false` and `null` render the attribute absent, so a checkbox can pre-fill unchecked. The framework never writes into a control the visitor is typing in.

## Feedback before the submit

The platform's constraints cover most of it: `required`, `type="email"`, `min`, `maxlength` and `pattern` stop a submit before anything is sent. For a message the moment a field is left, use an [island](/guides/client-components/) with a client machine. State flows out to the message and never back into the control:

```astro
<input name="email" type="email" required on:blur={checkEmail} />
<p role="alert">{read(checks, (c) => c.emailError)}</p>
```

Write each field's rule once, as a schema, and use it on both tiers. The machine declares its events with the schemas, and the island imports the same schemas by name and runs them as the visitor types. The server never trusts the client's copy. See [checking a form with the machine's schema](/guides/client-components/#checking-a-form-with-the-machines-schema).

An island can also send the event itself with `dispatch()` and place the refusal wherever it likes. [When an event doesn't go through](/guides/event-failures/) has that version in full.

## Without JavaScript

Showing a refusal in the form is the page runtime's work. A form bound with `machine.submit` sends nothing without it. A route form still posts, and the route still navigates on success with a 303, but a refusal reaches the browser as a bare response with nowhere to be shown. A form that has to render its errors with no script leaves `body` off its route, checks in the handler and redirects back to the page with the reason.

## What about live input masks?

Formatting as you type (phone masks, currency) means moving the caret correctly, and that belongs to a dedicated mask library attached through `ref:`. In the machine, store the normalized value and format it with a selector wherever it is shown. The input formats on commit, not on each keystroke.
