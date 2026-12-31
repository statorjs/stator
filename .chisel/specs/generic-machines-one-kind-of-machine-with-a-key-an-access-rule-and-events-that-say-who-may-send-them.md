---
title: 'Generic machines: one kind of machine, with a key, an access rule and events that say who may send them'
status: draft
created: 2026-12-24
updated: 2026-12-28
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

The names are settled: `lifecycle: 'shared'`, `access` and `Machine.at(key)`.

### What you write

```ts
// machines/org-customers.ts
export default defineMachine({
  name: 'OrgCustomers',
  lifecycle: 'shared',
  key: OrgId,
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
          when: (ctx, ev, { sender, refuse }) => {
            const who = sender<Staff>()
            return who.system || who.claims?.role === 'admin' || refuse('forbidden')
          },
          do: adjust,
          effect: (_ctx, ev, meta) => writeSeats(meta.key, ev),
        },
      },
    },
  },
})
```

- **`lifecycle`** says what an instance's life is tied to. `'session'` is today's session machine: one instance per session, reached by its owner, gone when the session ends. `'shared'` is everything else, and it takes the place of `'app'`.
- **`access`** says who may reach an instance from a browser. It is given the session's claims, or `undefined` for a visitor with none, and the key. A machine anyone may reach says so: `access: () => true`. Whether a machine with no `access` is an error or is closed is an open question, with closed proposed.
- **`key`** is a schema, as an event's payload is. A key that does not fit it is refused before anything else runs, and a numeric id stays a number.
- **A machine with one instance** has no key. It is named by its definition alone, as an app machine is today, and `access` is given no key.

### Naming an instance

`Machine.at(key)` wherever a machine is named:

```ts
// a page: its machines are a function of the request
const [customers] = Stator.machines((request) => [OrgCustomers.at(request.claims<Member>()?.orgId)])

// a route, a webhook, boot
await dispatch(OrgCustomers.at(orgId), { type: 'SEATS', id, by: 1 })
```

The key may come from the claims, the URL or the database. `access` is what makes a key from the URL safe: a page at `/orgs/:org/customers` or `/docs/:id` names its instance from the URL, and `access` checks the session against that organisation or document. A machine with a key that anyone may reach is the unusual case, and the rule for it is under *Where an instance lives*.

### Who may reach an instance

Two questions, asked in two places:

- **May this session touch this instance at all?** `access` answers. It gates reading it on a page or in a data route, holding a live connection to it and sending it any event, with one answer for all of them. A no is a 403, and it is the same answer whether or not the instance exists. A machine with no `access` is closed: no browser reaches it, and it is the app's own.
- **May it send this event?** A guard answers, as guards do today, and it reads who sent the event. See *The server is trusted*.

`access` is checked:

- when a page or a data route reads the instance,
- when a live connection to a page that reads it opens,
- on each event a browser sends to it, and each a route's `dispatch` sends to it for a person,
- and again for a session's live connections when that session changes: its claims are set, it is rotated, it is revoked or it expires.

It is asked where the instance is read and not where it is named. A route lists its machines once for every visitor, so a page for guests and members alike names a members' machine for both. Asked at the name, that page could only work with the machine open to everyone, which is what two of the examples first had to do. Asked at the read, the guest's page renders because it never reads the machine, and a page that does read it is refused whole. A session that may not reach a machine is handed a stand-in for it that refuses when it is read.

`access` is synchronous. It reads claims and the key and nothing else. A fact that decides access, such as a role, belongs in the claims, and the app updates the claims when the fact changes. Nothing rechecks access because some other data changed.

### Who may send an event

`serverOnly` on the event is the whole rule. A browser may send any event that is not `serverOnly` to any instance its session may reach. The rule that a browser cannot send to an app machine goes.

