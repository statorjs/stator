---
title: 'First-party forms: a form''s fields become a typed event, and the answer shows beside the field'
status: draft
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

This is the 3.4 release. It ships ahead of one `each` and families.

## Success Criteria

- A form in a server template sends its fields as a typed machine event with no island and no handler.
- One schema, the event's, types the form's fields, checks them at the door, and types the action that receives them.
- A field the schema rejects and a field a guard refuses are shown the same way, beside the field, with no code in the app.
- A refused form keeps what the visitor typed. A committed form resets.
- A form posted to a command route with a `body` schema gets the same error display, pending state and reset.
- `stator check` reports a form whose fields do not match the event it sends: a required field with no control, a control whose name the event does not have, a control whose type disagrees with the field's.
- `registration` loses its island. `with-auth` and `indie-blog` lose their query-string error ladders. `desksmith` checkout uses inputs.
- No session is reset by the release.

## Approach

### Sending: `submit`

```
<form on:submit={desk.submit('REGISTER')}>
  <input name="name" required />
  <input name="email" type="email" required />
  <input name="seats" type="number" min="1" max="6" value="1" />
  <button>Register</button>
</form>
```

`machine.submit(type, fixed?)` is to a form what `machine.send(event)` is to a button. `fixed` holds the fields the page already knows (`row.submit('RENAME', { id: row.id })`) and is typed as a partial of the event. The event sent is `fixed` with the form's fields over it, except that a field named in `fixed` cannot be overridden by a control.

The page runtime reads the form when it is submitted. The control decides the value's type, so the event crosses the wire already typed and no schema has to coerce a string:

- `type="number"` and `type="range"` send a number, and an empty one sends nothing.
- `type="checkbox"` sends a boolean. Several checkboxes sharing a name send the list of checked values.
- `type="radio"` sends the checked value.
- `<select multiple>` sends a list.
- `type="date"`, `datetime-local`, `time` and `month` send the control's string, which is already ISO.
- Everything else sends a string. An empty optional text field sends an empty string.
- A name with dots builds an object (`address.city`), and a name ending `[]` builds a list.
- A disabled control and a control with no name send nothing. A file input is refused at compile time (see Files).

The event goes to `/__events` as any event does: the per-route gate, `serverOnly`, the schema, then the guards.

### Showing the answer: `error`

A refusal is the answer to one dispatch. It is not state, no machine stores it, and a reload shows a clean form. So the runtime shows it in the DOM and clears it on the next submit.

```
<input name="email" type="email" required />
<p error:for="email"></p>

<p error:form></p>
```

- `error:for="name"` marks where a field's message goes. On a 422 the runtime finds the issue whose path is that field and sets the element's text. The element is hidden while empty.
- `error:form` marks where a message about the whole submission goes: the refusal's `message`, or a default when the refusal has neither a message nor a matching field.
- The control gets `aria-invalid="true"` and `aria-describedby` pointing at its message, and the first invalid control is focused.
- A field with an issue and no `error:for` element reports through the browser's own validation bubble (`setCustomValidity` and `reportValidity`), so a form with no error markup still tells the visitor what is wrong.
- A schema failure and a guard refusal arrive in the same envelope and are shown by the same rule. An app that wants to tell them apart listens for the existing `stator:dispatch-refused` event, which already fires from the form and carries `refusal.source`.

### Around the submit

- **Pending.** The form carries `data-stator-pending` while its POST is in flight, as a dispatching button does today, and a second submit in that time is ignored.
- **Reset.** A committed form is reset to its rendered defaults. `desk.submit('SAVE', fixed, { reset: false })` keeps the values, for an edit form that stays on screen.
- **Refused.** Nothing is written to a control. The draft is the visitor's.
- **Native validation first.** `required`, `min`, `pattern` and the rest stop the submit in the browser before any request, as they do now.

### The same form against a command route

A form with `method="post"`, an `action` and `data-stator-enhance` already posts to a command route without a page load. It gets the same treatment: a 422 from a `body` schema fills the same `error:for` and `error:form` elements, the form is pending while it posts, and it resets when the route answers 2xx. `data-stator-enhance` is documented as part of this feature under the directive name `enhance`.

A command route is the right target for a write with no rules beyond its schema, and the only target for a form with a file.

### Files

