---
title: Dispatching events
description: "Typed, machine-mediated dispatch from templates, API routes, and client islands."
sidebar:
  order: 8
---

Dispatch is how state changes. You address a machine by its imported definition and send it a typed event, with no magic strings.

```ts
dispatch(CartMachine, { type: 'ADD_ITEM', productId: id })
```

The event is checked against the events the machine declares (`EventInputOf<typeof CartMachine>`). A wrong `type` or a missing field is a compile error, and the same declaration is what the server checks the payload against when it arrives.

## Where dispatch happens

- **In a template handler**: `on:click={() => cart.send({ type: 'ADD_ITEM', productId: id })}`, the read instance's `send`. The handler is serialized at render time, and the page runtime POSTs the event to `/__events` when it fires.
- **In an [API route](/guides/api-routes/)**: `dispatch(Machine, event)` from the handler's helpers, entirely server-side.
- **In a [client island](/guides/client-components/#committing-to-the-server)**: `dispatch(Machine, event)` from `@statorjs/stator/client` crosses the wire to the server machine. See [Client dispatch](#client-dispatch).
- **In server code with no request behind it**, such as a webhook, a cron job or `boot`: `app.dispatch(Machine, event)`, which reaches a [shared machine](/guides/shared-machines/).

A shared machine with a `key` has an instance per key, and every one of these names the instance it means with `Machine.at(key)`: `dispatch(OrgCustomers.at(orgId), event)`. From a browser, that reaches only an instance the page named.

Calling a machine's `send` on the server outside a render throws. In a template `send` describes an event for the page to send, and it is not a way to send one from server code.

`app.dispatch` is on the app object, which `createApp` and `createDevApp` both return:

```ts
import Board from './machines/board.ts'

const app = await createApp({ /* … */ })

// e.g. inside a webhook handler or a setInterval:
await app.dispatch(Board, { type: 'SWEEP' })
```

It sends the event, persists the machine if it opted in, and fans the change out to every live connection whose page reads it. A cron job can move a dashboard in real time.

## Who may send

Being able to send an event is not permission to send it. Three things decide, and each is yours to write:

- **A [shared machine](/guides/shared-machines/#who-may-reach-it-access) is closed until its `access` rule opens it.** A browser the rule refuses gets a `403` and the machine never sees the event.
- **An event says who sends it.** In the machine's `events()` map, `serverOnly` marks an event only server code sends, and a browser that posts one is refused. `browserAllowed` marks one a page may send. Every event is marked one way or the other, so no event is open to a browser without someone having decided. See [server-only events](/recipes/server-only-events/).
- **Everything else is the guard's.** A browser that may reach a machine may send it every event that is not `serverOnly`, whatever buttons the page draws. An event that only some people may send needs a guard that reads `claims()` on a session machine, or [`sender()`](/reference/machine/#reading-who-sent-the-event) on a shared one.

The mark goes on the event in the machine's [`events()` map](/reference/machine/#declaring-events):

```ts
events: events({
  POST: browserAllowed(v.object({ text: v.string() })), // a visitor's
  SWEEP: serverOnly(),                        // a timer's
  IMPORTED: serverOnly<{ rows: Row[] }>(),    // an effect's
}),
```

`stator check` holds you to it for the events it can see. An event that a [flow](/guides/flows/) or an `after` timer sends to a shared machine, and that a browser the machine's `access` lets in could send too, is an error until it is marked `serverOnly`. Otherwise that browser could send the same event and be taken for the server.

Take who someone is from the server: the session's claims, `sender()`, or the machine's own context. A field of the event is whatever the browser chose to send.

## Cross-machine fan-out

A dispatch records every touched machine. When the machine [emits](/concepts/composition/#emits-and-flows) a fact, the [flows](/guides/flows/) that hear it send their events on, the machines those reach are persisted too, and on a live route the changes fan out to connected sessions.

## How patches come back

The dispatch triggers a [recompute](/concepts/reactivity-and-reads/#recompute-and-diff), and the response is a [patch list](/concepts/rendering-and-patches/) that targets only the changed slots.

A transition can also send the page that asked somewhere else, with `navigate`:

```ts
PLACE: { to: 'placed', navigate: '/thanks' },
OPEN: { navigate: (ctx, ev) => `/orders/${ev.id}` },
```

Only the page whose event led to the transition goes. When the transition follows an effect that event started, the page is sent on over its live connection once the effect completes. Other pages that read the machine are patched and stay where they are, and an event with no page behind it moves nobody. A route's `dispatch` reports it as `navigate` on its result.

## Client dispatch

From a client island, dispatch to a server machine over the same `/__events` wire:

```ts
import { dispatch } from '@statorjs/stator/client'

const result = await dispatch(CartMachine, { type: 'ADD_ITEM', productId: id })
if (result.committed) {
  // the transition actually happened
}
```

A machine an island imports only to dispatch to collapses to an identity stub (`{ name }`) in the browser bundle. The event types travel and the machine's body never does. A machine the island passes to `use()` is the other case: it [runs in the browser](/concepts/server-client-boundary/#running-a-machine-or-addressing-one).

`dispatch` never throws. It resolves with a `DispatchResult`:

- **`ok`** is `true` when the server processed the event and answered. A refusal is an answer, so it is `ok: true`.
- **`committed`** is `true` when the event committed a transition. `ok && !committed` means the payload failed its schema or a guard dropped it, and the UI should not pretend something happened.
- **`refusal`** says why, when there is a reason: `{ code, source, message?, issues? }`. `code` is typed by the machine's `refusals:` vocabulary, plus `'invalid'`.
- **`patchCount`** is the number of patches applied to this page. A committed event may patch zero slots here if the machines it touched aren't bound on the current route.
- **`error`** is present only when `ok` is false: `{ phase: 'network' | 'timeout' | 'http', status?, message? }`.

[When an event doesn't go through](/guides/event-failures/) has every outcome, the status the server answers with, and what to show for each.

## What a page may send

`/__events` accepts an event only when the page it names **offers** it: some template or island that page can render sends that event type. The list is read from your source, not from what a visitor happens to see. A button inside an inactive `when` arm, a `defer` section or a row that isn't rendered yet still counts, so a slow click is never refused for arriving late.

What the rule excludes is what no UI sends. An effect's completion (`CHARGE_OK`), an `after:` timer's event, an event only a flow sends: none appears in a template, so a browser that posts one gets a **403**. That holds without any declaration from you, and marking such an event [`serverOnly`](/recipes/server-only-events/) refuses it on every page.

- **Write event types as literals.** The list is built from `{ type: 'ADD' }` in `machine.send(…)` and `dispatch(Machine, …)`. A type computed at runtime can't be listed, so a page that has one stays open, accepting every event its machines handle. `stator check` warns and names the line. Branch to one send per type to close it.
- **It is per machine.** The event's machine has to be one of the page's own: one the route names in its `machines`, or one its code imports, as an island that dispatches does. A page that sends `CLEAR` to its cart does not let a browser post `CLEAR` to another machine.
- **It is per page.** An event the product page sends is refused when posted under the cart page's route. A test that posts to `/__events` has to name a page that offers the event.
- **It is not authorization.** The list is by event type and the same for every visitor: an admin-only button puts its event on the page's list for everyone. Whether this visitor may commit it is still the machine guard's decision.

`events: { gate: 'warn' }` in `stator.config.ts` logs what would be refused and lets it through, for rolling the rule onto an existing app. `'off'` disables it.

### Payloads are checked against the machine's schemas

A machine that declares its events with [`events()`](/reference/machine/#declaring-events) gives each one a schema, and the server runs it on every event that arrives, after the checks above and before any guard:

```ts
events: events({
  SET_FIELD: browserAllowed(v.object({ field: v.picklist(['name', 'email']), value: v.string() })),
  CLEAR: browserAllowed(),
})
```

- A payload the schema admits reaches the machine as the schema's output: undeclared keys are dropped, and a field typed `'name' | 'email'` holds one of those two strings. A guard does not check types again.
- A payload it does not admit is refused with a **422**: `committed: false` and `refusal: { code: 'invalid', source: 'schema', issues }`, one issue per failing field with its `path` and `message`. No guard runs and nothing changes.
- An event declared `null` arrives as `{ type }` alone.

Issue messages go to the browser as written, whether they are the validator's own or yours (`v.email('That is not an email address.')`), so keep server data out of them.

A schema says what a payload is made of. Whether it is true (the email is not taken, a seat is left) and whether this visitor may send it are still the guard's to decide.

**Every event has an entry in the map.** A machine's events are declared with `events()` and nowhere else, so there is no event the server takes without something to check it against. A machine with no `events` handles none, and a handler for an event the map does not declare is a type error, and an error when the machine is defined.

An event body is capped at 64 KiB (`events.maxBytes`). A larger one is refused with a 413 before it is parsed.

## Failure and retry semantics

Every event POST carries an `eventId`. Network and timeout failures retry with backoff under the same id, and the server's replay cache makes a duplicate that did arrive safe to send again, so a flaky connection can't apply an event twice. Non-2xx responses are terminal immediately: the server saw the event and answered.

What a final failure fires, and what to show when an event is refused or fails, is in [When an event doesn't go through](/guides/event-failures/).
