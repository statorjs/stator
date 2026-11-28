---
title: Forms and inputs
description: "The forms pattern: the input owns the draft, the platform guards it, a typed event commits it, and pre-fill is an attribute at render."
sidebar:
  order: 5
---

Stator has no two-way binding. Forms follow one pattern with four moves, and the `registration` starter (`pnpm create stator --template registration`) is the worked example of all of them.

## The input owns the draft

Uncommitted typing is not machine state — nothing else needs to read it, and the browser already gives the draft a home with cursor, IME, and undo handled natively. Guard it with platform constraints, not events:

```astro
<input name="email" type="email" required maxlength="60" />
<input name="seats" type="number" min="1" max="6" value="1" />
```

A constraint prevents bad input outright. A prevented character never needs correcting, so there is nothing to jank.

## A typed event commits it

The commit boundary — submit, Enter, `change` — reads the draft once and sends one event the machine declares:

```astro
<form ref:form on:submit={submit}>…</form>
```

```ts
async submit(e: Event) {
  e.preventDefault()
  const form = this.refs.form as HTMLFormElement
  const result = await dispatch(DeskMachine, {
    type: 'REGISTER',
    name: (form.elements.namedItem('name') as HTMLInputElement).value,
    seats: (form.elements.namedItem('seats') as HTMLInputElement).valueAsNumber,
  })
  if (result.committed) form.reset()
}
```

The machine's guards run server-side and a refusal comes back `committed: false`, with the guard's reason in `result.refusal` when it gave one (see [Errors the server finds](#errors-the-server-finds)) — the form keeps the visitor's typing. Only your own successful commit clears the field, and `form.reset()` returns it to the server-rendered defaults. That is the safe writeback moment: the framework never writes into a control you are typing in.

## Pre-fill is an attribute at render

An edit form's values are server state, so they arrive as server-rendered attributes — `value` for text and numbers, `checked` for booleans, `selected` for options:

```astro
<input name="name" value={attendee.name} />
<input name="updates" type="checkbox" checked={attendee.updates} />
```

Attributes set a control's *default*, which is exactly right for pre-fill: the state provides the starting point, then the visitor owns the draft. `false`/`null` render the attribute absent, so a checkbox can pre-fill unchecked.

## Live validation is one-way

Per-field feedback is a client machine fed by events and displayed with `read()` — state flows *out* to messages and counters, never back into the control:

```astro
<input name="email" type="email" required on:blur={checkEmail} />
<p role="alert">{read(checks, (c) => c.emailError)}</p>
```

Run the same pure rule functions in the browser for instant feedback and in the machine's guard for enforcement — the server never trusts the client's copy. Truth rules the browser can't answer (duplicates, capacity) live only in the guard. The [registration starter](https://github.com/statorjs/stator/tree/main/examples/registration) shows the full two-tier arrangement.

## Errors the server finds

Some rules only the server can answer: is this email already registered, are there seats left. The guard that checks one says why it refuses with [`refuse(code, …)`](/reference/machine/#refusing-with-a-reason), and the reason comes back on the island's `dispatch()` result (the server answers 422). A field-level problem goes in `issues`, keyed by the field's name; a problem with the whole submission goes in `message`:

```ts
// machines/desk.ts
refusals: {} as 'invalid' | 'duplicate' | 'full',
// …
REGISTER: {
  when: (_ctx, ev, { reads, refuse }) => {
    const clean = cleanRegistration(ev)
    if (!clean) return refuse('invalid', { issues: registrationIssues(ev) })
    const roster = reads.RosterMachine
    if (roster.attendees.some((a) => a.email === clean.email))
      return refuse('duplicate', {
        issues: [{ path: ['email'], message: 'That email is already on the roster.' }],
      })
    if (roster.seatsTaken + clean.seats > roster.capacity)
      return refuse('full', { message: 'Not enough seats are left for a party that size.' })
    return true
  },
  emit: 'REGISTERED',
},
```

The island hands the refusal to the same client machine that holds the browser-side checks, and the same `read()` slots display it, so a server-found duplicate shows under the email field exactly where a client-found typo does. No template changes, and the inputs are never written:

```ts
const result = await dispatch(DeskMachine, { type: 'REGISTER', ...fields })
if (!result.ok) this.checks.send('UNSENT')
else if (result.committed) { /* reset, confirm */ }
else this.checks.send({ type: 'REFUSED', refusal: result.refusal })

// in the Checks machine
REFUSED: (s, e) => {
  const at = (field: string) =>
    e.refusal?.issues?.find((i) => i.path[0] === field)?.message ?? null
  s.nameError = at('name')
  s.emailError = at('email')
  s.seatsError = at('seats')
  s.refusal = e.refusal?.message ?? (e.refusal?.issues ? null : 'The desk refused this registration.')
},
```

A refusal is the answer to one dispatch, not state: the desk machine stores nothing, and a refresh shows a clean form. `refusals:` on the machine makes `refuse('duplicat')` and `result.refusal?.code === 'duplicat'` compile errors. A guard that returns plain `false` is still a refusal with no reason (a 200 with `committed: false`), which suits a stale click, such as editing a row someone else just removed.

## What about live input masks?

Formatting-as-you-type (phone masks, currency) is caret-math territory that belongs to a dedicated mask library wired through `ref:`. Machine-side, store the normalized value and format it with a selector wherever it *displays* — the input itself formats on commit, not per keystroke.
