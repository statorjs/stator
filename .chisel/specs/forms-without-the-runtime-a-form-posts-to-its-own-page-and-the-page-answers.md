---
title: 'Forms without the runtime: a form posts to its own page, and the page answers'
status: draft
created: 2026-12-21
updated: 2026-12-21
area: template
---

## What and Why

A form bound in a template needs the page runtime for everything. With no script, a form bound with `machine.submit` sends nothing, and a form posted to a command route gets a refusal as raw JSON or an empty 204. The auth example gave up a sign-in error that used to work with JavaScript off, and the forms guide has a section telling authors to write a second code path if they care.

The answer other frameworks reach for is a page that handles its own POST. Stator can do the same without a new place to write code, because the template already says everything the server needs: which machine, which event, which fields the page fixed, and what type each control sends. The browser posts the form to the page it is on. The server reads the fields into the event, dispatches it, and renders the page in the same request. With the runtime present nothing changes: the same form sends JSON and gets patches.

The author writes the form once. The runtime is an enhancement of it and no longer a requirement.

## Success Criteria

- A form bound with `machine.submit` works with no script, with no change to the template that binds it.
- A refused form is answered with the page rendered again, status 422, with each message in its `error:for` or `error:form` element and what was typed still in the controls.
- An accepted form is answered with a 303 to the same URL, and the page shows the state its machine moved to. A refresh does not submit again.
- A form posted to a command route gets the same refused page when the route's `body` schema fails or its handler returns a refusal.
- With the runtime present, every form behaves as it does in 3.4. No wire format changes.
- `with-auth` shows a wrong password with JavaScript off, and the forms guide loses its "Without JavaScript" caveat.
- No new directive, no new export and no new file convention.

## Approach

### What you write

Nothing new.

```astro
<form on:submit={desk.submit('REGISTER')}>
  <label>email <input name="email" type="email" required /></label>
  <p role="alert" error:for="email"></p>
  <label>seats <input name="seats" type="number" min="1" value="1" /></label>
  <label><input name="updates" type="checkbox" /> email me about changes</label>
  <p role="alert" error:form></p>
  <button type="submit">register</button>
</form>
```

### What the compiler adds

A form bound with `machine.submit` is rendered with `method="post"`, no `action` (so it posts to the URL it is on), and one hidden input:

```html
<form method="post" data-event-submit="…">
  <input type="hidden" name="__stator_form" value='{"machine":"DeskMachine","event":{"type":"REGISTER"},"kinds":{"seats":"number","updates":"boolean"}}' />
  …
</form>
```

The value is the descriptor the form already carries in `data-event-submit`, plus `kinds`: what each control sends when it is not a string. The compiler reads the same control names and types it reads for the form check. The runtime ignores the hidden input, since its name is reserved and never becomes a field.

The descriptor is visitor-controlled, as the JSON body of `/__events` is. It grants nothing: the event still passes the page's event gate, its schema and the machine's guards.

### A POST to a page

A page route accepts a POST whose body has `__stator_form`. Any other POST to a page is answered as it is today.

1. The cross-site check that guards `/__events` runs first.
2. The descriptor is read and the event is checked against the events this page offers. An event the page does not offer is a 403.
3. The posted fields are read into the event by the rules a control follows in the browser, using `kinds`: a `number` is parsed and left out when empty, a `boolean` is whether the name was sent, a `list` is every value sent under the name, `address.city` builds an object, and the pressed button's name and value are a field. Fields the page fixed win over a control of the same name. The reading is one function shared with the runtime's, so the two cannot drift.
4. The event is dispatched under the session, as `/__events` dispatches it. Other sessions' live pages get their patches as usual.
5. The answer is a page.

### The answer

**Accepted.** A 303 to the same path and query. The browser loads the page, which renders whatever state the machine is in now. The form's controls are whatever that render gives them.

**Refused.** The page is rendered in the same request, status 422, with the refusal in hand. The form whose descriptor equals the posted one is the form that was submitted, and in that form:

- An `error:for` element whose field has an issue is rendered with the message and without `hidden`. An issue is matched to a field by the rule the runtime uses, longest path first.
- The control for that field is rendered with `aria-invalid="true"` and `aria-describedby` pointing at the message. The first invalid control gets `autofocus`.
- The `error:form` element gets the refusal's `message`, or the first issue the form has no element for, or its default when nothing else was shown.
- An issue for a field that has a control and no element goes to `error:form`. There is no validation bubble to fall back on without script.

The refusal is the answer to one request. It is not stored, and a GET of the same URL renders a clean form.

A refused render is never cached: it carries `Cache-Control: no-store`.

### What was typed

A refused page that empties the form is worse than the query-string ladder it replaces. On a refused render, the controls the compiler can see inside the submitted form are rendered with the posted values in place of the ones the template gave them:

