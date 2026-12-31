---
title: When an event doesn't go through
description: "Telling a committed event from a refused or failed one, in an island and on a page with no island."
sidebar:
  order: 8.5
---

A visitor clicks, the event goes to the server, and most of the time it commits. When it doesn't, Stator tells you what happened and leaves what to show to you. This page covers how to tell the outcomes apart and where to handle each one: in an island, which has the result in hand, and on a server-rendered page, which gets an event instead.

## Three outcomes

Every send ends one of three ways:

- **Committed.** A transition fired.
- **Answered, not committed.** The server answered and said no. The payload failed the event's schema, a guard refused with a reason, a guard refused without one, or the current state does not handle the event.
- **Failed.** The event never reached a machine, or the answer did not arrive: a network failure, a timeout, or an HTTP error.

| What happened | Server answers | Island `dispatch()` result | Event fired |
|---|---|---|---|
| Committed | 200 | `{ ok: true, committed: true, patchCount }` | none |
| The payload failed the event's schema, or a guard refused with `refuse()` | 422, with `refusal` in the envelope | `{ ok: true, committed: false, patchCount: 0, refusal }` | `stator:dispatch-refused`, with `refusal` |
| A guard returned `false`, or the state does not handle the event | 200, `committed: false` | `{ ok: true, committed: false, patchCount }`, no `refusal` | `stator:dispatch-refused`, no `refusal` |
| Turned away before any machine saw it (400, 403, 404, 413, or a middleware status). A `403` is an event the page does not offer, one marked `serverOnly`, or a shared machine this visitor may not reach | that status, `{ "error": "…" }` | `{ ok: false, committed: false, patchCount: 0, error: { phase: 'http', status, message } }` | `stator:dispatch-error` |
| A 5xx, or any error body that is not JSON | that status | `error: { phase: 'http', status }`, no `message` | `stator:dispatch-error` |
| A 2xx whose body is not a JSON object | that status | `error: { phase: 'http', status, message: 'malformed response body' }` | `stator:dispatch-error` |
| No response, after two retries | nothing | `error: { phase: 'network' }` | `stator:dispatch-error` |
| Too slow: each attempt aborts at 10 seconds, after two retries | nothing | `error: { phase: 'timeout' }` | `stator:dispatch-error` |

Read it as two questions. `ok` asks whether the machine answered; `committed` asks whether it said yes. `refusal` and `error` are never both present: a refusal is an answer, so it is never reported as `stator:dispatch-error`, and a listener for "something went wrong" does not fire for a mistyped email.

A refusal is `{ code, source, message?, issues? }`, where each issue is `{ path, message }` and `path` names a field of the event (`['email']`). `source` says who refused: `'schema'` when the payload failed the event's schema, with the code `'invalid'`, `'guard'` when a guard called [`refuse()`](/reference/machine/#refusing-with-a-reason), and `'route'` when a command route's handler refused on its own account. Branch on `code`; show `message` and `issues` to the visitor. A 422 whose body has no `refusal` object (an app middleware's own 422, or a proxy's error page) counts as a failure, not a refusal.

A refusal with no reason is usually a stale click: the button's state moved on before the event arrived. It carries nothing to show, and the server answers it with a 200 on purpose. The recipes below say nothing for it.

## In an island

`dispatch()` resolves with the result and never rejects, so an island branches on it and hands each case to its client machine. The order is always the same: `!result.ok` first, then `committed`, and the last arm is the one that may carry `refusal`.

A server machine that refuses with reasons:

```ts title="machines/rsvp.ts"
import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'

export default defineMachine({
  name: 'RsvpMachine',
  lifecycle: 'session',
  events: events({
    RSVP: v.object({ email: v.pipe(v.string(), v.email('Enter an email address.')) }),
  }),
  context: { email: null as string | null, closed: false },
  initial: 'open',
  states: {
    open: {
      on: {
        RSVP: {
          when: (ctx, ev, { refuse }) => {
            if (ctx.closed) return refuse('closed', { message: 'Replies closed on Friday.' })
            if (ctx.email !== null) return refuse('duplicate')
            return true
          },
          do: (ctx, ev) => {
            ctx.email = ev.email
          },
        },
      },
    },
  },
})
```

Each refusal shows one part of the shape: `closed` carries a `message`, `duplicate` is a bare `code` the island words for itself, and `invalid` carries `issues`. That last one is not in the guard: it is what the event's schema answers when the email is malformed, before the guard runs.

The island that sends to it. Field errors go under the field, a message goes in the form's alert line, and a failure says nothing was saved:

