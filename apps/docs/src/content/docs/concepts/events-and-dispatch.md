---
title: Events and dispatch
description: "The write half of the loop: how a click becomes a typed event, what commit means, and what the wire guarantees."
sidebar:
  order: 4
---

[Reads](/concepts/reactivity-and-reads/) declare what the page shows. This page is the other half of the loop, how anything changes. In Stator there is one way: **send a typed event to a machine**. There are no setters, no mutations from the template and no REST endpoints for state.

## The event is the API

A machine declares its events up front, each with the schema of its payload. Every sender (a template handler, an island, a command route) sends one of them:

```ts
events: events({
  ADD_ITEM: browserAllowed(v.object({ productId: v.string() })),
  CLEAR: browserAllowed(),
})
```

You address a machine by its imported definition, and the event type-checks against that machine's declared events at the call site. There is no URL to construct and no string channel to keep in sync. A wrong `type` or a missing field is a compile error, on both sides of the wire. The same declaration is checked at runtime where an event arrives from outside, so a handler receives what the schema describes, whatever a browser sent.

If you come from a SPA plus an API, this replaces two layers at once: the client-side mutation layer and the endpoint it calls.

## Who may send, and who sent

Typing says what an event looks like. It does not say who may send it, and in Stator **guards are what make an app secure**. Three things decide whether an event is taken:

- **Whether the sender reaches the machine.** A session machine is reached by its own session and by no other, and one with an `access` rule only by a session the rule lets in. A [shared machine](/guides/shared-machines/) is reached by the sessions its `access` rule lets in, and with no rule no browser reaches it.
- **Whether a browser may send the event at all.** An event only server code raises is declared `serverOnly`, and a browser that sends it is refused.
- **The transition's guard.** `when` is the machine's own rule, and it is the only place a rule about this event from this person can live. It reads who sent the event from `sender()`.

**Identity comes from the server's own state, never from the event's payload.** A payload is whatever a browser chose to send, so an event that carries a `userId` field to say who is acting is a bug waiting for someone to send another person's id. See [Dispatching events](/guides/dispatching-events/) for the rules and [Shared machines](/guides/shared-machines/) for `access` and `sender()`.

## From click to commit

The whole path, for a template handler like `on:click={() => cart.send({ type: 'ADD_ITEM', productId: product.id })}`:

1. **At render**, the handler is serialized into `data-event-*` attributes on the element. It is not browser code. The payload closes over render-scope values (this row's `product.id`), and the browser never runs your frontmatter.
2. **On click**, the page runtime reads those attributes and POSTs the event descriptor to `/__events`, carrying the session cookie and the current route.
3. **On the server**, the session's machines are [restored from the store](/concepts/sessions-and-state/). The transition runs, guard first and then the action against a draft, and commits.
4. **Recompute** diffs the route's registered bindings and the response returns a [patch list](/concepts/rendering-and-patches/) for exactly the slots whose values changed.
5. **The runtime applies the patches.** There is no client-side re-render step, because the DOM positions were already known.

A transition can also send the page somewhere: `navigate: '/thanks'` on the transition moves the page whose event led to it, and no other page.

While the POST is in flight, the dispatching element carries [`data-stator-pending`](/reference/client/#runtime-signals). The runtime owns that CSS hook, so "loading" state is never a flag in your machine.

## Commit is a fact, not a hope

The server is where guards live, so the server's answer is what happened, and the click is only a request. A dispatch reports three separate facts:

- **ok**: the server processed the event and answered.
- **committed**: the event committed a transition. A guard that drops an event is a normal outcome and not an error. `ok && !committed` means the machine declined, and the UI should not pretend otherwise. A guard can say why, and the result carries the reason as `refusal`.
- **patchCount**: what changed on this page. A committed event can patch zero slots here, when the machines it touched are not bound on this route. The state still changed, and live routes elsewhere still see it.

A reason answers one dispatch and the machine stores nothing. A reason that later guards act on belongs in a state instead (a declined payment is a `declined` state). [When an event doesn't go through](/guides/event-failures/) covers each outcome and what to show for it.

This is also why there is no optimistic-update layer: a button that announces success before `committed` is guessing at a guard's decision. The [latency question](/introduction/why-stator/#the-latency-question) covers what Stator does instead.

## What the wire guarantees

Every event POST carries a unique id. A network failure or a timeout retries under the same id, and the server answers a duplicate with the original response instead of applying it again, so a flaky connection cannot commit twice. Live list patches are not idempotent, and this replay is what makes retrying them sound. A dead connection becomes an explicit failure after a deadline instead of a hang. The details are in [Dispatching events](/guides/dispatching-events/).

Concurrent events to the same session are serialized. A per-session lock means transitions never interleave, which is why actions can be plain mutations with no CAS or version checks.

## Three faces, one primitive

- **Template handlers** call `instance.send(event)` on a read instance, serialized at render as described above. This is the default for pages.
- **Islands** call `dispatch(Machine, event)` from `@statorjs/stator/client`. The imported server machine collapses to a `{ name }` stub in the bundle, so the event types travel and the machine's body never does.
- **Server code** calls `dispatch(Machine, event)` in a [command route](/guides/api-routes/), and `app.dispatch` where no session is attached (a webhook, a cron job). What happens between machines is a [flow](/guides/flows/).

The addressing, the typing and the commit semantics are the same in all three. Only the sender's location differs. The [dispatching guide](/guides/dispatching-events/) covers each in detail.

## Where typing lives

One deliberate boundary: **keystrokes are not events.** Typing should not wait on the network, so a draft belongs to the input element itself. What crosses to a server machine is the committed fact: a typed event sent on change or submit, or a native form POST handled by a [command route](/guides/api-routes/). A template handler's payload is fixed at render time. It can carry this row's product id, and never the input's current value. See [Forms and inputs](/guides/forms-and-inputs/).