| Control | Rendered with |
| --- | --- |
| text-like `<input>`, `<textarea>` | the posted string as `value` or content |
| `type="number"`, `type="range"` | the posted string as `value` |
| checkbox, radio | `checked` when its value was posted |
| `<select>` | `selected` on the posted option or options |
| `type="password"`, `type="file"` | never refilled |

This is a compiler change to how a control inside a `machine.submit` form is lowered: its `value`, `checked` or `selected` reads the posted field first when the render has one for this form. A control inside a child component is not seen and keeps the value its template gave it.

### The same form against a command route

A form posted to a command route with `data-stator-enhance` is rendered with a hidden `__stator_from` input holding the path and query of the page it was rendered on. The route never sees it: it is removed before the `body` schema runs.

When the caller wants HTML and the answer is a refusal (the `body` schema failed, or the handler returned `{ refusal }`), the framework renders the page at `__stator_from`, status 422, with the refusal shown in the form whose `action` and method match the request, and the posted values refilled as above. The path is held to a local page route, and it is a page the visitor could have requested.

An accepted route form is unchanged: a `navigate` directive is a 303.

A route form with no `__stator_from` (written by hand, or posted from another site's page) gets today's answer.

### With the runtime

Nothing changes. The runtime prevents the browser's submit, sends JSON to `/__events` or `FormData` to the route with `Accept: application/json`, and shows the answer as it does today. Two small things follow from pages that can now arrive with errors already rendered:

- `clearErrors` also clears `aria-invalid`, `aria-describedby` and `autofocus` that the server rendered, which it does not know it set.
- A page rendered refused and then enhanced behaves as any other on the next submit.

### One difference between the two paths

With the runtime, an accepted form whose machine stays in the same state keeps what was typed. Without it, the 303 loads the page fresh and the form is empty. Both are what the platform does in each case, and a form that cares gives its machine a state to show.

## Out of scope

- A page that runs author code on POST. A page still cannot dispatch from its frontmatter. Logic that is not a machine event stays in a command route.
- A form whose answer arrives after the request, from an effect. With or without script, that is settlement.
- File inputs in a `machine.submit` form. They remain a compile error.
- Controls rendered by a child component or in a callback. They post as strings and are not refilled, the same limit the form check has.
- Client islands. An island that sends with `dispatch()` needs script by definition.

## Alternatives Considered

**A `POST` handler in the page's frontmatter, as Astro has.** It reads well and it is where authors coming from Astro will look. A Stator page cannot await in its frontmatter and cannot dispatch, and both rules exist so a render never interleaves with a write. It would also be a third place to put form logic, beside machine events and command routes.

**Form actions as named exports, as SvelteKit has.** The same objection, plus a second vocabulary for something a machine event already is.

**Posting to one framework endpoint and redirecting back with the errors in the session.** This is the flash pattern. It makes a refusal into state, which the forms model has refused to do at every turn, and it needs a session write to show a typo.

**A build-time registry of control kinds, with only a form id in the hidden input.** It keeps the kinds out of the visitor's hands. They are not a secret and tampering with them yields a payload the visitor could have sent anyway, so the registry buys nothing and costs a manifest.

**Re-rendering only the form as a partial.** The runtime's patches are already the fine-grained path. With no script there is nothing to place a partial with, so the answer has to be a page.

## Open Questions

- A page and a command route can share a path (`routes/login.stator` and a `POST` in `routes/login.ts`). Does the page's form POST win when `__stator_form` is present, or is a `machine.submit` form on such a page a build error?
- Should a field with an issue and no `error:for` element be a warning in dev, now that there is no bubble to catch it without script?
- A refused render of a page with a slow `defer` makes the visitor wait for it again. Is that acceptable, or should a refused render be allowed to skip it?
- Is always-on right, or does a page need a way to say its forms require the runtime?
- Does refilling belong to route forms in the first release, or does it land with `machine.submit` forms first?

## Implementation Notes

A possible order, each step shippable on its own:

1. One field-reading function shared by browser and server, taking either a form's controls or posted `FormData` plus `kinds`.
2. The compiler emits `method="post"` and `__stator_form` for `machine.submit` forms.
3. Page routes accept the form POST: gate, read, dispatch, 303 on commit.
4. A refused render: the refusal on the render context, `error:for` and `error:form` lowered to read it, `aria-invalid` and `autofocus` on controls.
5. Refilling posted values into the controls the compiler sees.
6. Route forms: `__stator_from`, and the source page rendered for an HTML caller that was refused.

Steps 4 and 6 need a page render inside a request that has dispatched, with the read taken after the dispatch settles. This is the read atomic with the dispatch that the command and query split has always pointed to as the safe shape.
