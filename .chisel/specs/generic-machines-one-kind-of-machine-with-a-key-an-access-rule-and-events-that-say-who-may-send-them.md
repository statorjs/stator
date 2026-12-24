---
title: 'Generic machines: one kind of machine, with a key, an access rule and events that say who may send them'
status: draft
created: 2026-12-24
updated: 2026-12-24
area: engine
---

## What and Why

Stator has two kinds of machine, and the kind decides four things at once:

| | `session` | `app` |
| --- | --- | --- |
| Key | the session id | none, one instance |
| Where it lives | saved, rebuilt for each request | in memory for the life of the process |
| Who may send | the browser that owns the session | no browser |
| Runs with no request | no | yes |

Apps keep needing a combination the two kinds do not offer: state shared by the members of an organisation, a flow that belongs to an account, a list every admin watches. Today each is an app machine holding a map, reached through a session machine that passes events on.

This spec proposes one kind of machine. It has a key, a rule for who may reach it, and events that say for themselves whether a browser may send them. A session machine is the case where the key is the session and only its owner may reach it. State that several people share is one shared instance: those allowed send events to it, and everyone allowed who has it on screen is patched as it changes.

It is a breaking change and is proposed for 4.0. It replaces [`keyed-machines`](./keyed-machines-a-machine-with-a-key-of-its-own-built-on-the-session-machinery.md), which added a third kind beside the two. That spec's measurements and threat table still stand and are referred to here, not repeated.

### Limits, said first

- **One process.** An instance in memory is in one process, and live updates reach the pages connected to that process. An app on more than one replica has to keep them in step itself. Sharing across processes is later work, probably on Redis.
- **Memory is not storage.** Anything held only in memory can be lost at any restart. A snapshot does not outlive the code that made it, as today. What matters is written to the app's own storage and loaded again.
- **A machine holds a working set, not a table.** Every event copies the machine's context. A list of a few thousand rows is comfortable and tens of thousands is not (see *Size*). A list the database pages is still read with a query on each request.
- **A write made outside the app is not seen.** An instance that copies rows is told of a change only by an event.

### Evidence

Three spikes on `examples/backoffice`, in the [log](../docs/backoffice-paper-cuts.md), entries 27 to 40.

- **Actions on a row, through routes** (entries 27 to 29, in the example). They work and need no machine. Each action loads the document again to change one cell, and nobody else sees it.
- **One row replaced in place** (entries 30 to 32). Built by fetching the page again and swapping the row. Set aside: rendering again to find the change is the comparison Stator avoids.
- **The list in one shared machine** (entries 33 to 40). One press sent the pressing page one text patch of 70 bytes. A second admin with the list ordered by seats got the text and a `move`. A page not showing the row got nothing. It needed a 95-line machine and no route.

The shared machine showed what is in the way:

- **Its answer reaches nobody.** A browser cannot send to an app machine, so the page sends to a session machine that passes the event on. The shared machine's guard refused two changes and both came back `200`, `committed: true`.
- **The permission check is one machine away from the data.** A guard is handed no claims, so the check sits on the session machine and the shared machine trusts what arrives.
- **There is one instance.** An app machine stands in for one organisation. A second organisation needs a key.
- **It never lets go.** It loads at start and holds its rows for the life of the process.

Earlier evidence, from the keyed machines spec: a flow per account that is slow and moved by webhooks, and `indie-blog`'s outbox.

## Success Criteria

- State shared by a group is one machine instance, named by a key. Everyone allowed who has it on a live page is patched when it changes.
- A page, a route, a webhook and `boot` send an event to an instance and get its answer, a guard's refusal included.
- Who may reach an instance is a rule written on the machine. No machine is open by omission.
- A guard reads the claims of whoever sent the event.
- Whether a browser may send an event is said on the event, with `serverOnly`, and nowhere else.
- A session machine is written as it is today and behaves as it does today.
- A live connection stops receiving an instance's patches when its session may no longer reach it.

## Approach

Everything below is a sketch. Names are proposals.

### What you write

