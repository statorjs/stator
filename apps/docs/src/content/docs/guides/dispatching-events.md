---
title: Dispatching events
description: "Typed, machine-mediated dispatch from templates, API routes, and client islands."
sidebar:
  order: 8
---

Dispatch is how state changes. You address a machine by its imported definition and send a typed event — no magic strings.

## Typed, no magic strings

```ts
dispatch(CartMachine, { type: 'ADD_ITEM', productId: id })
```

The event is checked against the events the machine declares (`EventInputOf<typeof CartMachine>`). A wrong `type` or a missing field is a compile error, and the same declaration is what the server checks the payload against when it arrives.

## Where dispatch happens

- **In a template handler** — `on:click={() => cart.send({ type: 'ADD_ITEM', productId: id })}` (the read instance's `send`). The handler is serialized at render time; the page runtime POSTs the event to `/__events` when it fires.
- **In an [API route](/guides/api-routes/)** — `dispatch(Machine, event)` from the handler's helpers, entirely server-side.
- **In a [client island](/guides/client-components/#committing-to-the-server)** — `dispatch(Machine, event)` from `@statorjs/stator/client` crosses the wire to the server machine. Details below.

## Cross-machine fan-out

A dispatch records every touched machine. Subscribers ([`subscribes`/`emits`](/concepts/composition/#subscribes--emits)) react, their machines are persisted, and on a live route the changes fan out to connected sessions.

## How patches come back

The dispatch triggers a [recompute](/concepts/reactivity-and-reads/#recompute-and-diff); the response is a [patch list](/concepts/rendering-and-patches/) targeting only the changed slots.

## Client dispatch

From a client island, dispatch to a server machine over the same `/__events` wire:

```ts
import { dispatch } from '@statorjs/stator/client'

const result = await dispatch(CartMachine, { type: 'ADD_ITEM', productId: id })
if (result.committed) {
  // the transition actually happened
}
```

A machine an island imports only to dispatch to collapses to an identity stub (`{ name }`) in the browser bundle — the event types travel, the machine's body never does. (A machine the island passes to `use()` is the other case: it [runs in the browser](/concepts/server-client-boundary/#running-a-machine-or-addressing-one).)

`dispatch` resolves — it never throws — with a `DispatchResult` reporting three separate facts:

- **`ok`** — the server processed the event and answered. It is `false` when the event never reached a machine or the answer did not arrive: a network failure, a timeout, a non-2xx status other than a refusal's 422, or a body that is not a JSON envelope. A refusal is an answer, so it is `ok: true`.
- **`committed`** — the event committed a transition. `ok && !committed` means the payload failed its schema or a guard dropped it, and the UI should not pretend something happened.
- **`refusal`** — present only with `ok: true` and `committed: false`, when there is a reason: `{ code, source, message?, issues? }`. `source` is `'schema'` when the payload failed the event's [schema](#payloads-are-checked-against-the-machines-schemas) (the code is `'invalid'` and `issues` names each field), and `'guard'` when the machine's guard said why with [`refuse(code, …)`](/reference/machine/#refusing-with-a-reason). A command route that refuses on its own account answers with `'route'`. The server answers either with a **422** carrying the usual envelope plus `refusal`; a guard that returns plain `false`, or an event the current state does not handle, is still a 200 with no `refusal`. `code` is typed by the machine's `refusals:` vocabulary, plus `'invalid'`.
- **`patchCount`** — patches applied to *this* page. A committed event may patch zero slots here if the machines it touched aren't bound on the current route.
- **`error`** — present only when `ok` is false: `{ phase: 'network' | 'timeout' | 'http', status?, message? }`. `message` is the server's own sentence for a turned-away request (a 400, 403, 404 or 413 answers `{ "error": "…" }`), and is absent when the body was not JSON.

## What a page may send

`/__events` accepts an event only when the page it names **offers** it: some template or island that page can render sends that event type. The list is read from your source, not from what a visitor happens to see. A button inside an inactive `when` arm, a `defer` section or a row that isn't rendered yet still counts, so a slow click is never refused for arriving late.

What the rule excludes is what no UI sends. An effect's completion (`CHARGE_OK`), an `after:` timer's event, an event only another machine raises: none appears in a template, so a browser that posts one gets a **403**. That holds without any declaration from you.

Three things to know:

- **Write event types as literals.** The list is built from `{ type: 'ADD' }` in `machine.send(…)` and `dispatch(Machine, …)`. A type computed at runtime can't be listed, so a page that has one stays open, accepting every event its machines handle. `stator check` warns and names the line; branch to one send per type to close it.
- **It is per page.** An event the product page sends is refused when posted under the cart page's route. A test that posts to `/__events` has to name a page that offers the event.
- **It is not authorization.** The list is by event type and the same for every visitor: an admin-only button puts its event on the page's list for everyone. Whether *this* visitor may commit it is still the machine guard's decision.

`events: { gate: 'warn' }` in `stator.config.ts` logs what would be refused and lets it through, for rolling the rule onto an existing app; `'off'` disables it.

### Payloads are checked against the machine's schemas

A machine that declares its events with [`events()`](/reference/machine/#declaring-events) gives each one a schema, and the server runs it on every event that arrives, after the checks above and before any guard:

```ts
events: events({
  SET_FIELD: v.object({ field: v.picklist(['name', 'email']), value: v.string() }),
  CLEAR: null,
})
```

- A payload the schema admits reaches the machine as the schema's output: undeclared keys are dropped, and a field typed `'name' | 'email'` holds one of those two strings. A guard does not check types again.
- A payload it does not admit is refused with a **422**: `committed: false` and `refusal: { code: 'invalid', source: 'schema', issues }`, one issue per failing field with its `path` and `message`. No guard runs and nothing changes.
- An event declared `null` arrives as `{ type }` alone.

Issue messages go to the browser as written, whether they are the validator's own or yours (`v.email('That is not an email address.')`), so keep server data out of them.

A schema says what a payload is made of. Whether it is true (the email is not taken, a seat is left) and whether this visitor may send it are still the guard's to decide.

**A machine declared with `events: {} as MyEvents`** has no schemas, and for it the union types your code without checking the wire: the server confirms the event's `type` and nothing else, so a field typed `string` can arrive as an object. A guard or action in such a machine that uses a field to index, compute or store has to check it first. This form is removed in 4.0.

An event body is capped at 64 KiB (`events.maxBytes`); a larger one is refused with a 413 before it is parsed.

## Failure and retry semantics

Every event POST carries an `eventId`. Network and timeout failures retry with backoff under the same id, and the server's replay cache makes a duplicate that did arrive safe to re-send — so a flaky connection can't apply an event twice. Non-2xx responses are terminal immediately: the server saw the event and answered. Their body is read, so the server's `error` string reaches `result.error.message` and the window event's `message`.

When a failure is final, a `stator:dispatch-error` CustomEvent fires, so one `window` listener can own the "something didn't go through" UI for the whole page. An island's `dispatch()` fires it on `window`; a template `on:` handler posts through the same transport and fires it from the element that sent the event, from where it bubbles to `window`.

What to show when an event is refused or fails, in an island and on a page with no island, is in [When an event doesn't go through](/guides/event-failures/).