```astro title="templates/rsvp-form.stator"
<rsvp-form>
  <form ref:form on:submit={submit}>
    <label>
      email
      <input name="email" type="email" required />
    </label>
    <p role="alert">{read(notice, (n) => n.emailError)}</p>
    <p role="alert">{read(notice, (n) => n.formError)}</p>
    <p role="status">{read(notice, (n) => n.done)}</p>
    <button type="submit">RSVP</button>
  </form>
</rsvp-form>

<script>
  import type { DispatchError, Refusal } from '@statorjs/stator/client'
  import RsvpMachine from '../machines/rsvp.ts'

  const Notice = machine(
    {
      emailError: null as string | null,
      formError: null as string | null,
      done: null as string | null,
    },
    {
      events: {} as
        | { type: 'CONFIRMED' }
        | { type: 'REFUSED'; refusal?: Refusal }
        | { type: 'UNSENT'; error: DispatchError },
      on: {
        CONFIRMED: (s) => {
          s.emailError = s.formError = null
          s.done = "You're on the list."
        },
        REFUSED: (s, e) => {
          const r = e.refusal
          const at = (field: string) => r?.issues?.find((i) => i.path[0] === field)?.message ?? null
          s.emailError = at('email')
          s.formError =
            r?.message ??
            (r?.code === 'duplicate' ? "You've already replied." : r?.issues ? null : 'That RSVP was not accepted.')
          s.done = null
        },
        UNSENT: (s, e) => {
          s.emailError = s.done = null
          s.formError =
            e.error.phase === 'http'
              ? 'The server turned this away. Reload the page and try again.'
              : "The server couldn't be reached, so nothing was saved. Try again."
        },
      },
    },
  )

  export class RsvpForm extends StatorElement {
    notice = use(Notice)

    async submit(e: Event) {
      e.preventDefault()
      const form = this.refs.form as HTMLFormElement
      const email = (form.elements.namedItem('email') as HTMLInputElement).value
      const result = await dispatch(RsvpMachine, { type: 'RSVP', email })
      if (!result.ok) {
        this.notice.send({ type: 'UNSENT', error: result.error })
      } else if (result.committed) {
        form.reset()
        this.notice.send('CONFIRMED')
      } else {
        this.notice.send({ type: 'REFUSED', refusal: result.refusal })
      }
    }
  }
</script>
```

Inside `if (!result.ok)` the type has narrowed, so `result.error` is defined with no further check. The messages are client-machine state: they belong to this page and this visitor, they die with the page, and the input keeps the visitor's typing because nothing writes to it (see [forms and inputs](/guides/forms-and-inputs/)). A form that needs none of this, because a refusal belongs beside its fields, is bound in the template with no island: see [forms and inputs](/guides/forms-and-inputs/#a-refusal-is-shown-in-the-form).

## In a server template

A template button has no caller to return a result to. Instead, the page runtime fires one of two events from the element that sent: the `data-event-*` element (the button), or the form for `on:submit`. Both bubble, so a listener on `window` hears every one, and a listener on any ancestor hears the ones from inside it.