- This restates a rule made firm in 3.0.3, where a direct send from a browser to an app machine became a 403 and a type error. That rule protected shared state that had no way to say who may change it. There is no longer a special app machine. What a browser may send is limited by the machine's `access`, by `serverOnly` and by the event's guard.
- The event gate is unchanged. It accepts an event when the page offers its type, and `access` is what is asked about the machine and the key, on every event a browser sends. Gating by machine as well was spiked on its own and dropped: across thirteen apps no two machines share a browser-sendable event name.
- **Migration.** Every event of an app machine is closed to browsers today. A machine moved to `'shared'` with its events unmarked would open them. In 4.0 `lifecycle: 'app'` is a build error that says what changed and links to the migration guide, and the guide's first step is marking those events `serverOnly`. A warning in 3.x on each such event gives the same notice earlier.

### The server is trusted

`boot`, an effect, a timer and code with no request behind it send as the system, which is the app's own code acting with no person asking. `access` is not asked. Guards run, and a guard has to be able to tell an event the system sent from one sent by a visitor with no claims. It reads one value, the sender:

```ts
type Sender<T> = { system: true } | { system: false; claims: T | undefined }

when: (ctx, ev, { sender }) => {
  const who = sender<Staff>()
  return who.system || who.claims?.role === 'admin'
}
```

- **A browser's event** is sent by a person: `{ system: false, claims }`, with the claims of its session, or `undefined` for a visitor with none.
- **Server code with no request** sends as `{ system: true }`. That covers `boot`, an effect's completion, a timer and `app.dispatchToApp`.
- **A send inside a request is its person's.** A route's `dispatch(machine, event)` is sent by whoever made the request, with the claims as they stand at the send, and `access` is asked as it is for a browser. Nothing tells the guard a route was in between.
- **A route takes the system's authority by saying so**: `dispatch(machine, event, { as: system })`. A signed webhook, a reset or invite token and a sign-in for a visitor with no claims are the cases, where the authority comes from what the request carries and not from its session.
- **Acting for someone else** is `{ as: claims }`, in or out of a request. `{ as: undefined }` is a visitor with no claims, which is not the system.
- **A subscription keeps the sender.** What a machine emits because of an event reaches its subscribers as sent by whoever sent that event. A browser's event passed on by a session machine is still the browser's, with its claims.

The union makes a guard handle both cases. Reading `who.claims` before ruling out the system is a type error, so a rule written for people cannot refuse a timer by accident, and a rule cannot let the system through without saying so.

The word is `system` and not `server` for two reasons. `serverOnly` is about the wire, an event a browser cannot send, and a route may send such an event for a person. And a machine in an island has no server: its own completions are the system's there too.

The default is the restrictive one on purpose. A route that passes on a person's request runs on the server and is not the server deciding. If such a send were the server's, a form moved from `machine.submit` to a route would lose its guard's rule for people and the `access` check on a key from the URL, with no error. With this default a route that forgets `{ as: system }` is refused the first time it runs, and every place an app takes the server's authority inside a request is a line that can be searched for.

What the spike behind this found:

- **A server value inside `claims()` does not work.** On a session machine `claims()` already means the claims of the session the machine belongs to, whoever sends. A route sending to it in a viewer's request would read as the viewer and as the server at once.
- **A flag beside the claims is too loose.** With `server` and `claims()` as two reads, the natural rule is `server || claims()?.role === 'admin'`, and it passes a route acting in a viewer's request. One value with two cases has no such state.
- **A guard that reads only claims refuses the server.** Moved unchanged to a shared machine, a session machine's guard refuses every webhook and every timer of its own, with no error.
- **`claims()` has nothing to return on a shared machine.** It has no session. The read is `sender()` there, and `claims()` stays what it is on a session machine: whose machine this is.
- **The sender on a subscription closes a gap in 3.x.** A session machine that passes an event to an app machine cannot say who asked ([paper-cut log](../docs/backoffice-paper-cuts.md), entry 36). With the sender kept, the app machine's guard reads the person.