A machine event is JSON and cannot carry a file. A `type="file"` control inside a form that uses `machine.submit` is a compile error that names the fix: post the form to a command route.

### Checking the form against the event

The compiler already reads which events a page sends, for the per-route gate. For a `submit` it also reads the form's controls: their names and types are static in the template. `stator check` and the language server compare them with the event's payload type and report a required field with no control and not in `fixed`, a control the event has no field for, and a control whose type cannot produce the field's type (a text input for a `number`). A control whose name is an expression turns the check off for that form, with a note.

### An error only an effect can find

A guard is synchronous and sees context, the event and peers. A unique email or a stock level needs the database, so that rule is enforced by the effect and fails after the POST has answered. On a live page the completion event patches the page. On a page that is not live the visitor is told nothing.

`submit` therefore settles: the response to a form's event waits for the effect that the event's transition started, up to a deadline, and carries the patches of the completion event as well. The completion is an ordinary event, so its outcome is machine state shown with `read()`. When the transition that handles a completion refuses it with `refuse(code, { issues })`, that refusal is returned as the form's answer and shown by `error:for`, so "that email is taken" lands under the email field whether a guard or the database found it.

This is the smallest part of settlement, which the families plan also needs. It is specified here for one case only: one event, the one effect its transition declares, one completion.

## Out of scope

- Two-way binding, and events on each keystroke. The input owns the draft.
- Optimistic display of a submit that has not been answered.
- A form that works with the page runtime absent. See Alternatives.
- A flash message that survives a redirect. See Open Questions.
- Client-side schema validation in a server template. An island that imports a schema still does this, as the forms guide describes.
- A form that targets an app machine directly. It goes through a session machine, as every browser event does.

## Alternatives Considered

- **A plain POST with no runtime.** The form would post to a framework endpoint, which would build the event, and on a refusal re-render the page with the errors and the submitted values. It needs three things the runtime path does not: a way to turn strings into the event's types on the server, which Standard Schema cannot describe, so either coercing schemas (which then reject the typed event an island sends) or a second declaration of field types. A re-render of the page from a POST, with the submitted values written into controls, which is the writeback the forms pattern forbids. And a redirect after success with somewhere to carry a message. Each is a second mechanism beside one that already works when the runtime is present, which is every page that has an `on:`. Rejected for 3.4. A form posted to a command route with no `enhance` still works with no JavaScript, as it does today, and is the documented path for that requirement.
- **Errors as machine state.** A machine could hold `errors` in context and the page `read()` them. It makes a transient answer durable, clones it on every transition, and writes it to the session store. The 3.1 refusal design rejected this and nothing has changed.
- **A `<Form>` component.** It would own the error slots and the pending state. A directive on the author's own markup does the same with no wrapper element and no props to learn.
- **A closure that receives the form** (`on:submit={(f) => desk.send({ type: 'REGISTER', ...f })}`). It reads well and cannot work: the handler runs on the server at render, not in the browser at submit.

## Open Questions

- **Flash after a redirect.** 26 files in one app pass `?saved=1` through a redirect to show a notice once. The candidates are a one-shot value in a sealed cookie that the next render reads and clears, or nothing in the framework and a recipe. A cookie read makes the next page uncacheable for that one request. Wanted before 3.4 ships or held for evidence from `backoffice`?
- **The settle deadline and what the response says when it passes.** The proposal is 5 seconds, then the response answers as it does today (`committed: true`, no completion) and a live page still gets the patch later.
- **Whether `error:for` text is the issue's message as written.** A schema's message is developer-authored and so is a guard's, so yes is the proposal. An app that needs translation maps codes itself until the i18n investigation lands.
- **Whether `submit` is also offered on `dispatch` in an island** (`dispatch.form(Desk, 'REGISTER', formEl)`), so an island that needs client-side checks first can reuse the field reading.
- **Multi-step forms.** The proposal is nothing new: each step is a form with its own event and the machine's states are the steps. `backoffice` or `registration` should confirm that before the release.

## Implementation Notes

Not started. Order of work: the field reader and `submit` descriptor, then `error:for` and `error:form` in the runtime, then `enhance` on the same path, then the `stator check` comparison, then settle. The retrofits of `registration`, `with-auth`, `indie-blog` and `desksmith` are the acceptance test, and `backoffice` is rebuilt on it as the second.