| Event | `detail` |
|---|---|
| `stator:dispatch-refused` | `{ machine, event, refusal?, timestamp }`. `refusal` is present only when the guard gave a reason. |
| `stator:dispatch-error` | `{ machine?, event?, phase, status?, message?, timestamp }`, the same `phase`, `status` and `message` as `DispatchError`. `machine` and `event` are absent for an [enhanced form submit](/reference/client/#runtime-signals) to an API route. |

An enhanced submit posts to an API route, not to a machine, so it only ever fires `stator:dispatch-error`, with `status: 422` when the route refused. A refused form also shows the refusal in its own `error:for` and `error:form` elements, whichever way it is bound. `event.target` is the element that sent. Two sends have no element in the page to fire from, and fire on `window` directly: an island's `dispatch()`, and a send whose element a patch removed while the POST was in flight. A listener on `window` still hears them; a listener on an ancestor does not.

The listener itself is script, and app script lives in an island. The buttons stay in the server template: a small island placed once beside them does the listening.

### A page-level toast

One island in the layout turns both events into a line of text for the whole page:

```astro title="templates/fault-toast.stator"
<fault-toast>
  <p role="alert">{read(fault, (f) => f.message)}</p>
</fault-toast>

<script>
  const Fault = machine(
    { message: null as string | null },
    {
      events: {} as { type: 'SHOW'; message: string } | { type: 'CLEAR' },
      on: {
        SHOW: (s, e) => {
          s.message = e.message
        },
        CLEAR: (s) => {
          s.message = null
        },
      },
    },
  )

  export class FaultToast extends StatorElement {
    fault = use(Fault)

    connectedCallback() {
      super.connectedCallback()
      const refused = (e: Event) => {
        const { refusal } = (e as CustomEvent).detail
        if (!refusal) return // a refusal with no reason: nothing to say
        this.fault.send({ type: 'SHOW', message: refusal.message ?? "That wasn't accepted." })
      }
      const failed = () => this.fault.send({ type: 'SHOW', message: "That didn't go through. Try again." })
      const sent = () => this.fault.send('CLEAR')
      window.addEventListener('stator:dispatch-refused', refused)
      window.addEventListener('stator:dispatch-error', failed)
      window.addEventListener('stator:event-sent', sent)
      this.track(() => {
        window.removeEventListener('stator:dispatch-refused', refused)
        window.removeEventListener('stator:dispatch-error', failed)
        window.removeEventListener('stator:event-sent', sent)
      })
    }
  }
</script>
```

Put `<FaultToast />` in the layout. `stator:event-sent` fires on `window` for every send, so the message clears when the visitor tries again. `this.track()` removes the listeners when the island disconnects.

The toast also hears island `dispatch()` outcomes, which fire on `window`. If your islands show their own messages, skip those with `if (e.target === window) return` at the top of each listener. That also skips a send whose button a patch removed mid-flight, which is usually the right call: the thing it was about is gone.

### A scoped boundary

Part of a page can explain its own failures and keep them from the toast. Give the section an island that listens on its parent element and stops the event there:

```astro title="routes/cart.stator" side="none"
---
import CartMachine from '../machines/cart.ts'
import CheckoutNote from '../templates/checkout-note.stator'

const [cart] = Stator.machines([CartMachine])
---
<section class="checkout">
  <button on:click={() => cart.send({ type: 'CHECKOUT' })}>Pay</button>
  <CheckoutNote />
</section>
```

```astro title="templates/checkout-note.stator"
<checkout-note>
  <p role="alert">{read(note, (n) => n.message)}</p>
</checkout-note>

<script>
  const Note = machine(
    { message: null as string | null },
    {
      events: {} as { type: 'SHOW'; message: string } | { type: 'CLEAR' },
      on: {
        SHOW: (s, e) => {
          s.message = e.message
        },
        CLEAR: (s) => {
          s.message = null
        },
      },
    },
  )

  export class CheckoutNote extends StatorElement {
    note = use(Note)

    connectedCallback() {
      super.connectedCallback()
      const scope = this.parentElement
      if (!scope) return
      const refused = (e: Event) => {
        const { refusal } = (e as CustomEvent).detail
        if (!refusal) return
        e.stopPropagation()
        this.note.send({ type: 'SHOW', message: refusal.message ?? 'Your cart changed. Review it and try again.' })
      }
      const failed = (e: Event) => {
        e.stopPropagation()
        this.note.send({ type: 'SHOW', message: "Payment didn't go through. Nothing was charged. Try again." })
      }
      const clear = () => this.note.send('CLEAR')
      scope.addEventListener('stator:dispatch-refused', refused)
      scope.addEventListener('stator:dispatch-error', failed)
      scope.addEventListener('click', clear)
      this.track(() => {
        scope.removeEventListener('stator:dispatch-refused', refused)
        scope.removeEventListener('stator:dispatch-error', failed)
        scope.removeEventListener('click', clear)
      })
    }
  }
</script>
```

The event reaches the section before it reaches `window`, so `stopPropagation()` there is "handled here": the toast stays quiet for this section and still hears everything else. A refusal with no reason is not stopped, so it goes on to the toast, which ignores it too. The note clears on the next click inside the section, which is the visitor trying again.

A scope is any element. Nest them and the nearest one that stops the event wins. If a patch replaces the region holding the note, the message goes with it, which is the right lifetime: what it described is gone.

## What none of this catches

These outcomes are about one send. Three things are not, and need their own handling:

- **A patch that fails to apply.** The answer arrived, but a patch threw while it was applied. The runtime skips it, applies the rest of the batch and the response's directives, and fires `stator:patch-error` on `window` with `{ patch, error, timestamp }`. No element sent it and no scope contains it: the page no longer matches the server in that spot. On a live route the next reconnect's sync converges it; on any other route a reload does.
- **A list that no longer matches the server.** A keyed `each` is patched row by row, and each patch names the row it expects to find. A page that is not live can fall behind, for example when the same visitor changes the list in a second tab. When the next answer finds a different row where it expected one, the runtime applies none of that list's remaining patches, fires `stator:patch-diverged` on `window` with `{ patch, timestamp }`, and reloads the page. The event itself was committed, so the reloaded page shows it. Nothing needs handling here. Listen for the event only to record how often it happens: a page that diverges often is a candidate for `live: true`.
- **A fault in an island's own code.** A handler that throws, or an async handler that rejects, goes to `window.onerror` or `unhandledrejection`, like any other script error. The island stays mounted. Point your error tracker at those.
- **Connection state on a live page.** Whether the live channel is up is page-level state, not the outcome of a send: `data-stator-connection` on `<html>` and the `stator:connection-state` event, described in [runtime signals](/reference/client/#runtime-signals). During an outage a click also fails with `phase: 'network'`, so the visitor can get a banner and a toast at once. For one voice, hide the toast with `html[data-stator-connection='disconnected'] fault-toast { display: none; }`.
