---
title: 'Keyed machines: a machine with a key of its own, built on the session machinery'
status: draft
created: 2026-12-23
updated: 2026-12-23
area: engine
---

## What and Why

A session machine is already a machine with a key. One instance per key, kept in a store, loaded when an event arrives, saved after, with effects that finish on their own and report back. The key is always the browser's session id, because nothing else can be passed.

Some state belongs to something other than a browser session: an account being set up with a payment provider, a server being provisioned, an order being fulfilled. Each has a flow of its own that is slow, can fail and is moved by more than one actor (a person, a webhook, a timer). Today the only place for it is an app machine holding a map of every such flow, and that does not hold up:

- **Every event copies the whole map.** A transition clones the machine's context, so one account's webhook costs a copy of every account's state, and a save rewrites all of it.
- **The chart says nothing.** The machine has one state. The flow that matters is a `phase` field and the handlers that move it, so the inspector shows a machine that never moves.
- **A per-record wait has no home.** A state's `after` belongs to the machine, so a retry backoff becomes an effect that sleeps, which cannot be seen, cancelled or restored.

This spec proposes a **keyed machine**: a machine that declares its own key. A session machine is the case where the key is the session. It builds on the session machinery (the store, the lock, effects, timers) and not on app machines.

It replaces the engine plan of [`per-record-child-machines`](./per-record-child-machines-composing-a-collection-of-workflows.md), which widens every app-machine registry from a name to a name and a key. That spec's lesson stays: a family is a machine with a key, and the surface must be learnable in one sentence.

### Evidence

- **Provisioning.** An account waits on infrastructure for about 30 seconds: requested, provisioning, ready or failed. Short-lived, fine to hold in memory, and lost work on a restart is acceptable.
- **Payment onboarding.** Connecting an account to a payment provider leaves it pending, then needing details, then under review, then approved or restricted, over days, moved by webhooks. It must survive deploys.
- **The `backoffice` row-level edit spike** ([log](../docs/backoffice-paper-cuts.md), entries 21 to 26, on the branch `spike/backoffice-row-edits`). A push to billing per customer with retries, built on an app machine with a map. It worked in 108 lines and showed the three defects above. It also showed what a keyed machine does not fix: see *Out of scope*.
- **`indie-blog`'s outbox and mention verification.** Both keep a map of workflows in one app machine, and the outbox retries by hand because a per-entry backoff has no home.

## Success Criteria