### Where an instance lives

The developer decides, per machine. These carry over from the keyed machines spec:

- **In memory** is the default.
- **`persist`** saves the snapshot to the store after each commit.
- **`load`** rebuilds an instance from the app's own storage when there is none in memory and no usable snapshot. An entry effect that fetches, as in the sketch above, is the other way to do it. `load` may also answer that there is no such instance. Then nothing is held, a page that names it is not found, as `Stator.response.notFound()` answers, and an event sent to it is refused.
- **`idle`** releases an instance nobody has touched, and a `final` state completes one.

An instance stays in memory until its `idle` limit, a `final` state or a restart. One with no `idle` limit stays for the life of the process, which is what a machine with one instance wants and what an app machine does today. A machine with a key and neither `idle` nor `final` gets a warning, since its instances would only ever be added.

One decision of the earlier spec changes. It said a read must never create an instance, because a list page made 200 thousand of them. A shared list has to load when its first reader arrives. So a read may load an instance once `access` has said yes, and `access` is what stops a client walking keys. A cap on instances per machine stays as the backstop.

One case `access` cannot cover: a machine with a key whose `access` is open. Anyone could then bring an instance into being for every key they can think of. Such a machine must have a `load`, and it is a build error without one. `load` decides which keys exist, so an invented key costs one lookup and holds nothing, the same as a page for a record that is not there. The rule reads the definition alone and does not need to know where a key came from.

It catches only `access` written as open. An `access` that ignores the key, such as one that asks only whether the visitor is signed in, has the same shape and nothing can tell. The cap is what bounds it, and the guide says that an `access` which does not narrow by key leaves that job to `load`.

### Boot

`boot` stays what it is: a source of events. It sends to an instance as any server code does, and it holds nothing.

- A shared machine with one instance starts when the app does, as an app machine does today, so its entry effect has run before the first request.
- A machine with a key starts an instance when something first reaches it.
- A poller is `boot` sending an event on an interval to a machine with no `idle` limit.

An earlier draft had `boot` name the instances to keep in memory. The `idle` rule above makes that unnecessary for every case found so far, and keeping `boot` out of residence leaves the machine definition as the one place that says how long an instance lives. Warming a keyed instance ahead of its first reader, for example a large organisation's list, is `boot` sending it an event.

### When a session ends or loses access

A live connection is tied to a session. Two things can end what it may see:

- **The session ends**: it expires, is revoked or signs out. The app can send a last directive as the session machine is destroyed, such as a redirect to the sign-in page. If it sends none, the page's live connection is closed. The page runtime raises an event in the browser when that happens, so a page can tell the visitor.
- **The session goes on but `access` now says no**: its claims changed and it is no longer a member. The connection stops receiving that instance's patches, and the page is told to load again, so the route's own check decides what the visitor sees next. To be confirmed against a running app when it is built.

What the server does today, checked against a running app with a page that shows one value only to a signed-in visitor:

| How the session ends | The live connection |
| --- | --- |
| Rotated or cleared by its own request | Closed. The browser connects again and is checked afresh. |
| Expires in the store | Stays open. It went on receiving the signed-in value, while a new request with the same cookie was served the signed-out page. |
| Its claims are set or cleared with no rotation | Stays open, with the same result. |
| Deleted from the store by other code | Stays open. Nothing calls the one function that deletes a session by id, and it closes no connection. |

A connection renders with the claims it was opened with and nothing asks again. Only a tab left open and visible is exposed, since a hidden tab's connection is released and the next one is checked. Opening a connection does not extend the session, so a page that is watched and never clicked expires in the store while it is still receiving.

These were gaps in 3.x and are fixed there, in 3.5:

- Writing claims closes the session's connections, as rotation does.
- Deleting a session by id closes them too, and `sessions.revoke` is the documented way to revoke one.
- Each connection knows when its session is due to expire, moved forward whenever this process extends it. When that time passes the server asks the store once, and closes the connection if the session is gone. A session in use costs no extra reads.