```ts
// machines/org-customers.ts
export default defineMachine({
  name: 'OrgCustomers',
  lifecycle: 'shared',
  access: (claims, key) => claims?.orgId === key,
  events: events({
    SEATS: v.object({ id: CustomerId, by: v.picklist([1, -1]) }),
    LOADED: serverOnly<{ rows: Customer[] }>(),
  }),
  context: { rows: [] as Customer[] },
  initial: 'loading',
  states: {
    loading: { entry: (_ctx, meta) => loadRows(meta.key), on: { LOADED: { to: 'ready', do: setRows } } },
    ready: {
      on: {
        SEATS: {
          when: (ctx, ev, { claims, refuse }) => claims?.role === 'admin' || refuse('forbidden'),
          do: adjust,
          effect: (_ctx, ev, meta) => writeSeats(meta.key, ev),
        },
      },
    },
  },
})
```

- **`lifecycle`** says what an instance's life is tied to. `'session'` is today's session machine: one instance per session, reached by its owner, gone when the session ends. `'shared'` is everything else, and it takes the place of `'app'`.
- **`access`** is required on a shared machine. It is given the session's claims, or `undefined` for a visitor with none, and the key. A machine anyone may reach says so: `access: () => true`.
- **A machine with one instance** has no key. It is named by its definition alone, as an app machine is today, and `access` is given no key.

### Naming an instance

`Machine.at(key)` wherever a machine is named:

```ts
// a page
const [customers] = Stator.machines([OrgCustomers.at(Stator.request.claims().orgId)])

// a route, a webhook, boot
await dispatch(OrgCustomers.at(orgId), { type: 'SEATS', id, by: 1 })
```

The key may come from the claims, the URL or the database. `access` is what makes a key from the URL safe.

### Who may reach an instance

Two questions, asked in two places:

- **May this session touch this instance at all?** `access` answers. It gates reading it on a page, holding a live connection to it and sending it any event. A no is a 403, and it is the same answer whether or not the instance exists.
- **May it send this event?** A guard answers, as guards do today, and it can now read `claims`.

`access` is checked:

- when a page that names the instance is rendered,
- when a live connection to it opens,
- on each event a browser sends to it,
- and again for a session's live connections when that session changes: its claims are set, it is rotated, it is revoked or it expires.

`access` reads claims and the key and nothing else, and it does not await. A fact that decides access, such as a role, belongs in the claims, and the app updates the claims when the fact changes. Nothing rechecks access because some other data changed.

### Who may send an event

`serverOnly` on the event is the whole rule. A browser may send any event that is not `serverOnly` to any instance its session may reach. The rule that a browser cannot send to an app machine goes.

- This reverses a rule made firm in 3.0.3, where a direct send from a browser to an app machine became a 403 and a type error. The reason for that rule was that shared state had no way to say who may change it. `access` and claims in guards are that way.
- The event gate is tightened with it. Today it accepts an event when some page offers its type. For a shared machine it accepts an event for the machine and key the page was rendered with.
- **Migration.** Every event of an app machine is closed to browsers today. A machine moved to `'shared'` with its events unmarked would open them. The deprecation in 3.x warns on each event of an app machine that is not `serverOnly`, so the move to 4.0 changes nothing by accident.

### The server is trusted

A route, a webhook, `boot`, an effect, a timer and a subscription send as the server. `access` is not asked. Guards run, and `claims` in a guard is whatever the sender passed: a route passes its request's claims, and the rest pass none. Open: how a guard tells "sent by the server" from "sent by a visitor with no claims".

### Where an instance lives

The developer decides, per machine. These carry over from the keyed machines spec:

- **In memory** is the default.
- **`persist`** saves the snapshot to the store after each commit.
- **`load`** rebuilds an instance from the app's own storage when there is none in memory and no usable snapshot. An entry effect that fetches, as in the sketch above, is the other way to do it.
- **`idle`** releases an instance nobody has touched, and a `final` state completes one.

An instance stays in memory while something holds it: a live page reading it, or `boot`. See *Boot*.

One decision of the earlier spec changes. It said a read must never create an instance, because a list page made 200 thousand of them. A shared list has to load when its first reader arrives. So a read may load an instance once `access` has said yes, and `access` is what stops a client walking keys. A cap on instances per machine stays as the backstop.

### Boot

`boot` sends events to app machines today and is how a poller starts. Proposed: `boot` names the instances that exist with nobody asking, and holds them for the life of the process.

```ts
export default async function boot({ hold, dispatch }) {
  hold(ForecastCache)
  setInterval(() => dispatch(ForecastCache, { type: 'REFRESH' }), 60_000)
}
```