- A flow that belongs to an account is a machine with states, declared once and instantiated by key, and each instance's chart is what the inspector shows.
- Server code (a route, a webhook, another machine's effect) sends an event to the instance for a key and gets its answer, a guard's refusal included.
- A page reads the instance a URL names, and every page reading that instance is patched when it changes.
- An instance's `after` timer and effect completion reach that instance and no other.
- The developer chooses how long an instance lives and where: in memory only, saved to the store, or rebuilt from a database row. The same machine definition works for a 30-second flow and a days-long one.
- A session machine behaves exactly as it does today.

## Approach

Everything below is a sketch of the surface. Names are proposals.

### What you write

```ts
// machines/billing-setup.ts
export default defineMachine({
  name: 'BillingSetup',
  lifecycle: 'keyed',
  events: events({
    START: null,
    DETAILS_DUE: serverOnly<{ fields: string[] }>(),
    APPROVED: serverOnly<Record<never, never>>(),
    RESTRICTED: serverOnly<{ reason: string }>(),
  }),
  context: { due: [] as string[], reason: '' },
  initial: 'notStarted',
  states: {
    notStarted: { on: { START: { to: 'pending', effect: (_ctx, _ev, meta) => createAccount(meta.key) } } },
    pending: { on: { DETAILS_DUE: { to: 'needsDetails', do: setDue }, APPROVED: 'approved', RESTRICTED: { to: 'restricted', do: setReason } } },
    needsDetails: { on: { APPROVED: 'approved', RESTRICTED: { to: 'restricted', do: setReason } } },
    approved: {},
    restricted: {},
  },
})
```

The machine is written as any machine is. `lifecycle: 'keyed'` says there is one instance per key, and `meta.key` is the key an effect is running for.

### Reaching an instance

One form names an instance wherever a machine is named today: `Machine.at(key)`.

```ts
// routes/webhooks/payments.ts
await dispatch(BillingSetup.at(event.account), { type: 'APPROVED' })

// routes/accounts/[id].stator
const [setup] = Stator.machines([BillingSetup.at(Stator.request.params.id)])
```

- A route's `dispatch`, `dispatchToApp`'s counterpart for server code outside a request, and a page's `Stator.machines` all take it.
- `dispatch` answers as it does for a session machine: `{ committed }`, with the `refusal` when a guard refused. The spike lost that answer on the way through an app machine's subscription.
- An instance is created by the first event sent to its key. No separate create call.
- `subscribes` and `peers` taking a keyed machine are left for a later stage. See *Open Questions*.

### Reading on a page

A page that names `BillingSetup.at(id)` reads it with `read`, as it reads any machine. A live page is patched when that instance commits, and so is every other live page reading the same key, whichever session it belongs to. Fan-out is by machine and key, where a session machine's is by session.

### Who may reach an instance

A session machine is private because only its own cookie addresses it. A key such as an account id appears in URLs, so reach has to be decided.

**First stage: the server decides.**

- A browser cannot send an event to a keyed machine. A route or the visitor's own session machine does it, after checking what it must. This is the rule app machines have today.
- A page may read any key it names. Whether this visitor may see account 42 is the route's check against the session's claims, as it is for any page that takes an id.

**Later stage: the request's claims decide, with the plumbing sign-in already uses.**

A request already carries who it is. A sign-in route sets the session's claims, and middleware, routes, effects and `seed` read them. Reach from a browser to a keyed machine would use the same claims in two places:

- **At the edge, a rule on the machine.** `allow: (claims, key) => boolean | Promise<boolean>` answers whether this request may touch this key at all. It runs before the instance is loaded, for a page read, a live connection and an event alike, and it may await, so it can ask the database whether this user belongs to this account. A no is a 403.
- **In guards, the caller's claims.** An event sent to a keyed instance carries the claims of the request that sent it, and none when server code sent it. A guard reads them for the finer rules: the owner may start the setup, staff may approve it. This is where "claims readable in guards" has its real use, since the instance is not the caller's own machine and cannot know who is asking any other way.

Two things this has to settle. Claims are what was true at sign-in, so a user removed from an account keeps reach until their claims change, which is why `allow` may check the database. And a live connection that was allowed must stop receiving patches when it no longer is, which ties to ending a user's sessions when their role changes.

This is stage 4 and is not built with the first stage.

**A direction to think through: the key comes from the claims.** A session machine is private because its key comes from the cookie and the browser cannot choose another. A keyed machine could be private the same way if its key is read from the session's claims and not from the request: `key: (claims) => claims.accountId`. A session then reaches the one instance its claims name, with no check to write, and a browser could send to it directly as it sends to a session machine. That covers a machine per user across devices and a machine per account for its members. The cases it leaves are the ones where the request chooses the key:

- **One of several.** A user with three accounts names one in the URL, and the check is that the key is in a list the claims hold. This is still a generic check the framework can make.
- **Any of them.** Staff open any account. The check is a role in the claims, or the `allow` rule above.

So reach could be one mechanism in three strengths: the key is a claim, the key is in a claim, or a rule decides. Open: how large a list claims may hold, what happens to live connections when a session's claims change, and whether the first strength is simple enough to ship with an early stage.

### Where an instance lives

The developer decides, per machine, because only they know the flow:

- **In memory only** (the default). The instance lives in the process. A restart loses it. Right for a flow of seconds or minutes.
- **Saved to the store** (`persist: true`). The snapshot is written to the session store after each commit, as a session machine's is, and read back when the instance is next needed. With `CachedStore` in front, recent instances are served from memory with its TTL and eviction, which already exist.
- **Rebuilt from a record** (`load`). See below.

An instance held in memory is held per process. With more than one replica each has its own copy, which is safe for some apps and not for others. The docs say so, and the choice is the developer's.

### Rebuilt from a record

For a flow that outlives deploys, the database row is the truth and the instance is rebuilt from it:

```ts
load: async (key) => {
  const account = await getAccount(key)
  return account ? { state: account.billingStatus, context: { due: account.detailsDue, reason: '' } } : undefined
},
```

- `load` runs when an instance is needed and there is none in memory and no usable snapshot. It may await, which `seed` cannot.
- The app writes the row from the machine's effects or from the route that dispatched. Keeping a cached instance in step with a row changed elsewhere is the app's job: it sends the instance an event.
- A snapshot is discarded when its machine's code changes, as today. With `load` the instance comes back from the row. Without it the flow starts over, so a long-lived flow needs `load` or it needs to tolerate a reset.

### How long an instance lives

- A state marked `final` completes the instance. Its snapshot and memory are released, and a later event for that key starts a new one (or `load`s it).
- An idle limit (`idle: 600`, in seconds) releases an instance nobody has touched. With `persist` or `load` it comes back when needed. Without either it is gone, which is the eviction a short-lived in-memory flow wants.

### Timers and effects

- An effect and its completion belong to the instance that started them, by key.
- `after` works per instance while the instance is in memory. A timer on an instance that has been released fires when the instance is next loaded, with the time already waited counted, as a session machine's does on hydrate.
- A timer that must fire on its own, days later, with nothing loading the instance, needs a durable schedule. That is a separate roadmap item and is out of scope here.

## Stages

1. **In memory, reached by the server, read by pages.** `lifecycle: 'keyed'`, `Machine.at(key)` in `dispatch` and `Stator.machines`, fan-out by key, per-instance effects and `after`, `final` and `idle`, and the inspector listing instances under their machine. This is the provisioning case, and it is what the `backoffice` spike would be rebuilt on.
2. **Saved and rebuilt.** `persist` through the session store, and `load`. This is the payment onboarding case.
3. **Machines that talk to keyed machines.** `subscribes` and `peers` with a key, if a real app asks.
4. **Reach from the browser**, with `allow` and the caller's claims in guards. See *Who may reach an instance*.

## Out of scope

- **Live state in a row that came from a `defer`.** A table from a database query cannot contain a `read()`, so a row cannot show its own instance. A keyed machine does not change that. It is a separate gap, and for a database-backed list it is the larger one.
- **A keyed machine as the source of a list.** Instances exist for the records with a flow in flight, not for every row of a table. Listing, searching and paging stay with the database or a keyed collection.
- **Durable timers.**
- **An access rule on the machine**, until stage 4.
- **Sharing in-memory instances across replicas.**
- From the earlier spec, held until a real case asks: sending one event to several keys, a retain window after `final`, a concurrency limit, and settlement across a group of instances.

## Alternatives Considered

- **Families on app machines** (the earlier plan). Every engine registry keyed by name becomes keyed by name and key, and instances are always in memory. It is the larger change, and it makes the long-lived, stored case a later extension where real flows need it first.
- **Keep the map in an app machine** (today's recipe). It works for a handful of short flows. Its costs grow with the number of records and flows, and its two real defects are the invisible chart and the timer that cannot be cancelled or restored.
- **No machine: a status column and a derived view.** Right when the outside system decides everything and the app only shows it. A machine earns its place when the app has rules and effects of its own for the flow.
- **Hydrate from the database on every use.** Simple and always correct, and it gives up the in-memory case that suits short flows. Left as the developer's choice.

## Open Questions

- **The names**: `lifecycle: 'keyed'`, `Machine.at(key)`, `load`, `idle`. And whether "family" and "instance" from the earlier spec are still the words the docs use.
- **The key's type.** A string always, or a schema on the machine so a numeric id stays a number.
- **What a page reads when no instance exists.** The machine's initial state without creating an instance, or `load` and create.
- **Whether reading creates.** A page view of 240 accounts should not create 240 instances.
- **`subscribes` and `peers`.** A session machine reading "its" account's instance needs a key from somewhere. Probably its claims.
- **The lock.** A session's lock serializes that browser's requests. A key's lock serializes everyone acting on that account, and a route that awaits a slow call while holding it delays them all.
- **One store or two.** Whether keyed instances share the session store and its TTL, or get their own.
- **Whether a session machine is literally `lifecycle: 'keyed'` with the session as its key**, or the two only share an implementation.

## Implementation Notes

Nothing is built. The session path already takes its scope as a string in the store (`get(sessionId, machineName)`), the session lock, effect scheduling and completion re-entry, which is why this is proposed on that path. `seed` is the existing synchronous rebuild for a session machine and stays as it is.