An open connection does not keep a session alive. A session's expiry is an idle limit, moved forward when the visitor does something that saves the session: an event that changes one of its machines, or a write to its claims. A timer, an effect's completion and a tab left open move nothing, so a page that is watched and never touched expires and is sent to load again.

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

All of it is in 4.0. The parts that could be added later without breaking anything, `persist` and `load` for an instance with a key and `peers` and `subscribes` with a key, are built before 4.0 all the same: a part left for later is one that can turn out not to fit the API 4.0 froze, and the point of the release is to leave no queue of breaking changes behind it.

**Done in 3.x:** claims readable in a guard, the sender, `{ as: system }`, the session-end fixes, and the warning for an app machine's event that is not `serverOnly`.

**In 4.0, in the order built:**

1. **Built.** `lifecycle: 'shared'` in place of `'app'`, with `access`. A browser may send to a shared machine its session may reach, and gets the answer. `lifecycle: 'app'` is an error when the machine is defined that says what changed.
2. **Built.** `Machine.at(key)`, the key's schema, registries by name and key, and fan-out by key.
3. `access` checked again when a session changes, with the page told to load again.
4. `idle`, `final` and the cap on instances, then `persist` and `load`.
5. `peers` and `subscribes` with a key.

`backoffice` is rebuilt with a machine per organisation after the second step, before anything is frozen, and again at the end.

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

Closed with the author on 2026-12-28:

- The names stand.
- `claims()` is a type error on a shared machine. It can come back later without breaking anything, if a use turns up.
- A page whose `access` turned to no is told to load again.
- An open connection does not keep a session alive.
- The event gate is not tightened.
- **A shared machine with no `access` is closed.** The draft made `access` required. Closed when left out keeps the rule that nothing is open by omission and spares a cache or a poller a line that says `() => false`.
- **`access` gates reading as well as sending.** One rule for whether a session reaches the machine at all, whatever it does with it. So an app machine a page shows needs `access: () => true` when it becomes a shared machine, and the error for `lifecycle: 'app'` says so. What a session sees of a machine it may reach is the page's choice, through what it passes a selector. A gate on single selectors is not part of 4.0 and could be added later without breaking anything.
- **A session machine stays the framework's own.** A session is the framework's cookie, claims, seed, rotation and expiry, so `lifecycle: 'session'` stays a first-class kind, written as today, and takes no `key` and no `access`. Underneath it is a machine keyed by the session id that only its owner reaches, which is an implementation shared with shared machines and not something an app assembles.

Still open:

- **An effect's completion.** It is sent by the system. A guard on the completion that needs the person who started the effect has to find them in the context or the event.
- **The lock.** A key's lock serializes everyone acting on that instance, and a slow await inside it delays them all.
- **Writes that go round a machine** (entry 40). Whether anything can warn that a table an instance copies is also written elsewhere.

## Implementation Notes

**Step 5, built as something else.** The plan was `peers` and `subscribes` for a machine with a key. `peers` is built: it may be a function of who the machine is, `peers: (who) => [Plan.at(who.key)]`, a keyed peer may be absent, and machines that read one another in a circle are refused where they are defined. `subscribes` is gone from machines altogether. What happens between machines is a flow: `defineFlow({ from, event, peers?, when?, send })` in `flows/`, one fact to one rule, holding nothing and awaiting nothing, on the server only. `send` returns `to(Machine.at(key), event)` for each instance it means, so a fact reaches the instances a flow names and no others, each loaded before it is handed the event. A session machine is reached in the session the fact came from. A keyed collection is a source, and so is `Sessions`, which announces `claimsChanged` and `ended`. `stator check` refuses flows that set one another off without end, and an event a flow or an `after` timer sends to a shared machine that a browser may send too.