That keeps "always in memory" out of the machine definition. An app machine today is then a shared machine with no key that `boot` holds. This needs more thought than it has had, and is the least settled part of the spec.

### Machines that talk to each other

- **A session machine passing an event on** to an app machine is no longer needed for reach. It stays for the case where a session's event really is news for a shared machine.
- **`subscribes` and `peers` with a key.** A session machine reading its organisation's instance needs a key, probably from its claims. The engine's registries by name become registries by name and key. This is the largest engine change here.

### Timers and effects

- `after` already works on every machine. Timers are held in one table for the process, by scope, machine and state, and a session machine's timer loads the snapshot when it fires. A key fits where the scope is.
- An effect and its completion belong to the instance that started them.
- **A gap, left open.** A restart drops every armed timer. A saved instance arms its timer again only when something loads it, so a timer on an instance nobody touches does not fire. App machines avoid this because `boot` restores them. To be picked up later, probably with timers kept in Redis.

### Size

From the shared list spike, on one laptop, with a customer row of about 150 bytes:

| Rows in one instance | One event | One page's search and order, on each commit |
| --- | --- | --- |
| 240 | 0.35 ms | 0.06 ms |
| 2,400 | 3.1 ms | 0.2 ms |
| 24,000 | 30 ms | 2 ms |
| 240,000 | 350 ms | 34 ms |

For the number of instances, the keyed machines spec measured 650 to 740 bytes for a saved snapshot and 1.7 to 1.8 KB for one held live, each for a small machine. The docs give both as guidance: how large one instance can get, and how many can be held.

## Stages

**In 3.x, valid under today's model and under this one:**

1. Claims readable in a guard.
2. `stator check` catching a row's `read` inside a component, which passes today and fails at render (entry 37). Then one `each`, which lets it work.
3. The deprecation warnings: an app machine's event that is not `serverOnly`, and `lifecycle: 'app'`.

**In 4.0:**

4. `lifecycle: 'shared'` with `access`, `Machine.at(key)`, sending from a page and a route with the answer, the tightened event gate, and fan-out by key.
5. `access` checked again when a session changes.
6. `persist`, `load`, `idle` and `final` for shared instances.
7. `subscribes` and `peers` with a key.

`backoffice` is rebuilt on stage 4 before the API is frozen, with a machine per organisation.

## Out of scope

- More than one process.
- Timers that survive a restart with nothing loading the instance.
- A list the database pages, patched row by row. It is read by a query on each request, as today.
- From the earlier specs, held until a case asks: one event sent to several keys, settlement across a group of instances.

## Alternatives Considered

- **A third kind, `keyed`, beside `session` and `app`** (the spec this replaces). It leaves the rule that a browser cannot reach shared state, and so the session machine in the middle and the lost answer.
- **A source of rows that holds none**, announced to by routes, with a row's cells bound by key. It patches one row of a list the database pages. It needs `read` inside a `defer`, a second kind of thing to bind to, and an answer for pages that select different columns. Held: a shared machine covers the common case with what exists.
- **Render the page again and bring the screen in step by key.** Rejected. It runs the whole query to change one cell.
- **Open unless guarded.** Rejected. A forgotten rule would expose shared state to every visitor.
- **`access` that may ask the database.** Rejected for now. It cannot be rechecked cheaply, and what decides access belongs in the claims.

## Open Questions

- **The names**: `'shared'`, `access`, `Machine.at`, `hold`.
- **What a live connection does when its session expires.** Not read in the code yet. The recheck on expiry depends on it.
- **How a guard tells the server from a visitor with no claims.**
- **The key's type.** A string always, or a schema so a numeric id stays a number.
- **The lock.** A key's lock serializes everyone acting on that instance, and a slow await inside it delays them all.
- **Whether `access` is also asked for a `'session'` machine**, as a fixed rule the framework supplies, or the two only share an implementation.
- **Boot.** Whether holding instances is the right job for it.
- **Writes that go round a machine** (entry 40). Whether anything can warn that a table an instance copies is also written elsewhere.

## Implementation Notes

Nothing is built. The session path already takes its scope as a string in the store, the lock, effect scheduling and the timer table, which is why a key fits there. The threat table in the keyed machines spec was written for reach from a browser as a late stage. Here it is the first stage of 4.0, so rows 1, 4, 5 and 7 of that table are requirements of stage 4 and 5, and row 2 (keyed instances stored apart from session ids) is a rule from the first line of code.