**Sessions, found on the way.** A session's id is no longer handed to app code: `sid`, `revokeSession` and `sessions.revoke` are removed, and a machine names a session by a `SessionRef`. A session is ended from outside it by a flow, with `endSession(ref)` or `endSessions<Claims>({ field: value })`. That records a revocation saved beside the shared machines, every use of a session checks it, live pages are cut first and the rest are found by a paced background search. A session that gains claims is given a new id by the framework. The framework also expires sessions itself, so `ended` is announced with the reason `expired`: the store keeps sessions in the order they fall due and answers `sessionsDue(at, limit)`, the server holds one timer and nothing for each session, and a custom store must provide `renameSession`, `expiresAt`, `sessionIds` and `sessionsDue`. Not built: a `started` fact, and anything for several servers on one store.

**Step 3.** Most of it was already true. Writing claims closes the session's live connections (3.5), each page connects again, and the connect asks `access` afresh, so a page that reads a machine the session can no longer reach is told to load again. Tests now hold that end to end: the connection closes, nothing the machine does afterwards reaches it, the reconnect is told to reload, the reload gets the route's answer and an event from the stale page is refused. One gap was found and closed: a page that asks `canReach` and redirects was still given a connection, because a connect ignored a redirect its fence wrote. A connect and an event's baseline render now treat that redirect as a page to load again. Not covered: claims written by another process, which this process's connections do not hear of until the session's expiry is checked. Not confirmed in a browser.

**`idle` and `persist` for a key, from step 4.** An instance is let go when nobody needs it, and the rule differs from the one above in two ways. It is on for every machine with a key that has `persist` or `load`, with a minute as the default and `idle` to change it, since a machine with neither has nothing to come back from and is held until the process ends. And "needed" is not only "touched": an open live page that named the instance and an effect still running both hold it, however long ago it was last reached. Letting go cancels the instance's `after` timers, so a timer never holds an instance. A `persist` instance is saved under its id and comes back from the snapshot, where a timer whose time has passed fires at once. At the limit of 10,000 the instance reached longest ago that nobody needs is let go before a new key is refused. `final: true` on a state finishes the instance that enters it: its snapshot is deleted (Tony: a dev provides the code to bring it back if it is needed again), it is let go as soon as no live page that named it is open, and the next reach starts a new one. The shared store gained `deleteAppMachine`.

**Found while rebuilding `backoffice` to write through its machine.** Two things were added. `sender()` is in an action's helpers and in a transition effect's `meta`, so a shared machine can keep something for the person who asked. A transition can name somewhere to `navigate`, which sends the page whose event led to it, in the event's answer or over its live connection when an effect that event started completes. The page is found by its session and its page-load id, carried from the event to each effect it queues.

**`load`, from step 4, built early.** The `backoffice` rebuild sent its first reader an empty list, so `load` was built as soon as a page's machines were named before its render. It is `load: (key) => { state?, context? } | undefined`, may be async, and answers what `seed` answers. The store awaits it where an instance is first reached and holds nothing until it has answered, two requests that reach one instance together wait for one load, and a route's instances load side by side. `undefined` is a key that names nothing: nothing is held, it is asked again next time, a page is not found without its render running, and a dispatch is refused as an invalid key. A machine with one instance is loaded when the app starts, unless a saved snapshot was restored. The rule that a machine with a key and an `access` that takes no claims must have a `load` is now an error at definition. Not built: `persist` for an instance with a key, `idle` and `final`, and release when the last listener leaves.

**Step 2.** An instance has an id, the machine's name with the key after it in brackets (`Orders["acme"]`, `Docs[42]`), and every registry that was keyed by a machine's name is keyed by that id: the store's instances, a page's bindings, the touched set, fan-out, timers and effects. A machine with one instance has its name as its id, so nothing changed for it. A key is a string or a number, which the id needs and which every key found so far is. `Machine.at(key)` carries the key as it was given, and it is checked against the schema where the instance is reached, so a key from a URL that does not fit is a 404 for a page and a refusal for `dispatch`, and not a throw where it is named. A route's machines are a function of the request where one has a key, because which instance is the request's to say: `Stator.machines((request) => [Staff, Orders.at(request.params.org)])` on a page, and the same function as `machines` in `defineRoute` and `defineDataRoute`. The framework calls it once, before the render starts, makes every instance it names ready, and then runs the render, which stays synchronous and runs once. The first build named the instance inside the render and was replaced: a wait for an instance to load would have meant running the frontmatter again, and anything it did would have happened twice. The function is written in place and returns its array in place, so the compiler still reads the page's machines from the source, and it may use the request and nothing the frontmatter declares, which the compiler checks. That is where `load` goes when it is built: between naming and rendering. The order on every path is key, then `access`, then start, so a visitor who may not reach an instance never creates one. A browser's event names the instance by id, and is taken only for an id the page's own render reached. That one rule covers a made-up key, a key for another instance and an instance the visitor may not reach, and it means the key in an event is never run through the schema a second time, which a schema that transforms would refuse. A page that names an instance by key is never marked cacheable. The cap on instances was brought forward from step 4 to here, since a read may start an instance and nothing else bounds it yet: 10,000 per machine, a constant for now. Left for later steps: `persist` and `load` (4), `peers` and `subscribes` (5), the rule that a machine with a key and an open `access` needs a `load` (4, with `load`), `dispatch` to an instance from an island, and listing instances in the inspector.

**Step 1.** `access` is on the def and checked by one function, `mayReach`, at the event endpoint, a route's `dispatch`, and through the stand-in a render or a data route is handed for a machine its session may not reach. A rule that takes no argument is asked without reading the claims, so a page of machines open to anyone keeps its derived caching, and a rule that takes them marks the response as having read them. An event that opens a part of the page its session may not read still commits, and the page is told to load again. A live connection whose fan-out reaches such a part is closed, and the page is refused when it connects again. A browser's event to a shared machine runs under the sender's session lock like any other, changes the one instance, persists it through the app store, and does not move the session's expiry. A route's `dispatch` reaches a shared machine the same way. The start-up report now lists only the events a timer or a subscription sends on a machine with a rule, since an event a person sends is no longer a mistake. `indie-blog` sets an owner claim at sign-in and its outbox is the owner's alone, and `with-auth` opens its per-user machine to signed-in members. The other examples still send through a session machine and mark every shared event `serverOnly`, which is the pattern for authority that lives in session state and was not rewritten. A route asks before it reads, with `request.canReach(machine)`. The handle a route holds for a machine whose rule reads the claims is typed so that nothing can be read from it until the route has asked, and the question narrows it, so the refusal at a read is unreachable in checked code and what a refused visitor gets is the route's own decision. A machine with no rule is typed as never readable. What is left for code the types did not check is one boundary at the route: the response is a 403, and a file named for a status (`403.stator`) is the app's page for a page that answers with it, as `404.stator` is for 404. A boundary inside a page was not built. Not built in this step: the recheck when a session changes (step 3), so a connection opened while a session could reach a machine keeps receiving its changes until the page next connects, and `claims()` as a type error on a shared machine.

Stage 1's `claims()` and stage 2's check are built. The sender is built on the 3.x engine: `send` takes a sender, an emit's listener is handed the sender of the event that caused it, and the event endpoint and a route's `dispatch` are the two places that send as a person. A send with no sender named is a person's, so a path that is missed fails closed. Nothing else is built. The session path already takes its scope as a string in the store, the lock, effect scheduling and the timer table, which is why a key fits there. The threat table in the keyed machines spec was written for reach from a browser as a late stage. Here it is the first stage of 4.0, so rows 1, 4, 5 and 7 of that table are requirements of stage 4 and 5, and row 2 (keyed instances stored apart from session ids) is a rule from the first line of code.
