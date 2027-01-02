# @statorjs/stator

## 4.0.0-next.0

### Major Changes

- A shared machine with an `access` rule says who sends each of its events.

  An `access` rule lets browsers reach a shared machine, and until now every event not marked `serverOnly` was then open to them. Adding the rule to show a machine on a page opened its events without anyone deciding to.

  - **`browserAllowed(schema)` marks an event a page, a form or an island sends**, and `browserAllowed()` marks one with no payload. The payload is checked as any event's is.
  - **A shared machine with an `access` rule must mark every event** `browserAllowed` or `serverOnly`. A bare schema or `null` there is a type error on the `events` line, and `defineMachine` throws for it and names the event.
  - **A session machine and a shared machine with no `access` rule are unchanged.** Only its own session reaches the first and no browser reaches the second, so a bare entry is fine. `browserAllowed` may still be written there.

  `browserAllowed` says a browser may send the event. It does not say which visitor may: that is still the guard on the transition.

  To move a machine over, go through the events of each shared machine that has `access`. One a template's `send`, a form or an island's `dispatch` sends becomes `browserAllowed(…)`. One that only an effect, a timer, a flow or server code sends becomes `serverOnly<T>()`. (08c7b4f)

- A request body is limited to 1 MiB by default. A route that takes more sets `maxBodyBytes` on its `defineApiRoute`, and `requests.maxBodyBytes` in `stator.config.ts` sets the project's own, with `Infinity` for no limit. A body over the limit is answered `413`, as it was when a limit was set. The warning 3.x logged for a large body with no limit is gone, since there is always a limit. `/__events` keeps its own, `events.maxBytes`.

  `zod` is no longer a dependency of the framework, which stopped importing it in 3.2. An app that imported `zod` without declaring it now needs it in its own `package.json`. (ec12dff)

- A session is ended from outside it by a flow, and a session's id is no longer handed to app code.

  ```ts
  import { defineFlow, endSessions } from "@statorjs/stator/server";

  export const cutOff = defineFlow({
    from: Accounts,
    event: "SUSPENDED",
    send: (suspended) => endSessions<Staff>({ staffId: suspended.staffId }),
  });
  ```

  - **`endSessions<Claims>({ field: value })`** ends every session whose claims hold those values. **`endSession(session)`** ends one, named by its `SessionRef`. Either takes effect only as something a flow's `send` returns, so a session is ended because a machine announced a fact. **Who may cause that is the machine's guard to say, and nothing else decides it. Write that guard.**
  - **A session named is refused from that moment.** Its live pages are hung up at once. The rest are ended as they are next used or as a background search finds them, which gives way while the server is busy. `Sessions` announces `ended` for each as it is found.
  - **A value is matched as it stands**: `'7'` is not `7`. The claims type is required, a match with no fields or an absent value throws, and a person who signs in again afterwards keeps the new session.
  - **Removed: `sid` and `revokeSession`** on a route handler and on `stator(c)`, **`sessions.revoke`** on the app and in `boot.ts`, and **`sessionId`** on a presence entry. **`meta.session.id`** in an effect and **`session.id`** in `seed` are removed too. A session's id is its credential and stays inside the framework. `rotateSession()` returns nothing.
  - **A session that gains claims is given a new id by the framework.** A session that arrived with a cookie, held no claims and is given some is rotated whether or not the route asks, so a cookie planted before a sign-in is worth nothing after it.
  - **A request that finds its session ended is given a new cookie** with the response.

  **To move a `revokeSession(id)` call:** have the machine that knows the reason emit a fact, and end the sessions in a flow that hears it. Record a `SessionRef` or a claim such as the account's id where the session id was recorded. (cb2194a)

- A machine's events are declared with `events()` and nowhere else, so every event the server takes has something to check it against.

  - **`events: {} as MyEvents` is gone.** It is a type error on the `events` line, and `defineMachine` throws for it. Declare the map: a schema for each event, `null` for one with no payload, `serverOnly<T>()` for one only server code raises.
  - **A machine with no `events` handles none.** A handler for an event that is not declared is a type error, and an error when the machine is defined. A machine that only holds state needs no `events` at all.
  - **The `serverOnly: [...]` list is removed.** Mark the event in the map with `serverOnly<T>()`, or `serverOnly(schema)` to keep a schema. A machine that still lists an unmarked event throws with that instruction.
  - **`events.schemas` is removed from the config**, along with the list `stator dev` printed and the pass `stator check` ran under `'require'`. A config that still sets it throws and says to remove the key.
  - `events()` takes a map. Called with none it declared nothing that could be checked.
  - A def's `events` is always there, empty for a machine that declares none, and `describeMachine().declared` is always a list.

  The value `events()` returns is still the event union, so `type CartEvent = typeof CartEvents` goes on naming it for an effect's return type. A client `machine()` is not affected: its events never come from outside, so `events: {} as MyEvents` there stays a type and nothing more. (9cc070c)

- Every event of every machine says who sends it.

  In an `events()` map each entry is now `browserAllowed(schema)` or `browserAllowed()` for an event a page, a form or an island may send, or `serverOnly<T>()` or `serverOnly(schema)` for one only server code sends. A bare schema or `null` is a type error, and `defineMachine` throws for it and names the event. The rule held only for a shared machine with an `access` rule. It now holds for session machines and for shared machines with no rule as well.

  The reason is the session machine. Its own browser could post any event it handled, and that included an effect's completion, such as the event that says a charge was approved. Nothing asked whether a browser was meant to send it. Marking is how the question gets asked.

  To migrate, go through each machine's `events()` map. An event a template, a form or an island sends becomes `browserAllowed(…)`. An event an effect returns, an `after` timer sends or a flow delivers becomes `serverOnly(…)`. A shared machine with no `access` rule takes nothing from a browser, so all of its events are `serverOnly`. (9d8c599)

- A state of a machine with a key can be `final`, which finishes the instance that enters it.

  - **`final: true` on a state** deletes the instance's saved snapshot and lets the instance go as soon as no live page that named it is open. The next reach of that key starts a new instance, from `load` when the machine has one.
  - **A `SharedStore` you wrote yourself needs `delete(name)`.** The stores that ship with Stator have it. (4afd688)

- What happens between machines is a flow, and a machine no longer has `subscribes`.

  ```ts
  // flows/orders.ts
  import { defineFlow, to } from "@statorjs/stator/server";

  export const reserve = defineFlow({
    from: Cart,
    event: "CHECKED_OUT",
    send: (order) => to(Inventory, { type: "RESERVE", items: order.items }),
  });
  ```

  - **A flow is one rule**: it hears one fact a machine emits and says what to send. It lives in `flows/` beside `machines/`, each flow a named export, and the framework finds it there. `event` may be a list of facts that are handled alike.
  - **`send` names where each event goes**: `to(Machine, event)` or `to(Machine.at(key), event)`. It returns one, a list, or nothing. Nothing is delivered to a machine a flow did not name, so a fact reaches the instances that need it and no others.
  - **A session machine is reached in the session the fact came from**, and in no other.
  - **`when` decides whether to act.** What it returns is handed to `send` as its third argument, and anything falsy refuses. `peers: (who) => […]` names machines the flow reads, and each is loaded before `when` is asked.
  - **A machine a flow sends to is loaded first**, then handed the event.
  - **A flow holds nothing and awaits nothing.** `when` and `send` are synchronous. Work that waits belongs in an effect of the machine the flow sends to.
  - **`Sessions` is a source**: `claimsChanged` when a request changes a session's claims, and `ended` when a session ends, with the reason `cleared`, `ended` or `expired`.
  - **A keyed collection is a source**: `defineFlow({ from: collection, event: 'changed', send: (change) => … })` hears the keys written and removed, a batch at a time. Nobody is behind that fact, so it cannot be sent on to a session machine.
  - **Flows run on the server only.** An island that imports `defineFlow` is refused by the build.
  - **A chain of flows 16 deep is taken for a loop** and stopped, with an error that names the chain.
  - **No event is handed a session's id.** The `sourceSessionId` a subscription added to an event is gone. An event that needs to name a session carries a `SessionRef`, which a flow's `who.session` gives.

  **To move a subscription:** take the entry out of the machine's `subscribes` and write it as a flow from the machine that emits, sending to the machine that subscribed. A machine that still declares `subscribes` throws where it is defined and says so.

  `stator build` carries the `flows/` directory, and a change to a flow does not reset any machine's stored state. (c2d067c)

- A form is reset when its event commits.

  A form bound with `machine.submit(...)` was left as the visitor typed it after its event committed, so a form that adds something still held what had just been added. The page runtime now resets the form on a committed answer, with the browser's own reset: each control goes back to the value it was rendered with. A refused event still leaves the form as typed, to be corrected. A form posted to a command route with `data-stator-enhance` is reset the same way when the route takes it.

  To keep what was typed after a commit, pass the new third argument: `machine.submit('SAVE', {}, { reset: false })`. An enhanced form says `data-stator-reset="false"`.

  A form that edits a record and stays on the page should render the saved value in each control's `value`. The patch for it lands before the reset, so the form shows what a reload would. (063da28)

- The framework expires a session itself when its time comes, and a session store has four more methods to provide.

  - **A session whose life runs out is deleted by the framework**, its live pages are disconnected, and `Sessions` announces `ended` with the reason `expired`. A flow can hear it, so a machine that tracks who is signed in learns of an expiry as it learns of a sign-out.
  - **A session past its time is refused** by a request, an effect, a timer and a flow alike, whichever comes first.
  - **Sessions that fell due while the server was not running** are expired when it starts.
  - **The store keeps sessions in the order they fall due.** The server holds one timer, set for the first, and nothing for each session.

  **A custom `Store` must now provide** `renameSession(from, to)`, `expiresAt(sessionId)`, `sessionIds()` and `sessionsDue(at, limit)`. An app whose store lacks one refuses to start and names it. The built-in stores have all four.

  **A store no longer drops a session at its time.** It holds a due session, still readable, until the framework deletes it, which is what lets the framework say whose session ended. A store may drop one on its own a day past due. The Redis store keeps a sorted set at `<prefix>-due` beside its session keys. (f1b8d3e)

- Two things that broke on a later change are refused when they are written.

  A row of a live list needs an element of its own. A row whose root is a `when()`, `match()` or `each()` had no element when that region rendered nothing, and rows are found by position, so every later insert, remove and move landed one row off. It now throws at render and names the fix: put the region inside the row's element, `<li>{when(…)}</li>`, or leave the row out of the list in its selector.

  A `defer()` cannot sit in a part of the page that is rendered again: an arm of a `when()` or `match()` that a read drives, or a row of `each()`. A defer is filled once, as the page is first sent, so when the arm or row was rendered again it came back empty. It is a compile error where the compiler can see it, and throws at render where it is reached through a component. Move the defer outside, or load the data in a machine and show it with `read()`. (6dc7c0c)

- A shared machine can have an instance per key.

  - **`key` on a shared machine** is a schema for a key, a string or a number, and gives the machine an instance for each one. `Machine.at(key)` names an instance on a page, in a route's `dispatch` and in `app.dispatch`. Naming a machine that has a key without one is a type error.
  - **A page's machines can be a function of the request**: `Stator.machines((request) => [StaffMachine, OrgCustomers.at(request.params.org)])`. It is how a page names an instance, since which one is the request's to say. The function runs before the rest of the frontmatter, the page renders once every instance it names is ready, and it uses the request and nothing else the frontmatter declares. The compiler holds it to reading: it is an arrow that returns its array directly, and a key is made of the request and what is on it, a constant and `??`. A change of shape is the key schema's. A list still works for machines with no key.
  - **`access` is given the key** as its second argument: `access: (claims: Member | undefined, key: string) => claims?.orgId === key`. The key's type is checked against what the schema gives, and `meta.key` in an effect is typed from it, so a branded key stays branded. The key is checked against the schema first, and the rule is asked before an instance is started.
  - **An instance starts when something first reaches it** and is held in memory. Each instance has its own state, effects and `after` timers, and effects read the key as `meta.key`.
  - **`load` fills a shared machine before anything reads it**: `load: async (key) => ({ context: { rows: await rowsOf(key) } })`. The framework awaits it between naming a route's machines and rendering, all of a route's at once, so the first reader is shown a full page and a render stays synchronous. Answering `undefined` says the key names nothing, which is a page that is not found and an event that is refused. A machine with one instance is loaded when the app starts. A `load` that takes longer than `loadTimeout` (ten seconds when not set) fails the requests that waited for it, as one that throws does, and the `signal` it is handed is aborted.
  - **A machine with a key that anyone may reach must have a `load`**, or it is an error when it is defined: with none, anyone could start an instance for any key they make up.
  - **A page is patched by its own instance.** Fan-out is by instance, so a change to one key reaches the pages that show that key.
  - **A page's events go to the instance it named.** An event for an instance the page's render did not reach is refused.
  - A key that does not fit its schema is a page that is not found, and a refusal with `code: 'invalid'` from `dispatch`.
  - `at(undefined)` and `at(null)` name nothing, for a key read from claims a visitor may not have. The page's `canReach` says no.
  - `defineRoute` and `defineDataRoute` take the same function as `machines`, and a page's `render` is handed its machines in order as a third argument.
  - A machine's name cannot hold a `[`.

  An island sends to an instance with `dispatch(Machine.at(key), event)`, which reaches an instance its page named. (ad06efe)

- `stator check` refuses a machine's value that reaches markup outside a `read`. `{cart.total}`, a name the frontmatter set from a machine (`const p = catalog.bySlug(slug)`, then `{p.name}`), and a frontmatter function that reaches one are each rendered once, so the page keeps the value when the machine changes. Each is now an error that names the machine. A machine handed on whole, anything inside a `read`, and an event a handler describes are left alone.

  `once` says a value is rendered once on purpose, such as the starting value of a field someone will type in. It has the two forms `read` has:

  - `once:value={todo.title}` on an element or a component, for an attribute, a prop, `once:text` or `once:html`.
  - `once(source, selector)` and `once(value)` anywhere a value goes: a condition, a list that is mapped, a field of an object.

  `once` takes a machine, an entry, a collection or a read, and gives the plain value as it is when that part of the page renders. Nothing is bound, so a later change sends no patch. Inside an arm it is taken again each time the arm is rendered.

  A `read` in a route's frontmatter gives the page one read to build on: `const product = read(catalog, (c) => c.bySlug(slug))`, then `read:text={product.name}`.

  An island's template refuses a member of the island's class outside a `read` or a handler. `{qty.count}` for a machine the island runs, and `{label}` or `{total()}` for a field or a method, compiled to a server render that has no instance to take them from, and `stator check` passed them. Each is now a compile error. A machine's names `read(qty, (s) => …, fallback)`. (4b96e83)

- The row of a keyed live list is an entry. `each(read(cart, (c) => c.lines), (line) => …, { key: (l) => l.id })` hands its callback an `Entry<T>` that has `key` and nothing else, and every field is read with `read(line, (l) => l.field)`. The entry is live wherever it is passed, a component included, and in any placement: an arm, an arm's condition, a nested list, `class:list`, an island's attribute. A change to one row runs that row's reads and no other's.

  To move a list over, change `row.id` to `row.key` and `{row.name}` to `{read(row, (r) => r.name)}`. The key is a string, as a collection entry's is, so a list keyed by a number writes `Number(row.key)` where an event wants the number. A row's markup can move into a component whose prop is `Entry<T>`.

  `read` takes another read as its source: `read(colorway, (c) => plateStyle(c))`. A component that is handed a read as a prop computes from it this way, and the result is live on whatever that read is live on.

  A read in text position can give markup: `{read(post, (p) => raw(renderContent(p.content)))}` renders it with no element around it and replaces it when it changes. Until now such a read printed `[object Object]`. (8b66b03)

- `each` is for live lists only. It takes a read or a collection, its rows are entries, and a list of a machine's own items takes a `key`. A plain array is rendered once with `map`: `{tags.map((tag) => <li>{tag}</li>)}`. A row of a mapped array can hold reads, arms and live lists like any other markup.

  Removed with the older row:

  - `each(array, fn)` and `each(array, fn, { key })`. Use `array.map(fn)`, or hand `each` a read when the list is a machine's.
  - `each(read(…), fn)` with no `key`. Give the list a key. A list whose rows have no identity of their own is keyed by position: map the index onto each item in the selector and key by it.
  - The second argument of the callback. A position that an event needs is the key, as `Number(row.key)`, and a position that is shown is a field of the item.
  - `read(value, selector)` for any value. A read takes a machine, an entry, a collection, a read, or a list of them, and anything else is a type error. `stator check` no longer has a separate pass for it.
  - Every placement rule for a row's read. An entry's read is an ordinary read, so the compiler has nothing to refuse.
  - `itemBind` and `renderListBody` from `@statorjs/stator/template`.

  Each removed form is a type error, and `each` over an array or over a read with no key throws at render with the form to use.

  An island's own machine is read with or without a fallback: `read(qty, (q) => q.count)` and `read(qty, (q) => q.count, 1)`. (a49d7c0)

- A machine's `peers` may be a function of who it is, so it can read one instance of a machine with a key.

  ```ts
  peers: (who) => [Plan.at(who.key)];
  ```

  - **`who` is the machine's own key or session**: `who.key` on a machine with a key, and `who.claims<Staff>()` on a session machine. Nothing is written on the parameter, and the list it returns types every guard, action and selector.
  - **A keyed peer may be absent**, so it is typed `T | undefined`: its key may name nothing, or the claims it is read from may not be there.
  - **The instance read is held in memory while its reader is.**
  - **Peers stay read-only.** A machine reads a peer's state and never sends to it. Sending between machines is a flow's.
  - **Machines that read one another in a circle are refused** where they are defined, by name, with what to change. Two machines that each wait on the other's `load` are told so when the app starts. (d9f4876)

- Every refusal says who refused. `Refusal.source` is required in the type, and has a third value: `'route'`, for a command route's handler that refuses on its own account.

  A handler writes no `source`. A refusal it returns with none goes out as `source: 'route'`, and one it passes on from `dispatch` keeps the `'schema'` or `'guard'` it came with. `ApiRouteEnvelope`'s refusal is typed `HandlerRefusal`, where `source` is optional, so existing handlers compile as they are.

  A `Refusal` written by hand elsewhere, such as a test's fixture or a mocked response, now needs a `source`. (cdaa2ba)

- The names 3.1 deprecated are removed.

  | Removed                                | Use                          | Where                                              |
  | -------------------------------------- | ---------------------------- | -------------------------------------------------- |
  | `Stator.reads([...])`                  | `Stator.machines([...])`     | a route's frontmatter                              |
  | `reads: [...]`                         | `machines: [...]`            | `defineRoute`, `defineApiRoute`, `defineDataRoute` |
  | `reads: [...]`                         | `peers: [...]`               | `defineMachine`                                    |
  | `helpers.reads`, `{ reads }`           | `helpers.peers`, `{ peers }` | actions, guards and selectors                      |
  | `ReadsMap`                             | `PeersMap`                   | types                                              |
  | `defineApiRoute({ method: 'GET', … })` | `defineDataRoute({ … })`     | a read-only data route                             |

  Each is a type error where it is written. A definer that is still handed `reads` or `method` at runtime throws with the new name, so a plain JavaScript app is told too. A definition no longer carries a `reads` alias beside `machines` or `peers`, `describeMachine()` no longer lists `reads`, and a helpers object built by hand for a test needs `peers` alone.

  Renaming inside a machine changes its source, so that machine's persisted state is reset once, as it is for any change to a machine. (ec508ec)

- Five rules that were loose are now firm, and a page can end early.

  **A route's 404 is final.** A GET is answered by the first route that matches and takes it, and a 404 no longer falls through to a catch-all. A page's 404 is shown by `routes/404.stator` when the app has one, and by the route's own markup when it has none. A data route's 404 is its own response either way.

  **`pass()` hands a request to the next route.** A route that finds the request is not its own to answer calls `Stator.response.pass()` in a page, or `pass()` from a data route's helpers. Nothing after the call runs, and the next route that matches the path is tried. When every route passes, the request is not found. A route that relied on its 404 falling through to a catch-all calls `pass()` there instead.

  **A page can stop without markup.** `Stator.response.notFound()` sets the status to 404 and stops the route, and a `return` with no value in a route's frontmatter ends it under whatever status it set, which is how a page answers a redirect too. Both read well after `return`: `if (!post) return Stator.response.notFound()`. Setting `Stator.response.status = 404` and going on to render still works, for a route that draws its own not-found markup.

  **`Stator.response.redirect(to, status)` sends the visitor somewhere else and stops the route.** The status is said each time, 302 for a move that may change and 301 for one that will not, with 303, 307 and 308 taken too. The target is typed as a path on this site: a string written in place that starts with `/`, or what `safeLocalPath` returns, which is now typed `LocalPath`. A value from the request is a type error until it has been through `safeLocalPath`, and an external URL is one without `{ external: true }` as a third argument, so both are caught in the editor and by `stator check`. A target that would leave the site and got past the types throws.

  **Every file under `routes/` is a route.** A file that exports none stops the app at start and names the file, where it used to be skipped and its URL a 404 with no explanation. A file or directory whose name starts with `_` is never loaded and never a route, so a helper or an island that has to sit beside a route is named `_helper.ts`. A route file named `_x.ts` no longer serves `/_x`.

  **A machine's `send` outside a render throws.** In a template it describes an event for the page to send. Called anywhere else on the server it used to send outside the dispatch path, so nothing was saved and no page was told. Server code sends with `dispatch` in a command route, `app.dispatch` for a shared machine, and a flow between machines.

  **An attribute spread refuses `srcdoc` and the runtime's own attributes** (`data-stator-*`, `data-event-*`, `data-slot`, `data-ref`), with an error. `style` and `class` spread as before. (2c2ef06)

- An app needs a secret, and the session cookie is always signed. The server takes back only a session id it issued, so a client can no longer send one of its own making and be given a session under it.

  - **In production an app does not start without one.** `stator start`, and `createApp` under `NODE_ENV=production`, throw at boot and name the fix: set `STATOR_SECRET` where the app runs, or `secret` in `stator.config.ts`. `stator build` prints a note when none is set where it builds.
  - **The dev server needs none.** It makes a secret the first time and keeps it in `.stator/dev-secret`, which is not committed, so a session outlives a restart of the dev server.
  - **Outside production `createApp` makes one for the process**, which covers tests and a preview run with `NODE_ENV` set to something else.
  - **A session id with no signature is not taken.** 3.5 kept one when the store already held that session, to carry visitors over to a signed cookie. That is gone: a visitor whose cookie was never signed starts a new session.
  - **A test that names its own session id** must sign it. Take the cookie from a first response instead, which is signed already.
  - The signed-cookie methods no longer throw for a missing secret, since there always is one.

  Set `STATOR_SECRET` on every deployment before upgrading. `stator secret` prints a new one and writes nothing, so it works on any machine Stator runs on. (cdaa2ba)

- Calling `claims()` in a shared machine's guard is a type error.

  A shared machine belongs to no session, so `claims()` there always returned `undefined`, and a guard written with it refused everyone. Read `sender()`, which says who sent the event and carries that person's claims. A session machine's guard is unchanged. (843d3ff)

- An app machine is now a shared machine, it says who may reach it from a browser, and a browser it lets in can send it events.

  - **`lifecycle: 'app'` is `lifecycle: 'shared'`.** A machine that still says `'app'` throws when it is defined and says what to write.
  - **`access` says who reaches a shared machine.** `access: (claims) => claims?.role === 'staff'` is given the claims of the session asking, or `undefined` for a visitor with none. It gates a page or data route that reads the machine, a live connection to such a page, and an event sent to the machine by a browser or by a route for a person. A session it refuses gets a `403`.
  - **A shared machine with no `access` is reached by no browser.** A machine a page shows to everyone writes `access: () => true`. Until it does, the page that reads it answers `403`, so every app machine shown on a page needs the line.
  - **A browser sends events to a shared machine it may reach.** `machine.send(…)` in a template and `dispatch(Machine, …)` in an island work as they do for a session machine, with patches in the answer and fan-out to every other page that reads the machine. Any event not marked `serverOnly` is open to a session the rule lets in, so mark each event only server code sends.
  - **A route's `dispatch(Machine, event)` reaches a shared machine.** It sends for the person whose request it is, so `access` is asked, and a refused dispatch answers the request with a `403`. `{ as: system }` is the app's own authority and is not asked.
  - **Server code is not asked.** `boot`, effects, timers, flows and `app.dispatch` act as the app itself.
  - **A page asks before it reads.** `Stator.request.canReach(machine)`, and `request.canReach(machine)` in a data route, says whether this visitor may reach a machine. A machine whose rule reads the claims cannot be read until the route has asked: a `read`, a `send` or a property of it before the question is a type error in the editor and in `stator check`. A page for guests and members alike names a members' machine for both, asks in its frontmatter, and reads it only where the answer is yes.
  - **A file named for a status is the app's page for it.** `routes/403.stator`, `routes/410.stator` and `routes/503.stator` are shown when a page answers with that status, as `404.stator` is for 404, and the nearest one above the path wins. A page that reads a machine its visitor may not reach answers 403, so `403.stator` is what that visitor sees, and it can redirect to sign-in. A file named for a status from 400 to 599 is no longer a page at its own path.
  - **A page that throws is shown `routes/500.stator`**, which reads what was thrown from `Stator.request.error`. With no such file the answer is the plain 500 it was.
  - **`Stator.request` is typed** as the route's request. It was `any`, so a mistake such as `Stator.request.query.get('q')` is now an error: `query` is a plain object.
  - A rule that takes no argument reads no claims, so a page of machines open to anyone keeps its derived `Cache-Control`.
  - The `BrowserEventOf` refusal type `AppMachineSendRefused` is `SharedMachineClosed`, and applies only to a shared machine with no `access`. (bad0add)

- The names that still said "app" for a shared machine say "shared".

  - **`app.dispatchToApp(Machine, event)` is `app.dispatch(Machine, event)`**, on the app object and in `boot`'s context. Code that still calls `dispatchToApp` throws and says what to write.
  - **`persistence.app` is `persistence.shared`.** A config that still sets `persistence.app` throws.
  - **`AppStore`, `InMemoryAppStore` and `RedisAppStore` are `SharedStore`, `InMemorySharedStore` and `RedisSharedStore`**, and the `appStore()` helper is `sharedStore()`.
  - The standalone `dispatchToApp(store, machine, event)` export is `dispatchShared(store, machine, event)`.
  - **A `SharedStore`'s methods are `load(name)` and `save(name, snapshot)`**, where they were `loadAppMachine` and `saveAppMachine`. A store you wrote yourself that still has the old names stops the app at start and says so.
  - `RedisSharedStore` keeps its keys under `stator:shared` when no prefix is given, where it was `stator:app`.
  - The storage line `stator start` prints says `shared` where it said `app`. (f1ca927)

### Minor Changes

- `stator check` refuses two mistakes between machines.

  - **Flows that set one another off without end.** A chain of flows that leads back to where it began is an error that names each flow in it.
  - **An event a flow or an `after` timer sends to a shared machine that a browser may send too.** A browser the machine's `access` rule lets in could send the same event and be taken for the server. Mark the event `serverOnly`. A shared machine with no `access` rule is reached by no browser and is not held to this, and neither is a session machine.

  Both are read from the source, so a flow or a timer written in a way the check cannot follow is not covered.

  The list of open events printed when the dev server starts is gone. The check replaces it. (c2d067c)

- The event gate checks the machine as well as the event type.

  A page's events were taken when the page sent that event type to any machine. One page that sent `CLEAR` to its cart let a browser post `CLEAR` to every other machine it could reach. An event is now taken only when its machine is one of the page's own, and its type is one the page sends. A page's own machines are those the route names and those its code imports, however far down, as an island that dispatches does.

  - **A route with a send the build cannot read is still open, but only for its own machines.** It used to accept every event of every machine.
  - **The build manifest lists each route's machines** beside its event types. A `dist` built before this has none listed and is gated by type alone until it is built again.
  - A machine whose `name` is not written as a literal cannot be listed, and leaves the routes that import it gated by type alone.
  - An island that dispatches to a machine imported from outside the app, which the route does not name, is refused. Name the machine in the route's `machines`.

  `serverOnly`, `access` and guards are unchanged, and are still what decides who may send an event. (c979150)

- An instance of a machine with a key is kept while it is needed, and `persist` works for one.

  - **`persist: true` on a machine with a key** saves each instance under its own id and reads it back when the instance is next reached, in this process or a later one.
  - **An instance nobody needs is let go.** It is needed while a live page that named it is open and while one of its effects is running. A minute after it was last reached it leaves memory and its timers are cancelled. Its own timers firing and its own effects finishing are not a reach, so a machine that polls on a timer stops when nobody needs it. `idle` sets the time in milliseconds.
  - **The next reach brings it back**, from its snapshot with `persist` and from `load` otherwise. A machine with neither keeps its instances until the process ends.
  - **At 10,000 instances** a machine lets go the one reached longest ago that nobody needs, and refuses a new key only when none can be let go. (61eda28)

- A transition can send the page that asked somewhere: `navigate: '/thanks'`, or a function of the context and the event.

  - **The page whose event led to the transition is the one that goes.** For the event it sent, the answer carries the navigation. For an effect that event started, the page is sent on over its live connection when the effect completes, however many effects it took.
  - **Nothing else moves.** Other pages reading a shared machine are patched and stay. An event with no page behind it moves nobody, and neither does a completion that arrives after the page has gone.
  - A route's `dispatch` and `createActor(...).send()` report it as `navigate` on their result. (28d7f9d)

- `Sessions` says when a session opens a live page and when it leaves, so a machine can keep a list of who is here.

  ```ts
  export const joined = defineFlow({
    from: Sessions,
    event: "connected",
    when: (_page, { who }) => who.session,
    send: (page, _helpers, session) =>
      to(Room.at(page.params.id), { type: "JOINED", session }),
  });
  ```

  - **`connected`** is announced when a session opens a live page it did not already have open, with the page's `route` and `params`.
  - **`disconnected`** is announced when the session's last connection to that page goes, with a `reason`: `asleep` when the browser let the connection go because the tab was hidden, and `offline` for a closed tab or a lost network.
  - **Two tabs on one page are one arrival and one departure**, and a page that reconnects within 30 seconds never left. `realtime.offlineAfterMs` sets that wait.
  - **A hidden tab tells the server why it is letting go**, with a small request to `/__away` before it closes its connection.
  - **These are this process's alone.** A restart announces nothing for the connections it dropped, so a list kept from these facts is held in memory and not persisted. Each page reconnects and is announced again.

  An app with no flow that hears them pays nothing. (b7f8fab)

- A `read:` directive writes a read of one source in place. `<td read:text={row.sku}></td>` is the element's content, `<a read:href={row.url}>` is an attribute, and `<div read:html={renderContent(post.content)}></div>` is the content as trusted markup. On a component it sets a prop: `<Plate read:colorway={line.colorway} />`.

  The source is the one name in the expression that a field is read from, so `read:text={formatPrice(cart.total)}` reads `cart`. A prop or a callback's parameter used whole is a source too, as in `read:style={plateStyle(colorway)}`. A constant, a function or a namespace import declared in the frontmatter is never one, so `labels[row.status]` reads `row`. Two candidates are a compile error that names both, and a read of several sources stays `read([a, b], …)`.

  `read:text` puts the value on the element itself, with no `<span>` around it. `stator check` and the editor see the `read()` call a directive stands for, and report a wrong field at the directive.

  Compiled output imports two more names from the runtime, so the compiled-shape contract is now 2. A library compiled before this is refused until it is compiled again. (c3c9f90)

- An app says its claims type once, and reading claims needs no type written at the call.

  ```ts
  declare module "@statorjs/stator/machine" {
    interface Register {
      claims: { userId: string; role: "admin" | "member" };
    }
  }
  ```

  - **Typed from the registration:** `sender()` in a guard, an action and an effect, a flow's `who.claims()`, `request.claims()`, `stator(c).claims()`, `session.claims()` in `seed`, and `setClaims`, which is checked against it.
  - **`endSessions({ … })` needs no type argument** once claims are registered. Its fields are checked against the registered type.
  - **An `access` rule still writes the type on its parameter.** A rule written for a type other than the registered one is a type error.
  - **A library does not register.** There is one registration in a project, and a package that ships machines names the type at the call.

  Nothing changes for an app that registers nothing: claims are `unknown` until a call names a type, as before. (731bb2b)

- An action and a transition's effect are told who sent the event, as a guard is.

  - **`sender()` is in an action's helpers**: `do: (ctx, ev, { sender }) => …`.
  - **`meta.sender()` is in a transition's effect**, and says who sent the event the effect follows. The effect's completion is still sent by the system.

  A shared machine can now keep something for the person who asked without an id in the event. A state's entry effect follows no event and has no `sender`. (683a4a2)

- `sender()` says which session an event came from.

  A person's `sender()` now carries `session`, a `SessionRef`: the same reference a flow reads as `who.session`. It is not the session's id, it stays the same when the id changes, and it is safe to keep in context. A guard on a shared machine can tell one visitor from another by it when neither has signed in, so one vote for each visitor no longer needs a session machine and a flow in between.

  It is set for an event a browser sends, for one a command route dispatches for the person behind the request, and for one a flow sends on their behalf. It is absent for the system, and for an event server code sends with `{ as: claims }`. (33dd039)

### Patch Changes

- A page whose fence redirects is not given a live connection or sent its events.

  When a session's claims change, its live connections close and each page connects again. A page that reads a machine the session may no longer reach was already told to load again. A page that asks `canReach` first and redirects was connected as before. It is now told to load again too, and an event sent from it is not taken, so the redirect its fence writes is what the visitor gets. (ed4f563)

- Closing an app cancels its `after` timers. `app.close()` used to leave them armed, so in a process that went on running, such as a test, a timer could still fire into a store that had stopped. A timer is not durable: a machine that is restored later arms it again with the time already served. (fd1c457)
- A command route gives a browser a session cookie when its handler uses the session, and not before.

  Every request to a command route was answered with a new `stator_sid` cookie if it arrived without one, including a webhook and a request refused before it did anything. The cookie is now set when the route names machines, when the handler sends an event for the person behind the request, or when it sets, clears or rotates the session. A handler that only dispatches with `{ as: system }`, or that answers without touching the session, sets none. (d0cd45d)

- A session that ends with a live page open is announced as `disconnected` from that page.

  `Sessions` announced `ended` for it and nothing for the page, and `ended` does not say which page, so a list of who is on a page kept the visitor on it for good. `disconnected` is now announced first, with the reason `offline`, and then `ended`.

  Also: an app closed and started again in the same process no longer inherits the first one's record of who is on which page, `stator dev`'s app stops its timers when it is closed, and `createDevApp`'s config type takes `realtime`. (1fba592)

- Sessions a flow ended and that are still being found are saved with the sessions.

  They were saved with the shared machines, which are held in memory unless the app configures a shared store. An app that kept its sessions in Redis and its shared machines in memory lost the list on a restart, and a session that had not been found yet could be used again. The list is now kept in the session store, so it is as durable as the sessions it names.

  The `Store` contract no longer says every session has the same life. Sessions are answered in the order they fall due whatever life each was given, which both shipped stores already did. (d0bc877)

- A cookie from before a sign-in is no longer led to the signed-in session.

  Signing in moves a session to a new id, and the framework remembers where it went so that work in flight can follow it. A later request that still carried the old cookie, and whose middleware called `rotateSession()` or `clearSession()`, was treated as such work: it was handed the signed-in session's cookie, or ended that session. Only a move made while the request is in flight is followed now. A request that arrives with an id its session has already left is given a new session of its own. (9f8a650)

## 3.7.1

### Patch Changes

- `stator check` warns when a `read()` selector reaches a machine or a collection the read was not given. Such a read runs again only when its own sources change, so the page keeps the other's old value. The check follows the selector into the functions of your app that it calls, in the same file or imported, and the warning names what was reached, the calls that reached it, and the form that takes both: `read([a, b], (a, b) => …)`. It does not follow a method called on an object or a function passed in as a value. Warnings never fail the check. (0119b13)

## 3.7.0

### Minor Changes

- A guard can read who sent the event.

  A guard's helpers gain `sender<T>()`, which is `{ system: true }` or `{ system: false, claims }`. A machine that is not one session's own, such as an app machine, can now decide who may change it:

  ```ts
  when: (_ctx, _ev, { sender, refuse }) => {
    const who = sender<Staff>()
    return who.system || who.claims?.role === 'admin' || refuse('forbidden')
  },
  ```

  A browser's event is a person's, with the session's claims. A route's `dispatch` is sent for the person whose request it is, and takes the system's authority only with `{ as: system }`, where `system` is exported from `@statorjs/stator/server`. `app.dispatchToApp`, `boot`, an `after` timer and an effect's completion are the system's, the app's own code acting with no person asking. `dispatch` and `dispatchToApp` take `{ as: claims }` to send for someone else.

  A subscription keeps the sender. An event a session machine passes on to an app machine reaches that machine's guard as sent by the person who sent the first one, so the permission check can sit in the machine that holds the data.

  `actor.send` takes the sender as a second argument, and with none it is a person with the claims `createActor` was given. An `actor.on` listener is given the sender after the emitted event. ([#397](https://github.com/statorjs/stator/pull/397))

### Patch Changes

- `stator dev` lists the events of app machines that are not marked `serverOnly`.

  A browser cannot send any event to an app machine today, so the mark changes nothing yet. 4.0 is planned to let a browser send any event that is not marked to a machine it may reach, and an event left unmarked would open. Declare each with `serverOnly<T>()`, or `serverOnly(schema)` to keep its schema. The list is printed when the dev server starts and again when an edit changes it, and is left out under `stator test`. ([#399](https://github.com/statorjs/stator/pull/399))

- An island no longer writes a `javascript:` URL to the page.

  A template rendered on the server empties a `javascript:` or `vbscript:` value in `href`, `src` and the other attributes a browser fetches or navigates to. An island's own attribute writes did not: `<a href={read(profile, (p) => p.url)}>` inside an island set whatever its machine held, when it connected and on every change. An app that passes a URL a visitor chose into such an island could be made to render a link that runs script when clicked.

  The guard is now in the one function every tier uses to set an attribute, so an island's writes are held to what a server render is. An island compiled into a library picks it up from the app's Stator with no rebuild. The island's shell applies it too, to a url-bearing attribute on the island's own element at first render, which a later patch of the same attribute already did.

  If an island of yours binds a URL attribute to a value a visitor can set, update. ([#401](https://github.com/statorjs/stator/pull/401))

- A session is no longer written back after it has been moved or deleted.

  `rotateSession()` and `clearSession()` called from middleware ran at once, with no regard for a request already in flight on the same session. That request then saved its machines under the old id, so a session that had just been cleared came back, and one that had been rotated left its newest state behind under the id the rotation was meant to retire. Both now wait for the request in flight, which saves first.

  A request's claims were saved after its handler had let go of the session, where a rotation from another request could come between the two. They are now saved before the handler lets go, and under the same lock in a request that has no handler of its own.

  A live connection that is the first to load a session machine now saves it and runs its entry effect, as a page request does. Before, the machine waited for the next request. ([#400](https://github.com/statorjs/stator/pull/400))

- Four small fixes.

  - `<fieldset>` takes `disabled`, `form` and `name`. They were missing from its attribute type, so disabling a whole form for a viewer failed `stator check`.
  - `stator test` passes Node's flags through. `stator test --test-name-pattern=saves` and `--watch` were dropped before they reached the runner, and only file paths arrived.
  - `createDevApp` honours `sessions.cookie.sameSite`. The dev server always set the session cookie `Lax`, so a `Strict` policy could be tried only in production.
  - A use of `Stator` on its own in a frontmatter fence, such as `const { response } = Stator`, is a compile error at its line. It compiled before and threw `Stator is not defined` on the first request. ([#402](https://github.com/statorjs/stator/pull/402))

## 3.6.0

### Minor Changes

- A guard can read its session's claims.

  A guard's helpers gain `claims<T>()`, which returns the claims of the session the machine belongs to, the same ones `stator(c).claims<T>()` reads. A check on who is signed in no longer needs the role copied into a session machine for `peers` to read:

  ```ts
  when: (_ctx, _ev, { claims, refuse }) =>
    claims<Staff>()?.role === 'admin' || refuse('forbidden'),
  ```

  The claims are read as they stand when the event is sent. A handler that sets claims and then sends has its guard read the new ones, and an effect's completion or a timer reads what the session has stored. An app machine and a machine in an island belong to no session and get `undefined`. `createActor` takes a `claims` option for tests. (8d2253e)

### Patch Changes

- `stator check` reports a `read()` of a row that is not inside the row's own `each()`.

  `read(row, …)` is live only where `row` is the parameter of the `each()` callback the read sits in. A row passed to a component and read there, or a read of any other plain value, passed the check and then failed the page with a 500 when it rendered. The check now reports each one at its line in the `.stator` file, and the error at render says what a row's read needs. A machine passed to a component as a prop is read as before. (ada72f5)

## 3.5.0

### Minor Changes

- A command route can read a posted form into the types its schema expects. A form sends text, so a number arrives as its digits, a ticked checkbox as `on`, an unticked one not at all, and a `<select multiple>` as one value, several or none. `formBody(schema, { seats: formNumber(), active: formBoolean(), tags: formList() })`, from `@statorjs/stator/server`, wraps any Standard Schema and reads the named fields before the schema checks them, so a route uses the same schema a machine event does. `formNumber()` reads a plain decimal number and treats an empty field as having no value. `formBoolean()` reads a field that was not posted, `false`, `0`, `off` and `no` as `false`, and `true`, `1`, `on` and `yes` as `true`. `formList()` makes a name posted once, several times or not at all a list. Anything a reader does not recognise is left as it was, so the schema refuses it with its own message. A value that already has its type passes through, so the route takes a JSON body too. (2de0e37)
- A live page's connection is closed when its session ends or its claims change, and a session can be ended from outside it.

  A connection renders with the claims and session state it was opened with, and only `rotateSession` and `clearSession` closed it. A session that expired in the store, or whose claims were set or cleared with no rotation, left the connection open, so a signed-in page left on screen went on receiving its updates. The connection is now closed in both cases and the browser reconnects to be checked afresh, as it does after a rotation. Writing the same claims again closes nothing. A session with nothing stored has nothing to expire and is left alone.

  `sessions.revoke(sessionId)` ends a session by its id: everything stored for it is deleted and its live pages are disconnected. It is on `app.sessions` and on the `boot.ts` context, and a command route and a middleware have it as `revokeSession(sessionId)`. It is for a "sign out everywhere" button, a disabled account or a leaked credential. To have an id to revoke, a command route now has its session id as `sid`, and `rotateSession()` returns the id the session moves to, so a login can record it against the account.

  `Store` gains an optional `expiresAt(sessionId)`, which the built-in stores implement. A custom store without it still has its connections closed on time when one process makes every write that extends a session. ([#390](https://github.com/statorjs/stator/pull/390))

- The session cookie is signed when the app has a secret. With `secret` set in `stator.config.ts`, or `STATOR_SECRET` in the environment, Stator signs every session id it issues and takes back only an id whose signature verifies. A client can no longer send a well-formed session id of its own making and be given a session under it. A visitor who was signed in before the secret was set stays signed in: an unsigned id is kept when the store already holds that session, and its cookie is set again with a signature. Without a secret the cookie is unsigned, as before, and `stator start` logs a warning in production. Changing the secret ends every session. A secret is required in 4.0. (72bb8fa)

### Patch Changes

- The in-memory session store kept the snapshots of a session that expired and was never read again, for the life of the process. An app running on one process with no Redis grew by every visitor who did not come back. The store now drops expired sessions on a sweep, which a write runs at most once a minute. Sessions in Redis were never affected, since Redis expires them itself. (2e40725)
- A field a form did not send is refused with the message the app wrote for it. An empty number input and a radio group with nothing picked send nothing, and Valibot answers a key that is absent with a message of its own, so the form showed `Invalid key: Expected "seats" but received undefined` under the field. When a schema's issue names a field that was not sent, the value is now checked once more with that field present and `undefined`, and those are the messages reported. This holds for an event's payload and for a command route's `body`. It changes which message is shown and nothing about what is refused. (6b53698)

## 3.4.0

### Minor Changes

- A form bound with `machine.submit` is checked against its event. The compiler reads the form's controls, whose names and types are static in the template, and the editor and `stator check` compare them with the event's schema. A field the event needs and no control supplies is an error on the `<form>` tag. A control the event has no field for, and a control whose type cannot produce the field's type (a text input for a `number`, a `<select>` with an option the event does not accept), is an error on the control's `name`. A field the page fixed with `submit`'s second argument needs no control. A component with a literal `name` prop counts as a control of unknown type. A form whose control names are expressions, or whose controls are rendered inside a callback such as `.map(...)`, cannot be checked, and the compiler warns at the control that it is not. A `type="file"` input inside a form bound with `machine.submit` is a compile error that names the fix, since a machine event is JSON. (005d58e)
- A form posted to a command route with `data-stator-enhance` behaves as a form bound with `machine.submit` does. A route that refuses the body, by its `body` schema or by answering 422 with a refusal, is shown in the form's `error:for` and `error:form` elements, and a field with no element reports through the browser's validation bubble. The form ignores a second submit while its POST is in flight. The form is left as the visitor typed it: what happens next is the route's to say, in the envelope it returns. The request is still real `FormData`, so a file input works and the route's schema does its own coercion. ([#368](https://github.com/statorjs/stator/pull/368))
- A refused form shows the answer beside the field. `<p error:for="email"></p>` marks where a field's message goes and `<p error:form></p>` where a message about the whole submission goes. Both render hidden. When a form bound with `machine.submit` is refused, the page runtime puts each issue's message in the element for its field, marks the control `aria-invalid`, points its `aria-describedby` at the message and focuses the first invalid control. A field with an issue and no element for it reports through the browser's own validation bubble. The `error:form` element gets the refusal's `message`, or an issue the form has no field for. When there is nothing else to show it gets a default, which is the text the element was rendered with or "That could not be submitted." A schema failure and a guard's `refuse` are shown by the same rule, and everything is cleared on the next submit. ([#369](https://github.com/statorjs/stator/pull/369))
- A form in a server template can send what the visitor typed. `on:submit={desk.submit('REGISTER')}` names a machine and an event, and the page runtime reads the form's controls into that event when it is submitted, with no island and no route. The control decides the type of what it sends: a `type="number"` or `type="range"` control sends a number and nothing when empty, one checkbox sends a boolean, checkboxes that share a name send the list of checked values, a radio group sends the checked value, a `<select multiple>` sends a list, and everything else sends a string. `name="address.city"` builds an object and `name="tags[]"` a list. `submit` takes the fields the page already knows as a second argument (`row.submit('RENAME', { id: row.id })`), and a control cannot override one. The form carries `data-stator-pending` while its POST is in flight and ignores a second submit in that time. The form is left as the visitor typed it, refused or committed: what the page shows once a form is accepted is the state its machine moved to. The event must be declared with a schema in `events()`, since the schema is what checks the fields, and it cannot be `serverOnly`. `on:` also accepts a descriptor directly, so `on:submit={desk.submit(...)}` needs no arrow function. ([#366](https://github.com/statorjs/stator/pull/366))
- The button that submits a form sends its `name` and `value`, as it does in a form the browser submits. This holds for a form bound with `machine.submit`, where it becomes a field of the event, and for a form posted with `data-stator-enhance`. Two buttons that share a name (`<button name="intent" value="draft">` and `<button name="intent" value="publish">`) are checked against the event as one field whose type is the union of their values. (a0c99ba)
- A command route can pass a refusal back to the form that posted to it. A handler that returns `{ refusal }`, usually the one `dispatch` handed it when a machine's guard refused, is answered 422 in the shape `/__events` refuses with, so a form posted with `data-stator-enhance` shows it in its `error:for` and `error:form` elements. The request log records it as a refusal, at debug. (f0c6c75)

### Patch Changes

- A plain property read of a machine inside a `when` or `match` arm or an `each` row is current when the arm is rendered again over the live connection. `value={checkout.name}` showed the value from when the page first connected, where `value={read(checkout, (c) => c.name)}` showed the current one. Both now read the same value. This covers selectors, `state` and `snapshot`. (186bc39)
- A project that type checks with TypeScript 7 got five errors from inside Stator, in `compiler/styles.ts`: one "Instantiations of the following types appear infinitely circular: 'Container', 'Diff'" and four implicit `any` parameters. They came from the types `postcss-selector-parser` shipped before 7.2.1, which TypeScript 7 rejects. Stator now requires `postcss-selector-parser` 7.2.1 or later, where the types are fixed. Scoped CSS output is unchanged. ([#365](https://github.com/statorjs/stator/pull/365))

## 3.3.2

### Patch Changes

- A page that had fallen behind the server could remove or move the wrong row of a keyed `each`. A page that is not live hears nothing between its own events, so after the same visitor changed the list in a second tab, or another visitor changed shared state, the next answer's list patches were applied by index to rows that were no longer at those indexes. Each keyed row now carries its key in a `data-stator-key` attribute on its root element, and each `insert`, `remove` and `move` patch names the row it expects. A page that finds a different row there reloads instead of patching, and fires `stator:patch-diverged` on `window` first. The event that was sent is still committed, so the reloaded page shows it. ([#359](https://github.com/statorjs/stator/pull/359))
- A live page could end up showing a value the server had already moved past. When an event committed and its effect finished a few milliseconds later, the first patch travelled in the answer to the dispatch and the second over the live connection, and a browser could apply the second first. The page then applied the older patch on top of the newer one. Every message that belongs to a live connection now carries the connection it belongs to and its place in that connection's order (`stream` and `seq` on the envelope), on both channels, and the client applies them in that order, holding one that arrives early. A message that waits 5 seconds for one that never comes makes the page reconnect and resync. `dispatch()` resolves once its answer has been applied at its place. The fields are additive: a client that ignores them behaves as before. ([#364](https://github.com/statorjs/stator/pull/364))

## 3.3.1

### Patch Changes

- An `after` timer on a session machine's initial state fires. A machine that had only just been created was not saved unless something else committed it, and the timer's event is dropped for a machine the store does not hold, so the timer never moved the machine and every page load started the countdown again. A new session machine whose initial state declares `after` is now saved by the request that creates it. App machines were not affected. This release resets every session once, as any change to the engine does. ([#349](https://github.com/statorjs/stator/pull/349))
- A page or data route GET no longer overwrites an event that committed while it was running. The first GET to load a session machine saves it when its initial state has an entry effect or an `after` timer, and it did so without the session lock, after its render. An event sent in that window committed and was then replaced by the GET's older copy of the machine. A GET now loads a session's machines and saves a new one as one step under the session lock, before it renders. The lock is not held while the page renders, so a slow render or a `defer` does not hold up the session's events, and a GET that reads no session machine still takes no lock and writes nothing. ([#349](https://github.com/statorjs/stator/pull/349))
- An island in a keyed row survives the row being moved. A move takes the row out of the document and puts it straight back, which the island took as being removed and added: `setup()` ran a second time, listeners and bound text were duplicated, and its client machines were stopped and seeded again. An island now tears down only when it is still out of the document a microtask after it left, so a moved island keeps its wiring and its state. ([#351](https://github.com/statorjs/stator/pull/351))
- A live page that shows only a machine whose selectors read another session machine is patched when that other machine changes. The page's connection kept the machine it did not bind as it was when the page connected, so the derived selector answered with the old value and no patch was sent until a reload. ([#350](https://github.com/statorjs/stator/pull/350))
- The page runtime at `/static/client.js` is minified in production and carries an `ETag` of its content. A browser still revalidates it on every page load, so a deploy is picked up at once, but the answer is now a bodyless `304` instead of the whole script. The dev server keeps the script readable, and the inspector script is served the same way. ([#353](https://github.com/statorjs/stator/pull/353))
- A send settles the transition before it delivers emits. The action and the emit payloads run first, against a draft, so a throw from either leaves the machine as it was and counts no commit. The new state is then entered, its timers armed and its effects scheduled, and only then are emit listeners called.

  This fixes two faults. A listener that sent an event back to the same machine found it between states, and the outer send then re-entered the wrong state: the state value, the `after` timers and the pending entry effect disagreed. And a listener or payload that threw left an app machine in its new state with no entry effect and no timers, for the life of the process.

  A subscribing machine now runs after the emitting machine's effects are scheduled, where it used to run before.

  This release resets every session once, as any change to the engine does. ([#348](https://github.com/statorjs/stator/pull/348))

- `stator build` keeps an app's own files under `static/assets/`. The build cleared that directory before writing island bundles into it, so an app with an island lost those files from `dist` and they answered 404 in production. They now sit beside the bundles. A file of the app's that holds the exact name of an emitted bundle with different contents fails the build with a message naming it. ([#353](https://github.com/statorjs/stator/pull/353))
- A template that does not parse is a compile error. The compiler did not read the parser's own diagnostics, so an HTML comment, a closing tag with nothing open or an expression left unclosed compiled to markup nobody wrote: a comment printed on the page as text, an element closed in the wrong place. The first syntax error is now reported with its file, line and code frame.

  A template is JSX, so a comment is written `{/* … */}`. An HTML comment `<!-- … -->` is named in the error with that fix.

  The editor reports the same error as you type, since the language server runs the compiler for its diagnostics. ([#352](https://github.com/statorjs/stator/pull/352))

## 3.3.0

### Minor Changes

- A keyed collection, the home for state an app learns and does not decide. `collection<V>({ name })` from `@statorjs/stator/collection` is a named set of records held in memory, with `set`, `delete`, `get`, `keys`, `markReady` and `markStale`. Writes are gathered and announced once per microtask to anything that called `subscribe`. Nothing in a page or a machine reads a collection yet. ([#342](https://github.com/statorjs/stator/pull/342))
- A page reads a collection. `read(collection.entry(key), selector)` binds one record: it is run again when that key changes and for no other change, and a key that is not there yet reads as `undefined`. `each(collection, (entry) => …)` renders a row per member, where each row is an entry read with `read(entry, selector)`. A member added or removed is one insert or one remove, and a change to a record patches the fields of its row alone. A row can be handed to a component, which reads it the same way.

  Inside a `when` or `match` arm in a row, an entry is read from a component the row is passed to. A `read` of the row written directly in the arm is still refused by the compiler, as it is for a row of any list. ([#343](https://github.com/statorjs/stator/pull/343))

- A machine names a keyed collection in `peers`. A guard, an action and a selector read it as `peers.robots`, a view with `get`, `keys`, `ready` and `stale` and nothing that writes. A page that reads a machine whose selectors derive from the collection is re-run when the collection changes. A session machine may name a collection in `peers`.

  `peers` keys a collection by its name, so the name is given as a type: `collection<Robot, 'robots'>({ name: 'robots' })`. A collection declared without it is a type error in `peers` that says so. The one-argument form is unchanged everywhere else.

  A collection refuses a write made while a machine is handling an event. A guard, an action and a selector only read: write from an effect, from `boot.ts` or from a route, and let a machine react through `subscribes`. ([#346](https://github.com/statorjs/stator/pull/346))

- An app machine subscribes to a keyed collection. `subscribes: [{ from: robots, dispatch: 'ROBOTS_CHANGED' }]` delivers `{ type, changed, removed }` once per flush, each a list of keys, and the machine reads the records from the collection. `dispatch` may be a function from the change to an event, or to `null` to deliver nothing. There is no `event` field, since a collection has no emits.

  A machine is told what the collection already holds when it is wired: every key present, as changed, once the collection is ready. Under `stator dev` that happens each time an edit rebuilds the machines, so a machine that derives its state from records gets it back after an edit.

  A live page gets one message for a change: the record's own patches and the patches of every machine that moved because of it. A session machine that subscribes to a collection is an error at start.

  This release resets every session once, as any change to how machines are wired does. ([#346](https://github.com/statorjs/stator/pull/346))

- A page reads a collection as a whole. `read(collection, selector)` gives the selector the collection's `ready`, `stale` and `members`, each member a key and a value. `ready` tells a collection that is empty from one that has not loaded, and a `when` can turn on either flag.

  A sorted or filtered list is a selector: `each(read(places, (c) => c.members.filter(…).sort(…)), (place) => …)`. When the selector returns members, the rows are those records' entries, so a change to one record re-runs the reads on its row alone, and the selector is run again only to settle which rows there are and in what order. A list of the app's own objects takes a `key` and is an ordinary keyed list. ([#344](https://github.com/statorjs/stator/pull/344))

- A command route can declare a `body` schema. `defineApiRoute({ body })` takes any Standard Schema, reads the request body as JSON or as a form, and checks it before the handler runs. The handler reads the schema's output as `request.body`, typed from the schema. A body that fails is answered `422` in the shape `/__events` refuses with, a body that is JSON or a form and cannot be read is answered `400`, and any other content type is answered `415`. The handler runs for none of them. A route with no `body` behaves as before. ([#340](https://github.com/statorjs/stator/pull/340))
- `read` takes several sources. `read([forecasts.entry(id), settings], (forecast, s) => …)` gives the selector one argument per source and runs again when any of them changes. Machines, collection entries and whole collections are taken together, so a record is joined with a visitor's machine at the binding and the read still listens to that record's key alone. A list filtered by a machine is the same form: `each(read([places, settings], (c, s) => c.members.filter(…)), (place) => …)`, with rows that read their own records.

  `class:list` and `style:list` now register one binding for all the sources in their spec. Two fixes come with it: a spec that read two machines could miss a patch when the second change brought the attribute back to its first value, and a collection entry read inside a spec was handed the collection in place of the record. ([#345](https://github.com/statorjs/stator/pull/345))

### Patch Changes

- A subscription between two app machines now has the limits a subscription from a session machine already had. A cycle of emits between app machines ends with an error that names the last hops, where it used to overflow the stack. An app machine that refuses an event delivered by a subscription is no longer saved or fanned out, since it did not change.

  This release resets sessions. The fix is in the code that runs machines, so every machine's code hash changes and each session starts fresh on its next request. ([#338](https://github.com/statorjs/stator/pull/338))

- `stator test` no longer prints the list of undeclared machine events. Every test file starts an app of its own, so an app with machines still declared as a type got the same list once per file, over the test results. `stator dev` prints it as before, and so does a test run when the config sets `events.schemas` to `'warn'`; `'require'` is still an error everywhere. ([#336](https://github.com/statorjs/stator/pull/336))
- A list written with `each` and no `key`, whose rows read their item directly, is no longer sent again after every event on its machine. It was compared by reference, and every event leaves each row a new object, so an event that never touched the list resent the whole of it. The list is now compared by content and is sent only when a row differs. ([#339](https://github.com/statorjs/stator/pull/339))

## 3.2.1

### Patch Changes

- A package that emits declarations can export a machine declared with `events()`. The machine's type carries a symbol key that `@statorjs/stator/machine` did not export, so `tsc` failed with "cannot be named" and a library could not publish such a machine. The entry now exports the key as the type `CHECKED`, with `SameAsOutput`; the machine's file imports it: `import { type CHECKED, defineMachine, events } from '@statorjs/stator/machine'`. ([#333](https://github.com/statorjs/stator/pull/333))

## 3.2.0

### Minor Changes

- A machine can declare its events as a map of payload schemas: `events: events({ ADD: v.object({ by: v.number() }), RESET: null })`, with `events` and `serverOnly` from `@statorjs/stator/machine`. The event union is inferred from the map, so guards, actions and effects are typed with no separate union, and a schema is any Standard Schema validator the app brings (Valibot, Zod, ArkType). `serverOnly<T>()` and `serverOnly(schema)` mark an event the browser may not send. Nothing validates with the map yet, and `events: {} as Events` works as before. This release changes the engine, so sessions reset once on upgrade. ([#324](https://github.com/statorjs/stator/pull/324))
- An event that comes in from outside is checked against the schema its machine declared with `events()`: at `/__events`, in an API route's `dispatch`, and in `dispatchToApp`. A payload that fails is refused (a 422 at `/__events`, `{ committed: false, refusal }` from the other two) with `code: 'invalid'` and one issue per bad field, and the machine is not sent the event; a payload that passes reaches the machine as the schema's output, without keys the schema does not declare. Every refusal now carries `source`, `'schema'` or `'guard'`, which tells a malformed payload from a guard that said no: a guard's 422 body gains `"source": "guard"`, so a test that compares a whole refusal needs the field (the type keeps it optional, so a refusal written by hand still typechecks). A machine declared with `events({...})` whose chart names an event the map does not declare now fails when it is defined. API-route `dispatch` and `dispatchToApp` are typed by what a schema accepts. A machine declared with `events: {} as Events` is not validated. The `/__events` envelope check no longer uses Zod, and its `detail` is a sentence naming the bad field. ([#327](https://github.com/statorjs/stator/pull/327))
- `stator dev` lists the machine events that no `events()` map declares when it starts: every event of a machine that still declares its events as a type only (`events: {} as Events`), by machine. 4.0 requires a schema for every event, and this is the list of what is left. `events.schemas` in the config sets what happens: `'warn'` (the default) prints the list, `'require'` prints it as an error, stops `createApp` and `stator start`, and makes `stator check` and `stator build` fail for a machine that declares its events as a type only, so the gap is found in CI; `'off'` says nothing. Under `'warn'` and `'off'`, `stator build` and `stator check` are unchanged. ([#328](https://github.com/statorjs/stator/pull/328))
- An island's bundle carries no event schema and no validator unless the island's own code uses a schema. A machine an island runs with `use()` has its `events()` map taken out of the bundle, with any schema declared beside it that nothing else uses; a machine an island only dispatches to was already just a name. An island that wants to check a form with the same rules imports the schema by name, and reading `Machine.events` in an island script is an error at its line, in the bundler and in `stator check`. On the server, editing a schema resets that machine's sessions, as editing a guard does, and a validator's patch or minor release does not: a package a machine reaches only through its `events()` map counts toward its hash by major version (by minor below 1.0). ([#329](https://github.com/statorjs/stator/pull/329))
- `presence.sessions()` says which sessions have a live page open right now: one entry per session, route pattern and params, with the number of connections it holds. `boot.ts` receives `presence` on its context and a `StatorApp` carries it as `app.presence`, so a poll loop can work often for what someone is watching and rarely for the rest. It reads this process's connections only. ([#325](https://github.com/statorjs/stator/pull/325))
- The `serverOnly: [...]` list on `defineMachine` is deprecated. Mark the event in the `events()` map instead, with `serverOnly<T>()` or `serverOnly(schema)`, which says the same thing beside the event's type. Nothing changes at runtime: the list keeps working through 3.x, including together with the map, and is removed in a later major. Editors show it struck through. ([#332](https://github.com/statorjs/stator/pull/332))

## 3.1.0

### Minor Changes

- Upgrading to 3.1 resets persisted sessions once: the engine changed, so every session machine and every `persist: true` app machine starts fresh on the first deploy. ([#314](https://github.com/statorjs/stator/pull/314))
- `stator:dispatch-refused` and `stator:dispatch-error` fire from the element that sent the event and bubble, so an ancestor can handle failures inside it. `window` listeners still receive both; `event.target` is now that element. ([#300](https://github.com/statorjs/stator/pull/300))
- A patch that throws no longer drops the rest of its batch: it is skipped, logged, and reported by a new `stator:patch-error` window event. Island `dispatch()` never rejects, and island sends appear in the inspector. ([#290](https://github.com/statorjs/stator/pull/290))
- An island's `use()` instance types `send` as the `SendResult` it already returned, selectors get `helpers.peers` beside `reads`, and the inspector labels a machine's peers "peers". ([#298](https://github.com/statorjs/stator/pull/298))
- The client reads the body of a non-2xx `/__events` response, so the server's error message reaches `dispatch()` as `error.message`. `DispatchResult` is now a union on `ok`, and a malformed 200 resolves `ok: false` instead of rejecting. ([#289](https://github.com/statorjs/stator/pull/289))
- Island `dispatch()` returns the machine's `refusal` beside `committed: false`, and a new `stator:dispatch-refused` window event fires for every answered event that did not commit, template sends included. ([#299](https://github.com/statorjs/stator/pull/299))
- `defineDataRoute` defines a read-only GET data route with no `method` field. `defineApiRoute({ method: 'GET' })` still works and builds the same route; it is deprecated and removed in 4.0. ([#297](https://github.com/statorjs/stator/pull/297))
- `stator dev` warns the first time an image is requested at a width not in `images.widths`, naming the page that asked. ([#281](https://github.com/statorjs/stator/pull/281))
- An image width not in `images.widths` redirects to the next listed width up, and past the largest to the original. It was a 400, which a browser shows as a broken image. ([#279](https://github.com/statorjs/stator/pull/279))
- Machine hashes are measured for a `node24` target, matching the Node floor. A machine using syntax esbuild rewrote for Node 20, such as an import attribute, gets a new hash. ([#287](https://github.com/statorjs/stator/pull/287))
- Routes declare `machines:` and `.stator` routes use `Stator.machines([...])`; `reads:` and `Stator.reads` are deprecated aliases until 4.0. `stator check` now warns, located, at every use of deprecated Stator API. ([#302](https://github.com/statorjs/stator/pull/302))
- Machines declare `peers:` and read `helpers.peers`; `reads:` and `helpers.reads` are deprecated aliases until 4.0. A hand-built helpers stub typed `ActionHelpers` now needs `peers` as well. ([#286](https://github.com/statorjs/stator/pull/286))
- A guard can refuse with a reason: `helpers.refuse(code, { message?, issues? })` records it and returns `false`. `actor.send()` returns `{ committed, refusal? }` instead of `void`. ([#285](https://github.com/statorjs/stator/pull/285))
- A guard's refusal reaches the caller: `/__events` answers 422 with `refusal` in the envelope, and API-route `dispatch` and `dispatchToApp` return `{ committed, refusal? }`. A bare `committed: false` is unchanged. ([#304](https://github.com/statorjs/stator/pull/304))
- Request bodies can be capped: `requests.maxBodyBytes` in config and `maxBodyBytes` per API route, with a 413 over the limit. No default in 3.x, where a body over 1 MiB logs a warning; 4.0 defaults to 1 MiB. ([#283](https://github.com/statorjs/stator/pull/283))
- `refusals: {} as 'invalid' | 'full'` on `defineMachine` types a machine's refusal codes, checked in `refuse()` and in `refusal.code` on island, API-route and `dispatchToApp` results. Omitted, codes stay `string`. ([#306](https://github.com/statorjs/stator/pull/306))

### Patch Changes

- An API route handler that throws its own error after its body passed the limit still answers 413, and that error is now logged as a warning. It was dropped. ([#310](https://github.com/statorjs/stator/pull/310))
- A failed app-store write while an app machine's entry effect settles is logged at error level instead of ending the process. ([#294](https://github.com/statorjs/stator/pull/294))
- A derived `Cache-Control` no longer replaces one set by middleware or a handler, and is never added to a redirect or to a request carrying `Authorization`. ([#303](https://github.com/statorjs/stator/pull/303))
- An event named after an `Object.prototype` member (`constructor`, `toString`, `__proto__`) is handled only when the machine declares it. It was committed and persisted as if handled. ([#288](https://github.com/statorjs/stator/pull/288))
- An unlisted-width image redirect encodes its `Location`, so a name with non-ASCII characters or a `%` no longer answers 500. A missing image is a 404 at any width, not a cacheable redirect. ([#308](https://github.com/statorjs/stator/pull/308))
- An island component kept under `routes/` no longer crashes `stator start`. Route discovery imported the build's browser entry for it in Node; it now skips `*.stator.client.ts`, so the built app serves the page as dev does. ([#301](https://github.com/statorjs/stator/pull/301))
- An `after` delay longer than about 24.8 days fires at its deadline. Node clamped it to 1 ms, so a 30-day timer fired at once. ([#293](https://github.com/statorjs/stator/pull/293))
- `match()` looks up only the arms its cases declare. A value such as `constructor` or `toString` threw during render; it now renders an empty slot. ([#292](https://github.com/statorjs/stator/pull/292))
- A definition spread back into its definer with its machine list overridden (`{ ...Base, peers: [Other] }`, or `reads:`) takes the override. The deprecated `reads` alias on a definition is not enumerable. ([#312](https://github.com/statorjs/stator/pull/312))
- Static attribute values with quotes, `${` or a backtick render as written, and entities in a component's string props are decoded as they are on elements. `${…}` inside a quoted attribute is now literal text: write `title={`…`}` to interpolate. ([#296](https://github.com/statorjs/stator/pull/296))
- `stator build` keeps a `#` alias to a package's `.stator` export as written, so it works at `stator start`, and accepts a `#` import resolved through a nested `package.json`. ([#311](https://github.com/statorjs/stator/pull/311))
- `stator build` resolves `#` subpath imports as `stator dev` does. A route importing a component through one lost its scoped CSS and island script in the build. ([#295](https://github.com/statorjs/stator/pull/295))
- A `// @env happy-dom` test gets happy-dom's `localStorage` and `sessionStorage` on Node 25 and later, where Node's own `localStorage` global is undefined by default. ([#298](https://github.com/statorjs/stator/pull/298))
- A value parsed from JSON can no longer pass for trusted template output (`html`, `raw()`, an `each`/`when`/`match` region, a `read()` result). The markers are now symbols, which JSON cannot carry. ([#291](https://github.com/statorjs/stator/pull/291))

## 3.0.4

### Patch Changes

- 2b12a38: A live page told to reload for a new build no longer loops when a CDN is still serving the old page. It reloads once; if the page that comes back is still the old build it waits (5 s, then longer) before trying again, and shows `data-stator-connection="stale"` meanwhile. Before, a cache that ignored the reload's revalidation header kept the tab reloading many times a second until its entry expired.
- ce5a6f8: A GET that reads claims is never marked `Cache-Control: public`. It was marked when the read found no claims, which let a shared cache serve the anonymous page to a signed-in visitor of the same URL. Pages and data routes that read claims are now served from the origin for everyone; middleware that calls `claims()` on every request withdraws derived caching from every page, so read claims only on the paths that need them. A hand-set `Cache-Control` still wins.
- 67f9eac: `stator dev` now applies `events` from `stator.config.ts`. `events.gate` and `events.maxBytes` were read by `stator start` only, so a dev server always enforced the gate and used the default 64 KB body cap whatever the config said.
- b5309d5: A page served by a catch-all route after another route answered 404 now gets its live updates and events from the route that rendered it. Before, `/__sse` and `/__events` used the first route matching the path, so such a page was patched from a different template and its events were checked against the wrong route. The page names its route in a `stator-pattern` meta, which the client echoes; pages served by their first match send nothing new.
- 5fc5fea: A page whose layout no longer matches what the server renders for it reloads instead of taking patches. Signing in or out in another tab, or going Back to a page after signing in, could leave a tab with one session's page receiving another's updates; where the template chose markup with a plain `{x ? … : …}` on claims or machine state, values landed on the wrong elements until the page was reloaded. Each page now carries a fingerprint of its binding layout, the server compares it on `/__sse` and `/__events`, and a mismatch reloads the page once. An event sent from such a page still takes effect. `when(read(machine, …))` branches were never affected.
- 110b272: `stator check` and the language server warn about a plain conditional that is chosen once at render from a value that can change afterwards. `{found ? <PollPage /> : <NotFound />}` or `{isOwner && <Tools />}`, where the test comes from `Stator.request.claims()` or from a value read off a machine handle in the frontmatter, has no id scope of its own, so a later live update can land on the wrong elements until the page reloads. The warning points at the conditional and names the fix: `when(read(machine, …), …)`, which makes the branch part of the page's live state. It fires only when an arm holds a binding (`read()`, `each`/`when`/`match`, an `on:` handler) or a component; a test computed by a helper function isn't traced. It never fails the check.

## 3.0.3

### Patch Changes

- 636a76f: An event sent from the browser to an app machine is now refused clearly. `/__events` answers with a 403 that names the machine and points to the session-machine gateway, instead of failing with a 500 and a "not loaded into this runtime" stack trace. A template `machine.send(…)` or an island `dispatch(Machine, …)` aimed at an app machine is also a type error at the call, so `stator check` and the editor report it before it runs. A machine def now carries its `lifecycle` as a literal type to make that possible.

## 3.0.2

### Patch Changes

- a8cb8b9: Templates type the microdata attributes (`itemscope`, `itemtype`, `itemprop`, `itemid`, `itemref`) and the remaining HTML global attributes (`inert`, `translate`, `spellcheck`, `contenteditable`, `enterkeyhint`, `inputmode`, `autocapitalize`, `autocorrect`, `autofocus`, `accesskey`, `nonce`, `is`, `part`, `exportparts`, `slot`, `writingsuggestions`) on every element, so schema.org markup passes `stator check`. `inputmode` is now checked against its HTML keywords.
- e2fe043: `stator check` and the language server now also warn when a `+` concatenation containing a `<script` tag is passed straight to `raw()`, such as `raw('<script>' + data + '</script>')`. Variables and function calls passed to `raw()` stay silent.
- cf875fc: README: describe how Stator actually runs (its own loader in `stator dev` and `stator start`, no Vite or `tsx`), document `@statorjs/stator/register` for scripts, and replace the stale `tsx server.ts` minimal app with the CLI.
- a16aec0: A `Stator.*` marker in template markup (an interpolation, a prop or a directive value) is now a located compile error, so `stator dev`, `build` and `check` all report it instead of the page throwing `ReferenceError: Stator is not defined` at render. A route is told to assign the value to a const in the frontmatter; a component using a route-only marker is told to read it in the route and pass it down as a prop.

## 3.0.1

### Patch Changes

- eaa4051: A JSON import with `with { type: 'json' }` loads under `stator dev`, `stator start` and `--import @statorjs/stator/register`. The TypeScript loaders transformed every file for a `node20` target, and esbuild drops import attributes for that target, so Node refused the module with `ERR_IMPORT_ATTRIBUTE_MISSING`. The transform now targets the Node that runs it, the only runtime its output executes on.

## 3.0.0

### Major Changes

- d68ad3f: `defineMachine` is exported from `@statorjs/stator/machine` only. `@statorjs/stator/server` re-exported it, so a machine was written against one entry or the other, and the choice looked like it said where the machine ran. It never did: both were the same function. A machine now imports `defineMachine` from the one place, whether it is registered on the server, run in a client island with `use()`, or both, and nothing in the file marks it as server or client.

  Migrating: change `import { defineMachine } from '@statorjs/stator/server'` to `import { defineMachine } from '@statorjs/stator/machine'`. An import that also takes server exports splits in two: `import { defineMachine } from '@statorjs/stator/machine'` and `import { sessionStore } from '@statorjs/stator/server'`. TypeScript reports each import left behind as a missing export. The machine types (`MachineDef`, `DefineMachineConfig`, `ActionHelpers` and the rest) are still exported from `/server`, and from `/machine`.

  `@statorjs/stator/server` is server code and an island's bundle cannot import it. A module in an island bundle that does is refused by `stator dev`, `stator check` and `stator build`, naming the module and what it imported.

- 97c5967: `stator dev` binds `127.0.0.1` unless `host` is set. It listened on every interface, so anyone on the same network could open `/@stator/inspect` and read every app machine's state. The new `--host <addr>` flag sets the bind address for `dev` and `start` (`--host 0.0.0.0` to test from a phone), and the dev banner shows a network URL only when the server is reachable on one.
- 4222c45: `stator dev` serves scoped CSS the way production does. Each route links its own stylesheet at the URL `stator build` writes it to (`/static/css/routes/index.stator.css`), holding only the components that route's imports reach, and the sheet is byte-for-byte the one the build writes. Dev used to link one `/static/components.css` with every component's CSS in the app, so a rule from a component on one route could style another route's markup in dev and not in production. `/static/components.css` is no longer served; a test or tool that fetched it should follow the page's `<link rel="stylesheet">` instead.
- 2ad3987: `POST /__events` refuses an event type the target machine's chart never handles, in any state or at machine level, with a 400 that names it. Before, such an event reached the machine and silently committed nothing, which hid typos and stale clients. An event the chart handles in a different state still reaches the machine and reports `committed: false`, since the same interaction can be valid one moment and stale the next. Server-side dispatch (`dispatchToApp`, effect completions, `subscribes`) is unchanged.
- 2ad3987: The flat `createApp` and `createDevApp` options deprecated in 2.2 are removed. Use the nested shape that `stator.config.ts` already has: `store` → `persistence.session`, `appStore` → `persistence.app`, `sessionTtlSeconds` → `sessions.ttlSeconds`, `ssePingMs` → `realtime.pingMs`, `inspector` → `dev.inspector`. Passing a removed key throws with its new home rather than being ignored. Apps configured through `stator.config.ts` are unaffected.
- 2ad3987: Stator declares `engines: { node: ">=24" }`, the current LTS. 2.x promised no Node floor for the runtime; 3.0 stands on Node's own test runner, assertion and mock APIs, and TypeScript stripping (`stator test` runs `node --test`), so the floor is now stated where package managers can check it.
- 97c5967: Each `stator` command sets `NODE_ENV` when nothing else has: `production` for `build`, `build:lib` and `start`, `development` for `dev`, and `test` for `test`. `check` leaves it unset, and a value from the shell, the platform or `.env` always wins.

  `stator start` without `NODE_ENV` used to run with development defaults: pretty logs at `info`, no persistence warnings, and a session cookie sent without `Secure`. It now runs as production, and when `NODE_ENV` is set to something else it says so at startup. A plain-HTTP deploy that relied on the old cookie sets `STATOR_SECURE_COOKIE=0`.

- 7ee7692: `stator test` runs Node's built-in test runner instead of Vitest. Tests use `node:test` and `node:assert/strict`, with `mock.fn`, `mock.method` and `mock.timers` for spies and fake timers, so an app installs nothing to test. Every `*.test.ts` and `*.spec.ts` under the app runs, each file in its own process; arguments pass through (`stator test --watch`, `stator test tests/cart.test.ts`). A file that needs browser globals puts `// @env happy-dom` on its own line and keeps happy-dom as a dev dependency; no other file sees a DOM. Wire tests boot the dev app in-process with no Vite and no `STATOR_VITE_DEV`. The preload is exported as `@statorjs/stator/test-env` for runs outside the CLI.

  Migrating: replace `import { describe, it, expect, vi } from 'vitest'` with `node:test` and `node:assert/strict` imports (`expect(a).toBe(b)` → `assert.equal(a, b)`, `toEqual` → `assert.deepStrictEqual`, `toMatchObject` → `assert.partialDeepStrictEqual`, `toThrow` → `assert.throws`, `vi.fn` → `mock.fn`, `vi.spyOn(o, 'm')` → `mock.method(o, 'm')`, fake timers → `mock.timers`), rename `beforeAll`/`afterAll` to `before`/`after`, and change a `@vitest-environment happy-dom` comment to `// @env happy-dom`. Vitest's `toEqual` ignored keys whose value is `undefined`; `deepStrictEqual` does not.

- 231c47d: One import-graph walk now feeds route CSS and route islands, in dev and the build alike. It crosses bare specifiers into Stator packages (`@statorjs/stator` itself, or a package depending on it) and follows their relative and bare imports to any depth, so a route's stylesheet holds the sibling `.css` of every library component it reaches, read by path, including components a library itself renders, such as `<Image>`. That replaces resolving `${specifier}.css` through a package's `exports` map. A library needs no `.css` entries in its exports for Stator apps; one that published CSS only through such an entry, without per-component siblings beside its compiled modules, should republish with `stator build:lib`. Packages that don't depend on Stator are never walked. Imports that appear only in comments no longer count as reached for islands either. An island reached from one package through another package's import fails the walk naming both, until the build can check the machines such an island needs.
- 97c5967: A `stator_sid` cookie is used only if it has the shape of an id the server issues (a UUID). Any other value, such as an id a client chose, is ignored and the visitor gets a fresh session. Before, any string became a session id, so a session could be fixed in advance of a sign-in that didn't rotate it. Tests that hand-craft a session cookie should take it from a response's `Set-Cookie` or use `crypto.randomUUID()`.
- 2ad3987: `@statorjs/stator/server` no longer re-exports the Toolchain tier (`MachineStore`, `SessionRuntime`, `buildHonoApp`, `discoverMachines`, `renderRoute`, `recompute`, `fanOut` and the rest of the plumbing). Those moved to `@statorjs/stator/server/runtime` in 2.12, where the import path carries the tier; the deprecated re-export from `/server` is removed. Import them from `/server/runtime`.
- 7ee7692: Vite is gone. `stator dev` has run apps natively since 2.6; now the transitional Vite dev server (`STATOR_VITE_DEV=1`), the Vite island bundler (`STATOR_ISLAND_BUNDLER`), the `@statorjs/stator/vite` plugin and the optional `vite` peer dependency are removed, and esbuild bundles client islands in dev and in `stator build` alike. `DevApp.vite` and the deprecated `createNativeDevApp` alias are removed; `createDevApp` is the native dev server.

  Migrating: remove `vite` from your dev dependencies and any `STATOR_VITE_DEV` or `STATOR_ISLAND_BUNDLER` from scripts and CI. Tests that booted the dev app in-process with `STATOR_VITE_DEV=1` run without it under `stator test`. Stator never read a `vite.config.*`, so there is nothing else to move.

### Minor Changes

- 8760b11: The production app can be stopped, and `listen()` says which port it bound.

  - **`app.close()`** on the app `createApp` returns. It does what `stator start` does on `SIGTERM`, without exiting the process: stops accepting, runs the `boot.ts` teardown, hangs up live streams, gives in-flight requests a bounded deadline, and resolves once the port is free. The signal handlers `listen()` installed are removed, and the app can `listen()` again. Until now a server started with `listen()` could only be stopped by a signal.
  - **`listen()` resolves with `{ port }`** on both `createApp` and `createDevApp`, where it resolved with nothing. `listen(0)` takes a free port from the OS, so a test that needs a real server no longer has to pick a number and hope.

- b624aa2: `stator build:lib` makes a library's islands safe to publish. Every compiled module, from `build:lib` and from `stator build`, starts with a compiled-shape contract stamp, `/* @stator contract=1 compiler=<version> */` (`COMPILED_CONTRACT` and `readContract` on `@statorjs/stator/compiler`). In each island's client entry, a default import of a server machine is replaced in place by its `{ name }`, so the machine's code never ships and the inline source map stays valid. Each client entry is then bundled for the browser as a check, and the publish fails, naming the importer, when anything reached imports a Node built-in or a server-side Stator module. `build:lib` reports the machines a library's islands dispatch to.
- a3822f2: `stator check` checks a component library. `stator check src` regenerates the declarations and virtual TSX for every `.stator` under `src`, written under the root's `.stator/` mirroring `src/`, so a library's tsconfig includes `.stator/check/**/*.tsx` and sets `rootDirs: [".", ".stator/types", ".stator/check"]` the way an app's does. The contract check walks `<dir>/routes` when it exists, `--routes <dir>` names another, and a library without routes skips it with a note. `stator build:lib` runs the same check first and compiles nothing when it fails, so a component with a type error can't be published. `checkStack` takes `{ dir, routesDir }` and `syncTypes` takes `{ dir }`.

  `stator check` now typechecks each island's compiled client module too, in apps and libraries alike, so the wiring the compiler generates for a template is held to the class: `on:click={save}` fails when `save` takes something other than the event. Errors in generated code are reported at the `.stator` line they came from, not at `.stator/check/…`. The generated wiring typechecks the way passing the method as a listener does, so a handler taking no argument or a narrower event is accepted; the compiled `.stator.client.ts` carries those type assertions, which erase to the same calls as before.

- d68ad3f: Client machines: three fixes.

  - `@statorjs/stator/client` imports without a DOM, so a `machine()` definition can be handed to `createActor` in a Node test. Constructing a `StatorElement` without a DOM throws, naming `// @env happy-dom`.
  - A `use()` handle has `state`, the current state's name, typed to the machine's state names. A context key or selector named `state` takes its place.
  - A `machine()` context that uses `on`, `select`, `name` or `events` as a key gets a type error on that key naming it, in place of "No overload matches this call" against every key.

- d68ad3f: A client-machine `read()` takes a fallback for the island's shell. The shell is server HTML and a client machine does not exist there, so `{read(cart, (c) => c.count)}` rendered empty text and `hidden={read(...)}` rendered no attribute until the island's script ran; on a cached page that was the first paint. `read(cart, (c) => c.count, props.count)` renders the third argument in the shell, as text or as the attribute's value, and the read replaces it when the island connects. The fallback is a shell expression (a literal, a prop, a fence value) and cannot read a client machine. A read without one renders as before.
- cfdff68: Apps can use islands that a component library ships. When a route reaches a library's compiled island, `stator dev` and `stator build` bundle it with the app's islands and add its script to that route. The build fails, listing every problem, when a reached library component was compiled for another contract or before stamps existed, when two islands define one custom element tag, or when a library island dispatches to a machine the app doesn't register. `stator check` runs the contract check, and `stator dev` logs the other two. A library importing another library's island is now followed instead of refused. `stator build` no longer rewrites a package's `.stator` specifier to `.stator.ts`.
- d43dda6: New `@statorjs/stator/editor` subpath, the editor contract: the types the language server reads from the project's own install, starting with `StatorMacros` (the `Stator.*` macros a frontmatter can use). `stator check` now types the macros from it, so it checks against the project's own release. `toVirtualCode` takes an `ambient` option choosing between the project's types and the frozen shape of earlier releases.
- d68ad3f: What an island's script does with a machine import decides what its bundle gets. Since 3.0.0-next.4 every module importing `defineMachine` became a `{ name }` stub in an island bundle, wherever it lived, so `cart = use(Cart)` with a `defineMachine` machine passed `stator check` and threw in the browser, and no machine with real states could run client-side. Now the bundle gets the machine's code when the script passes the import to `use()`, directly, through a `const` alias, or as what a machine factory returns (`const Menu = makeToggle('Menu')`), and the module's code when the script reads a named export or a property other than `name`. It gets the `{ name }` that `dispatch()` addresses, and none of the machine's code, when the script only dispatches to the import or reads its `name`. Nothing marks a file as client or server: one definition can be registered on the server, run in an island and tested in Node, in an app island and in a library island through `build:lib` alike, including a machine under `machines/`.

  `build:lib`'s browser-safety check accepts `@statorjs/stator/machine`, the entry a machine is defined from, in a published client entry.

  Three things now fail instead of shipping: a machine import the script uses in a way the build cannot place (handed to another function, put in an array, re-exported, reached through a barrel file), located at its line; a server-pinned machine passed to `use()`, naming what pins it (`reads machine "Prices"`), the gate the docs described and nothing enforced; and server code reached from an island's bundle. `stator dev` shows them in the overlay on save and keeps serving the last good build, `stator check` reports them without bundling, and `stator build` applies them when it bundles. `build:lib` keeps the type-only named imports of a machine import it stubs. `use()` given a stub throws a message naming the machine, and in dev the file it came from, instead of a `TypeError`.

- 26e0918: Islands get typed props and typed attrs.

  - **`Stator.props<P>()` in an island's fence** declares the props its shell takes beyond its attrs. It was a compile error. An island that declares them is closed: its props are `P` plus its `static attrs`, so a misspelled or missing prop at the use site is a type error, and the template is checked against them. An island that declares none stays open, as before.
  - **`this.attrs` is typed from `static attrs`.** `this.attrs.unitPrice` is `number | undefined`, a `Boolean` attr is `boolean`, a custom coercer gives its return type, and an undeclared attribute is a type error. It was `Record<string, unknown>`. Code that read an undeclared attribute through `this.attrs` now fails `stator check`: declare it, or read it with `this.attr(name)`. `AttrsOf` is exported from `@statorjs/stator/client`.
  - **Fence types are usable in the `<script>`.** A type alias, interface or `import type` in the fence that the script names is restated in the client module; types erase, so nothing follows them into the bundle.
  - **A fence value used in the `<script>` is a compile error** naming it. It was a `ReferenceError` in the browser.

- 61e79b3: Islands get source maps. An island's server fence and shell template map back to the `.stator` file like any server module, and its `<script>` maps line for line, with each wiring line the compiler generates (an `on:click` handler, a `read()` slot) mapped to the directive it wires. Dev island bundles chain the map and are no longer minified, so browser devtools show the island's own source and its variables under their own names, and `stator build` and `build:lib` inline it in the compiled `.stator.client.ts`. Compile errors inside an island's markup now report their position; they had none before.
- d68ad3f: An island's template is typechecked as the server shell it is, in `stator check` and in the editor. The virtual TSX held only the island's `<script>`, so the shell side of the template was never checked: a fence binding misused in it, a misspelled `use()` field, a `read()` fallback of the wrong type. The template is now emitted with the fence's bindings and the element class's members in scope. The shell's `props` are open, since an island declares only its attrs, and a callback over them (`props.rows.map((row) => …)`) is not an implicit-any error.

  A `use()` handle on a `machine()` with no selectors no longer accepts every property: `read(qty, (q) => q.nope)` is an error.

- 05efa99: Library islands read source through the TypeScript API, so an import that appears only in a comment or a string is never followed, stubbed or counted, in route CSS, route islands, the `build:lib` machine stub, the tags and machines read back from a published client entry, and dev's live-reload graph. A server machine module is defined once for `build:lib` and for the island bundler: a module importing `defineMachine` from `@statorjs/stator/server` or `@statorjs/stator/machine`, named, aliased, as `import * as S` used as `S.defineMachine`, or through a local module that re-exports it. An app island importing such a module outside `machines/` now gets the `{ name }` stub instead of the machine's code. The walk resolves a package's `exports` under the `import` condition, so an `import`-only export is reached, and probes an extensionless relative import as `.ts`, `.js`, `/index.ts` and `/index.js`. A reached package module named like compiled output in a shape `build:lib` never emits, such as `x.stator.js`, fails `stator build` and `stator check`, naming the package and the file. The browser-safety check derives the server-side subpaths from the package's own `exports`, so `@statorjs/stator/components` is now refused in a client entry. `checkStack` takes a `routesDir` option. Compiled output is unchanged.
- d68ad3f: A `routes/404.stator` (or `404.ts`) page answers 404 without setting the status. Its response used to start at 200 like any page, so a not-found page that forgot `Stator.response.status = 404` answered every unknown URL with a 200 and, when nothing else withdrew the proof, a derived `Cache-Control`. The response now starts at 404; setting `Stator.response.status` still overrides it.
- 7893959: `/__events` accepts an event only when the page it names offers it. The wire used to accept any event the target machine handled unless the machine listed it `serverOnly`, so an effect's completion or a timer's event could be posted from a browser: in the desksmith example a forged `CHARGE_OK` turned a declined card into an order.

  What a page offers is read from source: every event type sent by `machine.send({ type })` in a template or fence, or by `dispatch(Machine, { type })` in an island's script, across everything the route can render. The list is static, so an event inside an inactive `when` arm, a `defer` section or an unrendered row counts, and a late click is never refused. An event no UI sends is refused with a 403. The dev server and `createApp` read the list from source; `stator build` writes it into `stator-manifest.json` for `stator start`.

  What changes for an app:

  - A test that posts to `/__events` must name a route whose page sends that event. Posting `ADD` under the cart page when only the product page sends it is now a 403.
  - An event sent with a computed type (`{ type: kind }`) cannot be listed. The page stays open, accepting every handled event as before, and `stator check` warns with the line.
  - `events: { gate: 'warn' }` in `stator.config.ts` logs what would be refused and accepts it; `'off'` disables the check.

  The list is by event type and the same for every visitor. It is not authorization: guards still decide whether a visitor may commit an event their page offers. `serverOnly` remains, as the explicit list on top.

- 4913c40: `.stator` files get source maps. The compiler maps its server module back to the `.stator` source: frontmatter line for line, and each template expression and component call at the position it is written. The dev loader chains the map through esbuild and `stator build` inlines it in every compiled `.stator.ts` sibling, pointing back at the app's own file, so stack traces and editor breakpoints land on `.stator` lines in dev and production alike. `compile()` takes a new `sourceMap: { source }` option and returns the map. Template diagnostics after a `<script is:inline>`, and frontmatter diagnostics in a fence that opens with blank lines, now report the right position too. An island's server fence and client script are not mapped yet.

### Patch Changes

- 7893959: Fixes from the 3.0 security audit.

  - **Text with `$` inside a `defer` arm.** The arm was spliced in with a string replacement, so `` $` ``, `$'` and `$&` in rendered text were read as replacement patterns: stored text could duplicate the page's own markup, and 2 KB of it multiplied the response a thousandfold. The text is now inserted as text.
  - **Derived `Cache-Control` beside a cookie.** A response the framework marked `public` could also carry a `Set-Cookie` from middleware or a handler, which a cache that stores cookies would replay to other visitors. A response that sets a cookie is no longer marked.
  - **Raw `Response` returns.** A handler-built `Response` from an API route, a data route or the image endpoint went out without what the context had gathered: `securityHeaders()` and `cors()` headers were missing, and `rotateSession()` followed by a raw redirect never sent the new session cookie. Those headers and cookies are now merged in; the handler's own headers win.
  - **`/__events` body cap.** An event body is limited to 64 KiB, checked while it is read; a larger one is a 413. `events: { maxBytes }` in `stator.config.ts` changes the limit.
  - **The anonymous placeholder lock.** A data route that reads no session machine no longer takes a session lock, so one slow request can no longer stall every anonymous visitor's data routes. A session cookie naming a framework scope (`@anonymous`, `@app`) is ignored.
  - **`safeLocalPath`.** New export from `@statorjs/stator/server` for return-after-login redirects. The check the docs used to show, `next.startsWith('/')` without `//`, let through `/\host`, which browsers resolve to another site.

- 1c04cb2: A client-machine `read()` accepts a selector that takes no argument. `read(state, () => false, true)` compiled to a call that passed the instance to a function declaring no parameter, so `stator check` failed with "Expected 0 arguments, but got 1" at the read. The selector is still called with the instance, so the machine stays the binding's dependency.
- d68ad3f: `stator build` copies what only an island's `<script>` imports. The copy set was derived from the server module graph alone, so a top-level directory reached only from an island script was missing from `dist/` and the island bundle step failed with `Could not resolve`. The walk now follows each island's script. A package only a script imports is still left out of the artifact's dependencies: the island bundle already holds it.
- 59c71da: Passing an item read to a component, as in `<RowSeats seats={read(row, (r) => r.seats)} />`, is a compile error in `stator dev`, `stator check` and `stator build`, naming the component and the prop. It used to render the attribute as `"[object Object]"` with no live binding. A hand-written template that passes one to an island fails at render with the same advice: pass a machine read, which an island takes as a live attribute, or render the field inline in the row.
- 59c71da: A row a keyed `each()` inserts after the page rendered keeps its item reads live. When the list first rendered with no rows carrying a `read(row, …)` (an empty list, typically), rows added later rendered correctly but their item reads were never tracked, so an edit to one of them never reached the page until it was reloaded.
- 6d5ab95: Logs show a session as a short hash (`#3f9c1a0b7e2d`) instead of its id. The id is the session's credential, and several warnings and errors logged at the default production level (a dropped live connection, a lock timeout, a snapshot reset) printed it in full, so anyone with log access could resume that session. The same session always hashes the same, so a session's lines can still be followed; `@app` and `@anonymous` are shown as they are.
- 7893959: An island that only dispatches to a machine no longer ships the machine's code when the import is written in certain ways. Each of these put the whole machine module, and everything it imports, into the browser bundle of a dispatch-only island:

  - a tsconfig `paths` alias or a package `imports` entry (`import Cart from '@app/machines/cart.ts'`), which the stub rule never looked at;
  - a `.js` specifier for a `.ts` machine outside `machines/`;
  - a type imported beside the machine without the `type` keyword (`import Cart, { CartEvents } from …`), which was read as needing the module;
  - a parameter or block-scoped local with the import's name, which was read as the import.

  A literal secret in a module the machine imports went with it. The decision is now made on the file the bundler itself resolves, whatever the specifier; a named import counts only when it is read as a value; and a nested binding with an import's name is its own. A `.js` specifier for a machine in `machines/` also builds now, where it failed.

  The first two predate 3.0. The last two came with the by-use-site rule in 3.0.0-next.6.

- 6d5ab95: A URL whose path parameter holds a malformed percent-escape (`/posts/%E0%A4%A`) is a 404. It threw out of route matching, so every such request was a 500 with a stack trace in the log.
- edbff51: An app that uses an island from a package builds again under pnpm. `stator build` and `stator dev` failed with `island "<package>/…" missing from the bundle output` for any package installed as a symlink into a store, which is how pnpm installs every package.

  The walk that finds the islands a route reaches resolved a package through its `exports` map and kept the path as written, under `node_modules/<name>`. The bundler names the same file by its real path in the store, so the bundle's output was never matched back to the island. Since 3.0.0-next.4; before that the walk resolved through `require`, which returns real paths. The walk returns real paths again, and the bundler matches its entries by real path however they were given.

- ac95682: `RedisStore` and `RedisAppStore` connect on their first command instead of when they're constructed. An app's `stator.config.ts` builds its stores when it's loaded, so with `REDIS_URL` set, `stator build` (which loads the config but never uses a store) opened a Redis connection nothing closed and never exited. `close()` on a store that never connected now returns without contacting the server.
- 70f204d: Stator's TypeScript loader and the dev loader register through `module.registerHooks`, so `--import @statorjs/stator/register`, `stator test` and `stator dev` no longer print Node 26's `DEP0205` deprecation warning for `module.register`. The hooks run synchronously on the main thread; which files are transformed, the `.stator` compile and the inline source maps are unchanged. The CLI and `@statorjs/stator/register` now check for `module.registerHooks` (Node 22.15+ or 23.5+), within the `>=24` floor.
- 6d5ab95: Rotating or clearing a session (`rotateSession()`, `clearSession()`, sign-in and sign-out flows) hangs up the live connections opened under the old id. They stayed registered and kept receiving their page's app-machine updates, so a tab left open after a sign-out, or a stream held with a stolen cookie, outlived the session it was opened under. Each browser reconnects with its new cookie, and the page's guards decide afresh.
- 7893959: A middleware guard on a page now covers that page's events and live updates. `/__events` and `/__sse` name the page they act on in a header and a query parameter, so a guard written against the request path (`c.req.path.startsWith('/members')`, as the middleware guide shows) only ever saw `/__events` or `/__sse`: a caller redirected from a gated live page could still connect to its stream and receive its content and every later update, and have the page rendered for an event. Before either endpoint touches a page, the framework now asks the app's middleware whether it would admit the caller to a `GET` of that page. A redirect becomes a `navigate` directive on the event response and a refusal is passed through; the stream is refused. The app's handlers run a second time for these requests, against the page's path; an app with no handlers of its own is unaffected.
- 6d5ab95: A live connection's page-load id counts only within its own session. A request from another session naming the same id could evict that page's connection, or make it skip a diff so the update never arrived.
- b08a1cb: A server template's `on:dblclick` is delivered. The page runtime never listened for it, so the binding rendered and then did nothing.

  A server template binds `on:click`, `on:dblclick`, `on:submit`, `on:change` and `on:input`. Binding any other event is now a render error that names those five, where it used to render an attribute nothing would ever read. A client island's `on:` is unchanged and takes any DOM event.

- 6d5ab95: Three template-escaping edges are closed:

  - A URL attribute is checked whole at its closing quote, so a `javascript:` scheme split across interpolations in a hand-written `` html`<a href="${a}${b}">` `` is blanked like one written in a single value. `.stator` templates compile `href={…}` to one interpolation and were not affected.
  - `data`, `manifest` and `srcset` get the same scheme check as `href` and `src`.
  - `{...spread}` keeps only keys that are valid attribute names and drops `on*` event-handler names, so a bag built from data (a query string, stored JSON) can't write markup or an inline handler.

- 8760b11: `stator test` no longer passes `--test-force-exit`, and a dev app's `close()` shuts the server it listened on.

  With `--test-force-exit`, Node ends each test file's process the moment its tests finish, before the results still in the pipe to the runner are written. The runner counts only what arrived, so tests at the end of a file could vanish from a run with no failure: the framework's own suite reported one test too few in one run out of four. Without the flag the count is the same on every run.

  The flag was there so a test that left a server open could not hang the run. The framework's own cause of that is fixed: `DevApp.close()` left the HTTP server from `listen()`, and its open connections, running. It now closes them and runs the boot teardown. A test that leaves something else open makes the run wait; close it in `after()`, or pass `--test-force-exit` yourself.

  `CachedStore` gains `close()`, which closes the store it wraps. A cached Redis session store (`sessionStore({ cache: true })`) had no way to release its connection, which also kept a test file that built one from exiting.

- 703594d: Compiled output typechecks in the app that imports it. A route's `Stator.reads` handles carry their machine types, the same `InstanceOf` the editor uses, and a component without props accepts the empty props object its callers pass. A library's compiled pages and components then pass `stator check` in a strict consuming app. Runtime output is unchanged.
- 6d5ab95: `cors()` sends `Vary: Origin` on every response, not only when the origin matched, so a shared cache can't serve the answer it stored for one origin to another. The image endpoint accepts `w` and `h` only in their plain spelling (`400`), so `400.0`, `4e2` and `0x190` no longer each become a separate CDN cache entry for the same variant.

## 3.0.0-next.9

### Patch Changes

- 59c71da: Passing an item read to a component, as in `<RowSeats seats={read(row, (r) => r.seats)} />`, is a compile error in `stator dev`, `stator check` and `stator build`, naming the component and the prop. It used to render the attribute as `"[object Object]"` with no live binding. A hand-written template that passes one to an island fails at render with the same advice: pass a machine read, which an island takes as a live attribute, or render the field inline in the row.
- 59c71da: A row a keyed `each()` inserts after the page rendered keeps its item reads live. When the list first rendered with no rows carrying a `read(row, …)` (an empty list, typically), rows added later rendered correctly but their item reads were never tracked, so an edit to one of them never reached the page until it was reloaded.
- edbff51: An app that uses an island from a package builds again under pnpm. `stator build` and `stator dev` failed with `island "<package>/…" missing from the bundle output` for any package installed as a symlink into a store, which is how pnpm installs every package.

  The walk that finds the islands a route reaches resolved a package through its `exports` map and kept the path as written, under `node_modules/<name>`. The bundler names the same file by its real path in the store, so the bundle's output was never matched back to the island. Since 3.0.0-next.4; before that the walk resolved through `require`, which returns real paths. The walk returns real paths again, and the bundler matches its entries by real path however they were given.

- b08a1cb: A server template's `on:dblclick` is delivered. The page runtime never listened for it, so the binding rendered and then did nothing.

  A server template binds `on:click`, `on:dblclick`, `on:submit`, `on:change` and `on:input`. Binding any other event is now a render error that names those five, where it used to render an attribute nothing would ever read. A client island's `on:` is unchanged and takes any DOM event.

## 3.0.0-next.8

### Minor Changes

- 8760b11: The production app can be stopped, and `listen()` says which port it bound.

  - **`app.close()`** on the app `createApp` returns. It does what `stator start` does on `SIGTERM`, without exiting the process: stops accepting, runs the `boot.ts` teardown, hangs up live streams, gives in-flight requests a bounded deadline, and resolves once the port is free. The signal handlers `listen()` installed are removed, and the app can `listen()` again. Until now a server started with `listen()` could only be stopped by a signal.
  - **`listen()` resolves with `{ port }`** on both `createApp` and `createDevApp`, where it resolved with nothing. `listen(0)` takes a free port from the OS, so a test that needs a real server no longer has to pick a number and hope.

- 7893959: `/__events` accepts an event only when the page it names offers it. The wire used to accept any event the target machine handled unless the machine listed it `serverOnly`, so an effect's completion or a timer's event could be posted from a browser: in the desksmith example a forged `CHARGE_OK` turned a declined card into an order.

  What a page offers is read from source: every event type sent by `machine.send({ type })` in a template or fence, or by `dispatch(Machine, { type })` in an island's script, across everything the route can render. The list is static, so an event inside an inactive `when` arm, a `defer` section or an unrendered row counts, and a late click is never refused. An event no UI sends is refused with a 403. The dev server and `createApp` read the list from source; `stator build` writes it into `stator-manifest.json` for `stator start`.

  What changes for an app:

  - A test that posts to `/__events` must name a route whose page sends that event. Posting `ADD` under the cart page when only the product page sends it is now a 403.
  - An event sent with a computed type (`{ type: kind }`) cannot be listed. The page stays open, accepting every handled event as before, and `stator check` warns with the line.
  - `events: { gate: 'warn' }` in `stator.config.ts` logs what would be refused and accepts it; `'off'` disables the check.

  The list is by event type and the same for every visitor. It is not authorization: guards still decide whether a visitor may commit an event their page offers. `serverOnly` remains, as the explicit list on top.

### Patch Changes

- 7893959: Fixes from the 3.0 security audit.

  - **Text with `$` inside a `defer` arm.** The arm was spliced in with a string replacement, so `` $` ``, `$'` and `$&` in rendered text were read as replacement patterns: stored text could duplicate the page's own markup, and 2 KB of it multiplied the response a thousandfold. The text is now inserted as text.
  - **Derived `Cache-Control` beside a cookie.** A response the framework marked `public` could also carry a `Set-Cookie` from middleware or a handler, which a cache that stores cookies would replay to other visitors. A response that sets a cookie is no longer marked.
  - **Raw `Response` returns.** A handler-built `Response` from an API route, a data route or the image endpoint went out without what the context had gathered: `securityHeaders()` and `cors()` headers were missing, and `rotateSession()` followed by a raw redirect never sent the new session cookie. Those headers and cookies are now merged in; the handler's own headers win.
  - **`/__events` body cap.** An event body is limited to 64 KiB, checked while it is read; a larger one is a 413. `events: { maxBytes }` in `stator.config.ts` changes the limit.
  - **The anonymous placeholder lock.** A data route that reads no session machine no longer takes a session lock, so one slow request can no longer stall every anonymous visitor's data routes. A session cookie naming a framework scope (`@anonymous`, `@app`) is ignored.
  - **`safeLocalPath`.** New export from `@statorjs/stator/server` for return-after-login redirects. The check the docs used to show, `next.startsWith('/')` without `//`, let through `/\host`, which browsers resolve to another site.

- 7893959: An island that only dispatches to a machine no longer ships the machine's code when the import is written in certain ways. Each of these put the whole machine module, and everything it imports, into the browser bundle of a dispatch-only island:

  - a tsconfig `paths` alias or a package `imports` entry (`import Cart from '@app/machines/cart.ts'`), which the stub rule never looked at;
  - a `.js` specifier for a `.ts` machine outside `machines/`;
  - a type imported beside the machine without the `type` keyword (`import Cart, { CartEvents } from …`), which was read as needing the module;
  - a parameter or block-scoped local with the import's name, which was read as the import.

  A literal secret in a module the machine imports went with it. The decision is now made on the file the bundler itself resolves, whatever the specifier; a named import counts only when it is read as a value; and a nested binding with an import's name is its own. A `.js` specifier for a machine in `machines/` also builds now, where it failed.

  The first two predate 3.0. The last two came with the by-use-site rule in 3.0.0-next.6.

- 7893959: A middleware guard on a page now covers that page's events and live updates. `/__events` and `/__sse` name the page they act on in a header and a query parameter, so a guard written against the request path (`c.req.path.startsWith('/members')`, as the middleware guide shows) only ever saw `/__events` or `/__sse`: a caller redirected from a gated live page could still connect to its stream and receive its content and every later update, and have the page rendered for an event. Before either endpoint touches a page, the framework now asks the app's middleware whether it would admit the caller to a `GET` of that page. A redirect becomes a `navigate` directive on the event response and a refusal is passed through; the stream is refused. The app's handlers run a second time for these requests, against the page's path; an app with no handlers of its own is unaffected.
- 8760b11: `stator test` no longer passes `--test-force-exit`, and a dev app's `close()` shuts the server it listened on.

  With `--test-force-exit`, Node ends each test file's process the moment its tests finish, before the results still in the pipe to the runner are written. The runner counts only what arrived, so tests at the end of a file could vanish from a run with no failure: the framework's own suite reported one test too few in one run out of four. Without the flag the count is the same on every run.

  The flag was there so a test that left a server open could not hang the run. The framework's own cause of that is fixed: `DevApp.close()` left the HTTP server from `listen()`, and its open connections, running. It now closes them and runs the boot teardown. A test that leaves something else open makes the run wait; close it in `after()`, or pass `--test-force-exit` yourself.

  `CachedStore` gains `close()`, which closes the store it wraps. A cached Redis session store (`sessionStore({ cache: true })`) had no way to release its connection, which also kept a test file that built one from exiting.

## 3.0.0-next.7

### Patch Changes

- 1c04cb2: A client-machine `read()` accepts a selector that takes no argument. `read(state, () => false, true)` compiled to a call that passed the instance to a function declaring no parameter, so `stator check` failed with "Expected 0 arguments, but got 1" at the read. The selector is still called with the instance, so the machine stays the binding's dependency.

## 3.0.0-next.6

### Major Changes

- d68ad3f: `defineMachine` is exported from `@statorjs/stator/machine` only. `@statorjs/stator/server` re-exported it, so a machine was written against one entry or the other, and the choice looked like it said where the machine ran. It never did: both were the same function. A machine now imports `defineMachine` from the one place, whether it is registered on the server, run in a client island with `use()`, or both, and nothing in the file marks it as server or client.

  Migrating: change `import { defineMachine } from '@statorjs/stator/server'` to `import { defineMachine } from '@statorjs/stator/machine'`. An import that also takes server exports splits in two: `import { defineMachine } from '@statorjs/stator/machine'` and `import { sessionStore } from '@statorjs/stator/server'`. TypeScript reports each import left behind as a missing export. The machine types (`MachineDef`, `DefineMachineConfig`, `ActionHelpers` and the rest) are still exported from `/server`, and from `/machine`.

  `@statorjs/stator/server` is server code and an island's bundle cannot import it. A module in an island bundle that does is refused by `stator dev`, `stator check` and `stator build`, naming the module and what it imported.

### Minor Changes

- d68ad3f: Client machines: three fixes.

  - `@statorjs/stator/client` imports without a DOM, so a `machine()` definition can be handed to `createActor` in a Node test. Constructing a `StatorElement` without a DOM throws, naming `// @env happy-dom`.
  - A `use()` handle has `state`, the current state's name, typed to the machine's state names. A context key or selector named `state` takes its place.
  - A `machine()` context that uses `on`, `select`, `name` or `events` as a key gets a type error on that key naming it, in place of "No overload matches this call" against every key.

- d68ad3f: A client-machine `read()` takes a fallback for the island's shell. The shell is server HTML and a client machine does not exist there, so `{read(cart, (c) => c.count)}` rendered empty text and `hidden={read(...)}` rendered no attribute until the island's script ran; on a cached page that was the first paint. `read(cart, (c) => c.count, props.count)` renders the third argument in the shell, as text or as the attribute's value, and the read replaces it when the island connects. The fallback is a shell expression (a literal, a prop, a fence value) and cannot read a client machine. A read without one renders as before.
- d68ad3f: What an island's script does with a machine import decides what its bundle gets. Since 3.0.0-next.4 every module importing `defineMachine` became a `{ name }` stub in an island bundle, wherever it lived, so `cart = use(Cart)` with a `defineMachine` machine passed `stator check` and threw in the browser, and no machine with real states could run client-side. Now the bundle gets the machine's code when the script passes the import to `use()`, directly, through a `const` alias, or as what a machine factory returns (`const Menu = makeToggle('Menu')`), and the module's code when the script reads a named export or a property other than `name`. It gets the `{ name }` that `dispatch()` addresses, and none of the machine's code, when the script only dispatches to the import or reads its `name`. Nothing marks a file as client or server: one definition can be registered on the server, run in an island and tested in Node, in an app island and in a library island through `build:lib` alike, including a machine under `machines/`.

  `build:lib`'s browser-safety check accepts `@statorjs/stator/machine`, the entry a machine is defined from, in a published client entry.

  Three things now fail instead of shipping: a machine import the script uses in a way the build cannot place (handed to another function, put in an array, re-exported, reached through a barrel file), located at its line; a server-pinned machine passed to `use()`, naming what pins it (`reads machine "Prices"`), the gate the docs described and nothing enforced; and server code reached from an island's bundle. `stator dev` shows them in the overlay on save and keeps serving the last good build, `stator check` reports them without bundling, and `stator build` applies them when it bundles. `build:lib` keeps the type-only named imports of a machine import it stubs. `use()` given a stub throws a message naming the machine, and in dev the file it came from, instead of a `TypeError`.

- d68ad3f: An island's template is typechecked as the server shell it is, in `stator check` and in the editor. The virtual TSX held only the island's `<script>`, so the shell side of the template was never checked: a fence binding misused in it, a misspelled `use()` field, a `read()` fallback of the wrong type. The template is now emitted with the fence's bindings and the element class's members in scope. The shell's `props` are open, since an island declares only its attrs, and a callback over them (`props.rows.map((row) => …)`) is not an implicit-any error.

  A `use()` handle on a `machine()` with no selectors no longer accepts every property: `read(qty, (q) => q.nope)` is an error.

- d68ad3f: A `routes/404.stator` (or `404.ts`) page answers 404 without setting the status. Its response used to start at 200 like any page, so a not-found page that forgot `Stator.response.status = 404` answered every unknown URL with a 200 and, when nothing else withdrew the proof, a derived `Cache-Control`. The response now starts at 404; setting `Stator.response.status` still overrides it.

### Patch Changes

- d68ad3f: `stator build` copies what only an island's `<script>` imports. The copy set was derived from the server module graph alone, so a top-level directory reached only from an island script was missing from `dist/` and the island bundle step failed with `Could not resolve`. The walk now follows each island's script. A package only a script imports is still left out of the artifact's dependencies: the island bundle already holds it.

## 3.0.0-next.5

### Patch Changes

- 26e0918: A compiled island shell takes the props its declaration types. The shell was `export default function (props = {})`, whose parameter infers as `{}`, so an app importing a library island from `node_modules`, or a library whose compiled siblings sit beside its sources, failed `stator check` on every declared attr: `<RichEditor target="content" />` reported `Property 'target' does not exist on type '{}'`. The shell's parameter is now the `.stator.d.ts` props type, each `static attrs` key as its kind or a `read()` binding plus an open tail for the props the shell's markup reads, and a server component's shell is typed from the same computation, so the two can't drift. A library's tsconfig lists the generated trees first, `rootDirs: [".stator/types", ".stator/check", "."]`: `tsc` tries them in order, and with `.` first `./x.stator` resolves to the compiled `x.stator.ts` that `build:lib` writes beside it instead of the generated declaration. An app has no compiled siblings and keeps `.` first. Runtime output is unchanged.

## 3.0.0-next.4

### Minor Changes

- a3822f2: `stator check` checks a component library. `stator check src` regenerates the declarations and virtual TSX for every `.stator` under `src`, written under the root's `.stator/` mirroring `src/`, so a library's tsconfig includes `.stator/check/**/*.tsx` and sets `rootDirs: [".", ".stator/types", ".stator/check"]` the way an app's does. The contract check walks `<dir>/routes` when it exists, `--routes <dir>` names another, and a library without routes skips it with a note. `stator build:lib` runs the same check first and compiles nothing when it fails, so a component with a type error can't be published. `checkStack` takes `{ dir, routesDir }` and `syncTypes` takes `{ dir }`.

  `stator check` now typechecks each island's compiled client module too, in apps and libraries alike, so the wiring the compiler generates for a template is held to the class: `on:click={save}` fails when `save` takes something other than the event. Errors in generated code are reported at the `.stator` line they came from, not at `.stator/check/…`. The generated wiring typechecks the way passing the method as a listener does, so a handler taking no argument or a narrower event is accepted; the compiled `.stator.client.ts` carries those type assertions, which erase to the same calls as before.

- 05efa99: Library islands read source through the TypeScript API, so an import that appears only in a comment or a string is never followed, stubbed or counted, in route CSS, route islands, the `build:lib` machine stub, the tags and machines read back from a published client entry, and dev's live-reload graph. A server machine module is defined once for `build:lib` and for the island bundler: a module importing `defineMachine` from `@statorjs/stator/server` or `@statorjs/stator/machine`, named, aliased, as `import * as S` used as `S.defineMachine`, or through a local module that re-exports it. An app island importing such a module outside `machines/` now gets the `{ name }` stub instead of the machine's code. The walk resolves a package's `exports` under the `import` condition, so an `import`-only export is reached, and probes an extensionless relative import as `.ts`, `.js`, `/index.ts` and `/index.js`. A reached package module named like compiled output in a shape `build:lib` never emits, such as `x.stator.js`, fails `stator build` and `stator check`, naming the package and the file. The browser-safety check derives the server-side subpaths from the package's own `exports`, so `@statorjs/stator/components` is now refused in a client entry. `checkStack` takes a `routesDir` option. Compiled output is unchanged.

### Patch Changes

- 70f204d: Stator's TypeScript loader and the dev loader register through `module.registerHooks`, so `--import @statorjs/stator/register`, `stator test` and `stator dev` no longer print Node 26's `DEP0205` deprecation warning for `module.register`. The hooks run synchronously on the main thread; which files are transformed, the `.stator` compile and the inline source maps are unchanged. The CLI and `@statorjs/stator/register` now check for `module.registerHooks` (Node 22.15+ or 23.5+), within the `>=24` floor.

## 3.0.0-next.3

### Patch Changes

- 703594d: Compiled output typechecks in the app that imports it. A route's `Stator.reads` handles carry their machine types, the same `InstanceOf` the editor uses, and a component without props accepts the empty props object its callers pass. A library's compiled pages and components then pass `stator check` in a strict consuming app. Runtime output is unchanged.

## 3.0.0-next.2

### Major Changes

- 4222c45: `stator dev` serves scoped CSS the way production does. Each route links its own stylesheet at the URL `stator build` writes it to (`/static/css/routes/index.stator.css`), holding only the components that route's imports reach, and the sheet is byte-for-byte the one the build writes. Dev used to link one `/static/components.css` with every component's CSS in the app, so a rule from a component on one route could style another route's markup in dev and not in production. `/static/components.css` is no longer served; a test or tool that fetched it should follow the page's `<link rel="stylesheet">` instead.
- 231c47d: One import-graph walk now feeds route CSS and route islands, in dev and the build alike. It crosses bare specifiers into Stator packages (`@statorjs/stator` itself, or a package depending on it) and follows their relative and bare imports to any depth, so a route's stylesheet holds the sibling `.css` of every library component it reaches, read by path, including components a library itself renders, such as `<Image>`. That replaces resolving `${specifier}.css` through a package's `exports` map. A library needs no `.css` entries in its exports for Stator apps; one that published CSS only through such an entry, without per-component siblings beside its compiled modules, should republish with `stator build:lib`. Packages that don't depend on Stator are never walked. Imports that appear only in comments no longer count as reached for islands either. An island reached from one package through another package's import fails the walk naming both, until the build can check the machines such an island needs.

### Minor Changes

- b624aa2: `stator build:lib` makes a library's islands safe to publish. Every compiled module, from `build:lib` and from `stator build`, starts with a compiled-shape contract stamp, `/* @stator contract=1 compiler=<version> */` (`COMPILED_CONTRACT` and `readContract` on `@statorjs/stator/compiler`). In each island's client entry, a default import of a server machine is replaced in place by its `{ name }`, so the machine's code never ships and the inline source map stays valid. Each client entry is then bundled for the browser as a check, and the publish fails, naming the importer, when anything reached imports a Node built-in or a server-side Stator module. `build:lib` reports the machines a library's islands dispatch to.
- cfdff68: Apps can use islands that a component library ships. When a route reaches a library's compiled island, `stator dev` and `stator build` bundle it with the app's islands and add its script to that route. The build fails, listing every problem, when a reached library component was compiled for another contract or before stamps existed, when two islands define one custom element tag, or when a library island dispatches to a machine the app doesn't register. `stator check` runs the contract check, and `stator dev` logs the other two. A library importing another library's island is now followed instead of refused. `stator build` no longer rewrites a package's `.stator` specifier to `.stator.ts`.
- d43dda6: New `@statorjs/stator/editor` subpath, the editor contract: the types the language server reads from the project's own install, starting with `StatorMacros` (the `Stator.*` macros a frontmatter can use). `stator check` now types the macros from it, so it checks against the project's own release. `toVirtualCode` takes an `ambient` option choosing between the project's types and the frozen shape of earlier releases.
- 61e79b3: Islands get source maps. An island's server fence and shell template map back to the `.stator` file like any server module, and its `<script>` maps line for line, with each wiring line the compiler generates (an `on:click` handler, a `read()` slot) mapped to the directive it wires. Dev island bundles chain the map and are no longer minified, so browser devtools show the island's own source and its variables under their own names, and `stator build` and `build:lib` inline it in the compiled `.stator.client.ts`. Compile errors inside an island's markup now report their position; they had none before.

## 3.0.0-next.1

### Major Changes

- 2ad3987: `POST /__events` refuses an event type the target machine's chart never handles, in any state or at machine level, with a 400 that names it. Before, such an event reached the machine and silently committed nothing, which hid typos and stale clients. An event the chart handles in a different state still reaches the machine and reports `committed: false`, since the same interaction can be valid one moment and stale the next. Server-side dispatch (`dispatchToApp`, effect completions, `subscribes`) is unchanged.
- 2ad3987: The flat `createApp` and `createDevApp` options deprecated in 2.2 are removed. Use the nested shape that `stator.config.ts` already has: `store` → `persistence.session`, `appStore` → `persistence.app`, `sessionTtlSeconds` → `sessions.ttlSeconds`, `ssePingMs` → `realtime.pingMs`, `inspector` → `dev.inspector`. Passing a removed key throws with its new home rather than being ignored. Apps configured through `stator.config.ts` are unaffected.
- 2ad3987: Stator declares `engines: { node: ">=24" }`, the current LTS. 2.x promised no Node floor for the runtime; 3.0 stands on Node's own test runner, assertion and mock APIs, and TypeScript stripping (`stator test` runs `node --test`), so the floor is now stated where package managers can check it.
- 2ad3987: `@statorjs/stator/server` no longer re-exports the Toolchain tier (`MachineStore`, `SessionRuntime`, `buildHonoApp`, `discoverMachines`, `renderRoute`, `recompute`, `fanOut` and the rest of the plumbing). Those moved to `@statorjs/stator/server/runtime` in 2.12, where the import path carries the tier; the deprecated re-export from `/server` is removed. Import them from `/server/runtime`.

### Minor Changes

- 4913c40: `.stator` files get source maps. The compiler maps its server module back to the `.stator` source: frontmatter line for line, and each template expression and component call at the position it is written. The dev loader chains the map through esbuild and `stator build` inlines it in every compiled `.stator.ts` sibling, pointing back at the app's own file, so stack traces and editor breakpoints land on `.stator` lines in dev and production alike. `compile()` takes a new `sourceMap: { source }` option and returns the map. Template diagnostics after a `<script is:inline>`, and frontmatter diagnostics in a fence that opens with blank lines, now report the right position too. An island's server fence and client script are not mapped yet.

## 3.0.0-next.0

### Major Changes

- 7ee7692: `stator test` runs Node's built-in test runner instead of Vitest. Tests use `node:test` and `node:assert/strict`, with `mock.fn`, `mock.method` and `mock.timers` for spies and fake timers, so an app installs nothing to test. Every `*.test.ts` and `*.spec.ts` under the app runs, each file in its own process; arguments pass through (`stator test --watch`, `stator test tests/cart.test.ts`). A file that needs browser globals puts `// @env happy-dom` on its own line and keeps happy-dom as a dev dependency; no other file sees a DOM. Wire tests boot the dev app in-process with no Vite and no `STATOR_VITE_DEV`. The preload is exported as `@statorjs/stator/test-env` for runs outside the CLI.

  Migrating: replace `import { describe, it, expect, vi } from 'vitest'` with `node:test` and `node:assert/strict` imports (`expect(a).toBe(b)` → `assert.equal(a, b)`, `toEqual` → `assert.deepStrictEqual`, `toMatchObject` → `assert.partialDeepStrictEqual`, `toThrow` → `assert.throws`, `vi.fn` → `mock.fn`, `vi.spyOn(o, 'm')` → `mock.method(o, 'm')`, fake timers → `mock.timers`), rename `beforeAll`/`afterAll` to `before`/`after`, and change a `@vitest-environment happy-dom` comment to `// @env happy-dom`. Vitest's `toEqual` ignored keys whose value is `undefined`; `deepStrictEqual` does not.

- 7ee7692: Vite is gone. `stator dev` has run apps natively since 2.6; now the transitional Vite dev server (`STATOR_VITE_DEV=1`), the Vite island bundler (`STATOR_ISLAND_BUNDLER`), the `@statorjs/stator/vite` plugin and the optional `vite` peer dependency are removed, and esbuild bundles client islands in dev and in `stator build` alike. `DevApp.vite` and the deprecated `createNativeDevApp` alias are removed; `createDevApp` is the native dev server.

  Migrating: remove `vite` from your dev dependencies and any `STATOR_VITE_DEV` or `STATOR_ISLAND_BUNDLER` from scripts and CI. Tests that booted the dev app in-process with `STATOR_VITE_DEV=1` run without it under `stator test`. Stator never read a `vite.config.*`, so there is nothing else to move.

## 2.16.0

### Minor Changes

- d1738b3: `createApp` accepts `root`: the directory `.env.local` and `.env` are read from and the base for relative `machinesDir`/`routesDir`/`staticDir`/`middlewareFile`/`bootFile` paths. Before, the programmatic entry loaded `.env` from the process working directory while `stator dev`, `stator start` and the native dev server read it from the app root, so a `server.ts` started from another directory (a service manager's working directory, `node /app/dist/server.js` from `/`) silently ran without its `.env`. The default stays the working directory, so nothing changes for a process started in the app directory.

### Patch Changes

- d1738b3: `stator test` runs quiet: framework logging defaults to `LOG_LEVEL=silent` under the test command, so suites that deliberately exercise failure paths (guarded 403s, snapshot recovery) no longer narrate them over the runner's output. Exporting `LOG_LEVEL` restores any level for debugging a failing test.

## 2.15.1

### Patch Changes

- afce5a0: `stator build:lib` qualifies each component's scope id with the package name, so two libraries with the same file layout (`src/palette.stator` in each) no longer compile to the same `data-s-<hash>` — before, one library's scoped rules silently applied to the other's markup. A root with no named `package.json` keeps path-relative ids and the CLI says so. Scope hashes of published libraries change on their next `build:lib`; markup and stylesheet move together, nothing persisted is affected.

## 2.15.0

### Minor Changes

- f162ccc: `seed` on a session machine: where a fresh start begins, given the session's claims. A session's claims survive a snapshot reset (a deploy that changed the machine, TTL expiry, a flushed store), but a machine that keeps "signed in" as state came back at `initial` and rendered the sign-in form to a session that had already passed it. `seed: (session) => ({ state, context })` runs synchronously before the first render on every fresh start — a new session or a reset — and is never consulted when a snapshot hydrates. A seeded state is entered for real: its entry effect fires and its `after` timers arm. Declaring it on an app machine is an error. The engine's `actor.seed(partial, state?)` gains the optional state. The `with-auth` starter's AuthMachine seeds from its claims, re-reading the user row so nothing is trusted from a cookie.

### Patch Changes

- f162ccc: `stator build` no longer goes quiet about session resets. The "sessions reset on deploy for" line was computed only against a previous `dist/stator-manifest.json`, which a fresh CI checkout never has, so the report was silent exactly where it mattered and silence read as "nothing reset". The build now says `no previous manifest — cannot say which sessions this deploy resets` in that case, names the manifest it compared against otherwise, and takes `--previous <path>` (`buildApp({ previousManifest })`) so a pipeline can fetch the last deployed manifest and diff against what is actually running. A path given and not found fails the build.
- ffbb593: A Stator release no longer resets every session. The machine code hash took the package version as an input, so every release — 2.14.0 changed only the template splitter — discarded every persisted machine snapshot in every app. The input is now a hash of the engine and the actor host (the modules that build actors, hydrate and persist snapshots, and run effects and timers), measured from the installed framework's own files the same way machines are. A release that touches only the compiler, CLI, renderer, dev servers or editor tooling leaves sessions alone; one that changes the engine resets them, as before. Upgrading to this release resets sessions once, because the digest formula changed.
- ffbb593: The machine code hash now counts the packages a machine's code reaches. A bare import is resolved before it is classed: a package under `node_modules` stays external (never bundled) but its installed `name@version` is a hash input for every machine whose graph reaches it, so a chart re-exported from a package (`export * from '@acme/charts/owner'`) resets its sessions when that package is bumped — before, such a machine measured as a one-line re-export and a package bump that rewrote its guards never reset anything. A bare specifier that resolves to app code (a tsconfig `paths` alias) or a workspace-linked package is now bundled and hashed by content. Machines that reach no package keep their previous digest. `MachineHash` gains a `packages` list.

## 2.14.0

### Minor Changes

- e1ae3ba: Only top-level `<script>` and `<style>` elements are component regions now. The splitter used regexes that also matched tag text inside a `{…}` expression, a string or template literal, a comment or the frontmatter, so `` {raw(`<script type="speculationrules">${json}</script>`)} `` or a code sample like `{'Use <script>…</script>'}` was lifted out as a client component and broke the template. A lexer now reads expressions, strings, comments and nested JSX the way the TSX parse does. The language server benefits too: a frontmatter string containing `<script>` no longer leaves the editor with an empty template.

  `stator check` and the language server now warn when a string or template literal containing a `<script` tag is passed straight to `raw()`. Such a script isn't processed or bundled, and interpolated values aren't escaped for script content; use a component like `<JsonLd>` for data blocks, or a top-level `<script>` for client code. `raw(variable)` stays silent as the deliberate escape hatch. Warnings don't fail the check. New export: `compileWarnings` from `@statorjs/stator/compiler`.

## 2.13.1

### Patch Changes

- 30e1cf9: The Vite dev server (`STATOR_VITE_DEV=1`, which in-process test harnesses use) no longer watches dot directories, dependencies, build output or tests, matching the native dev server. An in-project package store such as `.pnpm-store`, which pnpm creates inside the project in CI containers, used to be watched file by file and could exhaust the host's inotify watches (`ENOSPC: System limit for number of file watchers reached`).

## 2.13.0

### Minor Changes

- b3b6d7a: `@statorjs/stator/register`, and `stator test` uses it.

  Stator ships TypeScript source and loads it with its own loader, and a package built on Stator ships JS that imports that source. Any process the `stator` CLI didn't start (a test runner, a script) handed such a package to Node, and Node won't strip types inside `node_modules`. So tests importing an installed Stator-based package failed to load.

  - **`@statorjs/stator/register`:** registers Stator's loader in any process: `NODE_OPTIONS="--import @statorjs/stator/register" npx vitest`, `node --import @statorjs/stator/register script.ts`. The `stator` bin now uses it too.
  - **`stator test`:** adds it to `NODE_OPTIONS` for the runner, keeping existing options. Stator-based packages load however deep they sit, with no detection and no Vitest config.
  - **The in-process Vite dev server** (`STATOR_VITE_DEV=1`, transitional): `ssr.noExternal` also covers the app's direct Stator-based dependencies, so they share the app's Stator instance instead of loading a second one.

## 2.12.0

### Minor Changes

- 6d6766c: `stator build:lib [dir]` compiles a component library for publishing: every `.stator` under the directory (default `src`) to its sibling `.stator.ts` and `.css`, `.stator` imports between them rewritten to the compiled siblings, and one stylesheet aggregated for the package's `./components.css` export from the directory's `index.ts` barrel — every component's CSS when there is no barrel. It is the operation the framework's own `<Image>`/`<Picture>` were already published with, now owned by the CLI so a library no longer scripts it against the internal `compiler` subpath. `compileLibrary()` on `@statorjs/stator/build` is the same operation as a function. Islands compile, but a consuming app can't discover islands from a package yet, and the command says so.
- aceff10: `stator check` now runs every `.stator` file through the real compiler before the `tsc` pass — the same call `stator dev` makes on import and the language server makes per edit — so the editor, `check` and `dev` reject the same inputs. A compile error reports as `file:line:col` with the compiler's code frame and counts in the final tally. `stator build` runs `check` first, so a template the dev server would refuse now fails the build before anything reaches `dist/`, instead of surfacing on the first request that imports it.
- 031abf8: Derived Cache-Control now sees request reads, and claims peeks are precise.

  A page or data route that reads a request header or a cookie — `request.headers.get(...)`, the cookie jar's `get`/`getSigned` — is no longer cache-marked as anonymous-identical: the read marks the response as varying per visitor and withdraws the proof. Previously a page that branched on `Accept-Language` or a marker cookie still carried `public, s-maxage`, so its first visitor's variant was cached for everyone. `request.raw.headers` stays untracked as the escape hatch, outside the proof.

  A claims read withdraws the proof only when it resolves to a value. Anonymous visitors and cookied visitors with no claims saw the same page, so it stays cacheable; only a visitor who actually has claims gets an origin render. And route pages can read claims now — `Stator.request.claims()`, the same peek the `claims()` helper gives API routes and middleware, never establishing a session — so an admin-only affordance on a public page costs the public nothing.

- 41ed2c6: The Toolchain tier of `/server` gets its own subpath, `@statorjs/stator/server/runtime`, so the import path carries the stability tier instead of a docs footnote. Everything the reference listed under "Lower-level exports" — `SessionRuntime`, `recompute`, `renderRoute`, `buildHonoApp`, `MachineStore`, the render-context internals, discovery, the dispatch context, effect scheduling, the SSE registry, the brand guards — plus the undocumented plumbing that had accumulated beside it (`runQueryRoute`, `buildInspectPayload`, `codeHashOf`, `discoverMiddleware`, `resolveImagesConfig`, …) lives there now. Through 2.x the same symbols are still re-exported from `/server`, deprecated, so nothing that imports them today stops resolving; the re-export is removed in the next major. `activeConnectionCount` is promoted to Stable on `/server`, because an app dashboard is exactly where it's useful.
- 29db995: Three things the compiler used to accept and silently get wrong are now located compile errors, each found building a real app:

  - **`child="x"` anywhere it can't be read.** The marker is only read off a direct element child of a component tag. Inside a `{…}` expression (`{cond ? <div child="top"/> : null}`), nested deeper, at the template root, or on a component tag itself, it used to fall into the default slot or become an ignored prop with no warning. The error names the shape that works: put the condition inside the slotted element.
  - **A dynamic attribute on an island's root.** `<markdown-editor data-mode={mode}>` compiled and typechecked, and the shell rendered the root without the attribute. The root is rendered from the use site's props, so a dynamic value belongs on an inner element or in `static attrs`; the error says so and points at the attribute.
  - **JSX in frontmatter.** The fence is plain TypeScript, so `return <p>…</p>` lexed as a type assertion and failed only as esbuild's `Expected ")" but found "return"` on the emitted module, while `stator check` passed it. A syntax error in the fence now reports with TypeScript's own message at its line and column, with one targeted hint for the JSX shape (markup belongs in the template; a not-found page cascades to `routes/404.stator`). The editor's model stops making such a fence look fine, so the squiggle matches.

### Patch Changes

- 5e8a84b: Data routes recognize the `.css` extension (`theme.css.ts` → `/theme.css`, served as `text/css`). A generated stylesheet — a design system's tokens, a per-tenant theme — no longer needs a raw `Response` that gives up the free ETag/304 and derived Cache-Control.

## 2.11.0

### Minor Changes

- a9c1c97: Images are part of Stator. Declaring `images: { dir }` in `stator.config.ts` mounts an image endpoint over that directory — the URL's extension picks the delivery format, widths and crop aspect ratios come from allowlists, variants cache on disk with content-hash ETags and bodyless 304s, and transformation runs through a swappable `ImageTransformer` adapter (sharp by default, lazy-loaded only when configured).

  `<Image>`, `<Picture>`, and `getImage()` ship on the `components` subpath: CLS-safe markup with required width/height sourced from write-time data (`probeImage()`), `srcset`/art-direction over the endpoint, lazy-loading defaults with a `priority` escape hatch, and crop/format handling for SVG, GIF, and EXIF-oriented photos. Encoding is tuned for small hosts out of the box (bounded concurrency, a libvips thread cap, an encode-timeout fallback to the original).

  Proven end-to-end in `examples/indie-blog` before promotion; the example migrates onto this surface in a follow-up.

- 035b68b: Component-scoped CSS is now usage-driven per route instead of one shared `components.css` concatenating every `.stator` file present in the app — a route only ships the styles of components it actually reaches, including ones reachable only inside an inactive `match`/`when`/`each` arm (still shipped, since a live update can activate that arm later with no fresh request).

  `.stator` component libraries are now a supported shape: a published package can ship compiled `.stator` components whose scoped CSS a consuming app picks up automatically, the same way its own local components' CSS is picked up — in both the production build and the dev server. `<Image>`/`<Picture>` are the first real example: they're now real `.stator` components (previously plain `.ts` functions) with a genuine scoped style of their own, and `getPicture()` joins `getImage()`/`SOURCE_TYPES` as the public, pure escape hatch for custom art-direction components.

### Patch Changes

- b7241f3: `HTMLAttributes<'button'>` and `HTMLAttributes<'input'>` now type the per-button form submission overrides: `formaction`, `formenctype`, `formmethod`, `formnovalidate` and `formtarget`. A submit button that targets a different endpoint inside one form no longer needs a spread cast.
- 9584603: Dependency refresh for 2.11: hono 4.13, @hono/node-server 1.19.17, sharp 0.35, esbuild 0.28, postcss 8.5.31. Picks up the upstream security fixes in each (hono CORS origin reflection, the libvips CVEs behind sharp, postcss source-map path traversal, node-tar via giget in create-stator).
- a58006a: `<JsonLd>` now escapes `<`, `>` and `&` in the serialized payload as JSON `<`-style escapes instead of HTML entities. Script content is raw text to the HTML parser, so the old entities reached structured-data consumers literally (`20&apos;`, `plug &amp; play`); the JSON escapes decode back to the real characters while still preventing a `</script>` breakout. Quotes are no longer rewritten (`JSON.stringify` already handles them), and U+2028/U+2029 are escaped as well.
- fb82002: Dev logging runs `pino-pretty` in-process as the logger's destination stream instead of as a pino transport worker. pino 10.4 locates a transport by sniffing its callers' script names, which a module evaluated by a Vite SSR runner (vitest 4, `ssrLoadModule`, and any app whose test setup inlines `@statorjs/stator/server`) doesn't have, so the server module failed to load with `unable to determine transport target for "pino-pretty"`. Dev-only prettifying never needed the worker.
- a58006a: A self-closing non-void element in a template (`<div />`, `<my-widget />`) now compiles to an explicitly closed element (`<div></div>`). HTML has no self-closing syntax for non-void elements, so browsers read `<div />` as an open tag and nest every following sibling inside it. Void elements (`<br />`, `<img />`, `<input />`) emit without the meaningless trailing slash (`<br>`).

## 2.11.0-next.3

### Patch Changes

- 9584603: Dependency refresh for 2.11: hono 4.13, @hono/node-server 1.19.17, sharp 0.35, esbuild 0.28, postcss 8.5.31. Picks up the upstream security fixes in each (hono CORS origin reflection, the libvips CVEs behind sharp, postcss source-map path traversal, node-tar via giget in create-stator).
- fb82002: Dev logging runs `pino-pretty` in-process as the logger's destination stream instead of as a pino transport worker. pino 10.4 locates a transport by sniffing its callers' script names, which a module evaluated by a Vite SSR runner (vitest 4, `ssrLoadModule`, and any app whose test setup inlines `@statorjs/stator/server`) doesn't have, so the server module failed to load with `unable to determine transport target for "pino-pretty"`. Dev-only prettifying never needed the worker.

## 2.11.0-next.2

### Patch Changes

- b7241f3: `HTMLAttributes<'button'>` and `HTMLAttributes<'input'>` now type the per-button form submission overrides: `formaction`, `formenctype`, `formmethod`, `formnovalidate` and `formtarget`. A submit button that targets a different endpoint inside one form no longer needs a spread cast.
- a58006a: `<JsonLd>` now escapes `<`, `>` and `&` in the serialized payload as JSON `<`-style escapes instead of HTML entities. Script content is raw text to the HTML parser, so the old entities reached structured-data consumers literally (`20&apos;`, `plug &amp; play`); the JSON escapes decode back to the real characters while still preventing a `</script>` breakout. Quotes are no longer rewritten (`JSON.stringify` already handles them), and U+2028/U+2029 are escaped as well.
- a58006a: A self-closing non-void element in a template (`<div />`, `<my-widget />`) now compiles to an explicitly closed element (`<div></div>`). HTML has no self-closing syntax for non-void elements, so browsers read `<div />` as an open tag and nest every following sibling inside it. Void elements (`<br />`, `<img />`, `<input />`) emit without the meaningless trailing slash (`<br>`).

## 2.11.0-next.1

### Minor Changes

- 035b68b: Component-scoped CSS is now usage-driven per route instead of one shared `components.css` concatenating every `.stator` file present in the app — a route only ships the styles of components it actually reaches, including ones reachable only inside an inactive `match`/`when`/`each` arm (still shipped, since a live update can activate that arm later with no fresh request).

  `.stator` component libraries are now a supported shape: a published package can ship compiled `.stator` components whose scoped CSS a consuming app picks up automatically, the same way its own local components' CSS is picked up — in both the production build and the dev server. `<Image>`/`<Picture>` are the first real example: they're now real `.stator` components (previously plain `.ts` functions) with a genuine scoped style of their own, and `getPicture()` joins `getImage()`/`SOURCE_TYPES` as the public, pure escape hatch for custom art-direction components.

## 2.11.0-next.0

### Minor Changes

- 768b4ef: Images are part of Stator. Declaring `images: { dir }` in `stator.config.ts` mounts an image endpoint over that directory — the URL's extension picks the delivery format, widths and crop aspect ratios come from allowlists, variants cache on disk with content-hash ETags and bodyless 304s, and transformation runs through a swappable `ImageTransformer` adapter (sharp by default, lazy-loaded only when configured).

  `<Image>`, `<Picture>`, and `getImage()` ship on the `components` subpath: CLS-safe markup with required width/height sourced from write-time data (`probeImage()`), `srcset`/art-direction over the endpoint, lazy-loading defaults with a `priority` escape hatch, and crop/format handling for SVG, GIF, and EXIF-oriented photos. Encoding is tuned for small hosts out of the box (bounded concurrency, a libvips thread cap, an encode-timeout fallback to the original).

  Proven end-to-end in `examples/indie-blog` before promotion; the example migrates onto this surface in a follow-up.

## 2.10.0

### Minor Changes

- be57290: `stator build` now works out what `dist/` needs from your app's module graph instead of copying every top-level directory that wasn't on a denylist.

  The old rule guessed at the shape of your project, and guessed wrong in both directions. A directory the app never imports came along for the ride — an uploads folder, a JSON cache a deploy script maintains, a folder of design notes — so runtime data got duplicated into the build artifact on every build. Meanwhile a root-level file a module genuinely opens did **not** come along, because the copy step only ever handled directories: an `import.meta.url`-relative SQLite file resolved inside `dist/`, found nothing, and SQLite created an empty database. The app booted, looked healthy, and had lost every row. Our own `with-auth` example shipped that bug.

  One pass now walks the graph from the entry points the framework itself loads — every file under `routes/` and `machines/`, plus a root-level `middleware.ts`, `boot.ts` and `stator.config.*` — and everything else is copied because it was reached. `templates/` and `lib/` land in `dist/` because your routes import them, not because of what they are called, so renaming or adding a directory needs no configuration. `static/` still comes along, since the framework serves it by path.

  - Resolution is the bundler's own, so a tsconfig `paths` alias, an extensionless specifier, an `index.ts` and an `exports` map all behave exactly as they do at runtime. A regex over import statements cannot see a path alias; this can.
  - `.stator` files are compiled during the walk, so frontmatter imports are followed like any other import — a `lib/` module reached only by a template is found.
  - Copying is per top-level directory, which is what lets a data file nothing imports ride along with its neighbours: a JSON fixture read with `readFile`, a mail template beside the module that reads it. A root-level file opened through a literal `new URL('../app.db', import.meta.url)` is copied too.
  - The build prints what it decided — `copied: …`, and `not copied: …` for directories nothing reached — because a copy set derived from code should be visible rather than inferred from what turns up in `dist/`.
  - **`build.include`** in `stator.config.ts` names anything no import graph can see, such as a directory read through a path built at runtime.
  - **An `import()` the build cannot follow now fails the build**, naming each file and line. A string literal is followed; a template literal with a fixed prefix has every match included; only a fully computed specifier is opaque, and a `dist/` built around one is missing a module that some request will reach. Make it analysable, list what it reaches in `build.include`, or set `build.untracedImports: 'warn'`.
  - `resolveCopySet` is exported from `@statorjs/stator/build` for tooling. `BuildConfig.dirs` still overrides the copy set outright.
  - `stator build` is now covered on Windows and macOS in CI, not just Linux — a new build smoke runs beside the dev-loop smoke on all three. Resolution is where platforms diverge, and the failure it guards is silent: get containment wrong and every app file looks external, so the build "succeeds" and ships a `dist/` holding nothing but `static/`.

  Upgrading: an app that relied on a directory being copied _incidentally_ — never imported, but read at runtime through a computed path — needs it in `build.include`. The build's `not copied:` line tells you which directories are candidates.

- 5b41843: The framework knows your static pages — the cacheable read path, layers 1+3.

  **Lazy sessions (layer 1).** A session is established only when something needs one: a dispatch into a session machine, a session-machine read in a route's `reads`, an SSE connect, or an explicit session op (`setClaims`, `rotateSession`, dev inspect). Anonymous GETs — pages, feeds, data routes, static, images — no longer mint a session or set a cookie, so a CDN is finally allowed to cache them and a crawler no longer parks per-hit session state (the measured cost: every cookie-less GET wrote a session; ~3.5GB per 100k crawler hits). An arriving `stator_sid` cookie resumes its session exactly as before — laziness governs creation only, and `claims()` is a peek that never establishes (middleware gates keep working on anonymous probes).

  **Derived Cache-Control (layer 3).** On GET responses the framework can PROVE anonymous-identical — every declared read app-lifecycle, no session use or claims read while handling, no hand-set headers or cookies — it emits `Cache-Control: public, s-maxage=60, stale-while-revalidate=300` (tune or disable via `caching` in `stator.config.ts`; hand-set headers always win; dev servers never emit so editing always re-renders). Pages that read session machines are never marked, structurally.

  **Migration notes.** Test suites that harvested a sid from a first GET's `Set-Cookie` must mint their own (`stator_sid=<uuid>` resumes verbatim — pre-existing semantics) or take it from a login/dispatch response. A login that establishes and rotates in one request now emits two session Set-Cookies; browsers correctly keep the last — header-parsing helpers should too.

- 54f5b01: A GET route's own 404 no longer permanently claims the path. Previously, whichever route pattern matched first owned the request outright — a stale `[slug]` returning 404 could never fall through to a lower-priority `[...rest]` catch-all that might actually serve it (`routes/media/[...path].ts` was the concrete case: a missing file always 404'd even when a more general route existed that could handle it). A GET route's 404 now cascades by default down the same priority order route discovery already sorts by, trying the next-most-specific matching route — a data route's raw `Response(404)` or a page's `Stator.response.status = 404` both cascade identically. Only once every matching candidate 404s does the request actually 404, using the last (lowest-priority) candidate's own response — so a route's own not-found body/headers still reach the client rather than a generic framework 404.

  This is a real behavior change for any app with overlapping route patterns where a 404 was previously terminal and something less specific happened to also match — worth a minor rather than a patch. No apps in this repo's own example/app suite were affected (none have a lower-priority catch-all sharing a URL space with a route that returns 404), and no opt-out primitive ("this 404 is truly final, don't cascade") ships with this — deliberately deferred until a real production app actually needs one.

  Paired with a new filename convention: `routes/404.stator`/`routes/404.ts` is sugar for a synthesized `[...name]` catch-all at that position, forced to the absolute lowest match priority — below even a real `[...name]` you write yourself at the same depth. It's the true last resort: only reached once nothing else, including your own catch-all, could serve the request. No more needing to know the bracket-rest trick to build a 404 page.

- be57290: `dist/` is now the whole deployment: copy that one directory to a server, install inside it, and start.

  Two things stopped that from being true. `stator.config.ts` was never copied into the build, and `stator start` read it from the source tree — so a deploy that shipped only `dist/` found no config at all and started on in-memory persistence without a word, silently losing every session on restart. And when the source tree _was_ present, its config imported `./lib/db.ts` while the machines imported `dist/lib/db.ts`: two live copies of one module in one process, two database connections, two caches, and two versions of the same code whenever the source had moved on since the build.

  - **Config comes from the artifact and nowhere else.** The build copies `stator.config.*` along with everything it imports, and `stator start` reads it from `dist/`. No fall back to the source tree — a fall back is what let one build behave two different ways.
  - **`stator start` serves a built directory in place** when it finds the manifest beside `routes/`, so the artifact needs no source tree around it. Point `--root` at it, or run from inside.
  - **The manifest records the config file and the version that built it.** An artifact whose recorded config is missing is a partial copy and `stator start` refuses it; one built before this record existed says to rebuild rather than guessing, because "this app has no config" and "the config didn't travel" are otherwise indistinguishable and guessing wrong downgrades persistence in silence.
  - **The build declares dependencies for the target to install.** `node_modules` is never copied — that would bake the build machine's platform into the artifact, and a traced `sharp` ships `@img/sharp-darwin-arm64` where the container needs `@img/sharp-linux-x64`. Instead: an app with its own lockfile gets `package.json` and the lockfile copied verbatim, and the build names the frozen install to run (`npm ci --omit=dev`, `pnpm install --frozen-lockfile --prod`, …) so the target installs exactly what was locked. Resolving dependencies at deploy time is how a deploy picks up a transitive nobody tested; `npm install` in production is the bug, not the fix.
  - **A workspace member gets a generated `package.json`** instead, since its lockfile lives at the monorepo root and `workspace:*` cannot be installed from a registry. Every dependency the app's code reached is pinned to the version that was actually installed — pins come from the installed tree, never from a declared range, because `npm ci` validates the lockfile against the manifest and refuses a mismatch. Direct dependencies are exact, transitives are not locked, and the build says so out loud: resolve at build time (`pnpm deploy --prod`, or build in the image) if that matters.
  - **An artifact compiled by a different framework minor is refused.** `dist/` holds output emitted by one specific compiler, and serving it against a different minor makes the runtime and the emit disagree — which surfaces as a template read complaining it was called outside a render, because two copies of the framework hold separate render state. An app whose lockfile pins an older version than the machine that built it produces exactly that, silently. A patch difference is fine and passes.

  The build prints its dependency decision, so nothing about the artifact has to be inferred from what turns up in it.

- ac10c7c: An app can no longer end up on in-memory session storage in production without saying so.

  Every startup now states the persistence posture in its notice — printed at any log level, so a deploy log never leaves it to inference:

  ```
  stator v2.10.0 · http://localhost:3000/ · 4 machines · 4 routes · sessions CachedStore
  stator v2.10.0 · http://localhost:3000/ · 4 machines · 4 routes · sessions in-memory
  ```

  In production, anything actually at risk also logs a warning: session machines on ephemeral storage, or `persist: true` app machines with no durable app store. An app with no session machines has nothing to lose here and is left alone, and nothing ever refuses to start — persistent storage is assumed to be what you want, never required.

  **`sessionStore` and `appStore`** are the new way to pick a store from the environment, and they exist because the conditional every app was writing degrades in silence:

  ```ts
  // before — correct in dev and CI, silently wrong in production
  const store = url
    ? new CachedStore(new RedisStore(url))
    : new InMemoryStore();

  // after
  persistence: {
    session: sessionStore({ redisUrl: process.env.REDIS_URL, cache: true });
  }
  ```

  Written in userland, the framework could not tell "deliberately in-memory" from "wanted Redis and the variable was empty". Written here it can, so the production warning names the variable — `REDIS_URL is empty, so session state is in memory and will not survive a restart` — instead of reporting a generic posture. A URL means Redis wherever it comes from, so pointing CI at a test Redis is just the variable being set; absent, empty and whitespace-only all mean in-memory. Passing the key is what declares the intent: `sessionStore()` with no arguments chooses in-memory deliberately and is never reported.

  `stator build` also notes when a config declares no session store at all. That check is deliberately about the _shape_ of the config and never about the value: whether a store is declared is knowable from the code, while which store a declared one resolves to depends on the production environment — which a build machine does not have, and should not. A build that errored on the store it resolved with CI's environment would fail every correctly configured deployment.

  Enforcement — failing to start when a variable is missing — is not part of this. It belongs to declared environment variables, where one mechanism covers every required value rather than just this one.

- 5b41843: The bare package name is now importable: `import { defineConfig } from '@statorjs/stator'` works in `stator.config.ts` — the root export carries exactly the config-authoring surface (`defineConfig`, `StatorConfig`, `LogLevel`), so loading a config never pulls in server-only dependencies. The `/config` subpath keeps working unchanged.

### Patch Changes

- 5b41843: Data routes recognize the `.atom` extension (`feed.atom.ts` → `/feed.atom`, served as `application/atom+xml`) — Atom feeds no longer need a raw `Response` that gives up the free ETag/304.
- a8c63ad: A half-open live connection can no longer starve the pages behind it. Every push to a live page is bounded now, and fan-out sends to every connection at once instead of one after another.

  A write to a live socket resolves and a write to a closed one rejects, but a write to a **half-open** one does neither once its buffer is full: when a remote laptop sleeps or a NAT drops the mapping, no FIN ever arrives and the socket still looks writable, so the promise simply never settles. Fan-out awaited each connection's write serially with no deadline, so one such connection stalled the loop and every connection registered after it received nothing until the kernel gave up on the socket, many minutes later, or the same page reconnected and evicted it. On the session dispatch path the same stall ran into the session lock's thirty-second backstop, so the dispatching page saw an error after every mutation while a dead connection sat ahead of it.

  - Every push now has a deadline (`STATOR_SSE_WRITE_TIMEOUT_MS`, default 5000). On a timeout the connection is dropped rather than retried. The client reconnects and gets a full resync, which is cheap by design. A write to a socket with buffer space resolves at once regardless of the peer, so the deadline fires only when the buffer has stayed full for the whole window, not on a merely slow client.
  - Fan-out sends to connections **concurrently**, so a slow or dead client no longer delays the connections behind it. Recompute stays sequential because it advances each connection's diff baseline, and all sends still complete before the dispatch returns, so the next dispatch cannot interleave with this one's writes.
  - The heartbeat goes through the same bounded path, so a wedged connection is reaped within a ping interval even when the app is idle and no dispatch would otherwise notice.
  - The dev server's rebuild broadcast is bounded the same way.

- 5b41843: `stator start` and `stator dev` now forward `logging` from `stator.config.ts` to the server (previously `logging.level` was a silent no-op under the CLI — only the `LOG_LEVEL` env var worked), and `stator dev` also forwards `secret`, so signed cookies work in dev with a config-file secret instead of requiring the `STATOR_SECRET` env var.
- f7491b9: The build's copy set no longer mistakes prose for code. A comment explaining why an app avoids `import(name)` was read as a real untraceable dynamic import and failed the build, and a comment mentioning a `new URL('./x', import.meta.url)` path invented a directory that does not exist.

  Both checks were regex scans over raw source, which cannot tell code from prose — the file's own explanation of a pattern looks exactly like the pattern. They now walk the syntax tree, where comments and string contents simply are not present. Everything real still resolves: a string-literal `import()` is followed, a template literal with a fixed prefix is glob-expanded, a genuinely computed specifier is still reported with its file and line, and a `new URL(literal, import.meta.url)` asset is still copied. A template-literal asset path (`` new URL(`./x.json`, import.meta.url) ``) is picked up too now, which the old pattern missed.

  Found by dogfooding a real app against `2.10.0-next.0`.

- 421e91e: Fix `Stator.response.headers` typing to match the real runtime value — a `Headers` instance, not `Record<string, string>`. The wrong ambient type let `Stator.response.headers['Location'] = x` typecheck cleanly while silently doing nothing at runtime (a bracket assignment on a real `Headers` object just creates a stray own JS property its internal storage never sees), while the correct fix is `.set('Location', x)`. Confirmed against a real app: this broke a shipped redirect feature with no error anywhere until something actually followed the redirect.

  Also closes two typed-attribute gaps found by the same app: `input` was missing `form=` (already present on `button`, the standard way to submit an element outside a `<form>`'s own DOM subtree), and `form` was missing `onsubmit=` (a plain native inline-handler attribute, distinct from the `on:submit={...}` Stator directive).

  In the editor: `Stator.response.headers['x'] = y` now correctly shows a red squiggle instead of looking fine; `<input form="...">` and `<form onsubmit="...">` no longer show a phantom one.

- 5b41843: `read()` and the region primitives (`each`/`when`/`match`/`defer`) are now compile errors inside `<textarea>` and `<title>`. Those elements hold raw text (RCDATA), so the live-slot wrapper or region markers rendered as literal markup — a textarea pre-filled via `read()` showed `<span data-slot="…">` to the user. The error points at the fix: interpolate a static value (a selector property access), or bind an attribute if it must be live. Attribute-position reads on the elements themselves stay legal.
- 5b41843: Data GET routes accept `revision: () => string | number` — a cheap fingerprint of everything the body depends on (one indexed `max(updated_at)` SELECT, typically). The ETag derives from it, and a matching `If-None-Match` answers a bodyless 304 **without invoking the handler**: a polling feed reader or sitemap crawler costs the fingerprint, not the render. Full responses carry the same revision ETag, and derived Cache-Control applies to the 304 path too. The revision must change whenever the body could — soft-deletes and edits that stamp `updated_at` satisfy this for free.
- a9d7875: A dispatch no longer waits on any other page's socket. Every live connection now has its own write queue with a single drain loop, and fan-out queues patches and returns: the acting user's POST response is ready as soon as the recompute is, however many viewers there are and however slow their networks.

  - Per-connection order is FIFO by construction, so back-to-back changes cannot reorder a keyed insert, remove, or move.
  - The write deadline (`STATOR_SSE_WRITE_TIMEOUT_MS`) now measures one write at the head of the queue rather than the time since it was issued, so a burst behind a slow but healthy connection no longer trips it.
  - A backlog over `STATOR_SSE_QUEUE_MAX_BYTES` (default 1 MiB, counting only what is waiting behind the write in flight) drops the connection, the same policy as a timed-out write: the client reconnects and resyncs. A single waiting item never trips it, however large.
  - When the dispatching page's own channel already has a backlog, its patches ride that queue instead of the POST response, which then carries none. Two channels to one page must not reorder a positional list op. With an empty queue, the normal case, the response delivers exactly as before.
  - The initial sync, the heartbeat, and the dev server's rebuild broadcast go through the same queue.

## 2.10.0-next.1

### Patch Changes

- a8c63ad: A half-open live connection can no longer starve the pages behind it. Every push to a live page is bounded now, and fan-out sends to every connection at once instead of one after another.

  A write to a live socket resolves and a write to a closed one rejects, but a write to a **half-open** one does neither once its buffer is full: when a remote laptop sleeps or a NAT drops the mapping, no FIN ever arrives and the socket still looks writable, so the promise simply never settles. Fan-out awaited each connection's write serially with no deadline, so one such connection stalled the loop and every connection registered after it received nothing until the kernel gave up on the socket, many minutes later, or the same page reconnected and evicted it. On the session dispatch path the same stall ran into the session lock's thirty-second backstop, so the dispatching page saw an error after every mutation while a dead connection sat ahead of it.

  - Every push now has a deadline (`STATOR_SSE_WRITE_TIMEOUT_MS`, default 5000). On a timeout the connection is dropped rather than retried. The client reconnects and gets a full resync, which is cheap by design. A write to a socket with buffer space resolves at once regardless of the peer, so the deadline fires only when the buffer has stayed full for the whole window, not on a merely slow client.
  - Fan-out sends to connections **concurrently**, so a slow or dead client no longer delays the connections behind it. Recompute stays sequential because it advances each connection's diff baseline, and all sends still complete before the dispatch returns, so the next dispatch cannot interleave with this one's writes.
  - The heartbeat goes through the same bounded path, so a wedged connection is reaped within a ping interval even when the app is idle and no dispatch would otherwise notice.
  - The dev server's rebuild broadcast is bounded the same way.

- f7491b9: The build's copy set no longer mistakes prose for code. A comment explaining why an app avoids `import(name)` was read as a real untraceable dynamic import and failed the build, and a comment mentioning a `new URL('./x', import.meta.url)` path invented a directory that does not exist.

  Both checks were regex scans over raw source, which cannot tell code from prose — the file's own explanation of a pattern looks exactly like the pattern. They now walk the syntax tree, where comments and string contents simply are not present. Everything real still resolves: a string-literal `import()` is followed, a template literal with a fixed prefix is glob-expanded, a genuinely computed specifier is still reported with its file and line, and a `new URL(literal, import.meta.url)` asset is still copied. A template-literal asset path (`` new URL(`./x.json`, import.meta.url) ``) is picked up too now, which the old pattern missed.

  Found by dogfooding a real app against `2.10.0-next.0`.

- a9d7875: A dispatch no longer waits on any other page's socket. Every live connection now has its own write queue with a single drain loop, and fan-out queues patches and returns: the acting user's POST response is ready as soon as the recompute is, however many viewers there are and however slow their networks.

  - Per-connection order is FIFO by construction, so back-to-back changes cannot reorder a keyed insert, remove, or move.
  - The write deadline (`STATOR_SSE_WRITE_TIMEOUT_MS`) now measures one write at the head of the queue rather than the time since it was issued, so a burst behind a slow but healthy connection no longer trips it.
  - A backlog over `STATOR_SSE_QUEUE_MAX_BYTES` (default 1 MiB, counting only what is waiting behind the write in flight) drops the connection, the same policy as a timed-out write: the client reconnects and resyncs. A single waiting item never trips it, however large.
  - When the dispatching page's own channel already has a backlog, its patches ride that queue instead of the POST response, which then carries none. Two channels to one page must not reorder a positional list op. With an empty queue, the normal case, the response delivers exactly as before.
  - The initial sync, the heartbeat, and the dev server's rebuild broadcast go through the same queue.

## 2.10.0-next.0

### Minor Changes

- be57290: `stator build` now works out what `dist/` needs from your app's module graph instead of copying every top-level directory that wasn't on a denylist.

  The old rule guessed at the shape of your project, and guessed wrong in both directions. A directory the app never imports came along for the ride — an uploads folder, a JSON cache a deploy script maintains, a folder of design notes — so runtime data got duplicated into the build artifact on every build. Meanwhile a root-level file a module genuinely opens did **not** come along, because the copy step only ever handled directories: an `import.meta.url`-relative SQLite file resolved inside `dist/`, found nothing, and SQLite created an empty database. The app booted, looked healthy, and had lost every row. Our own `with-auth` example shipped that bug.

  One pass now walks the graph from the entry points the framework itself loads — every file under `routes/` and `machines/`, plus a root-level `middleware.ts`, `boot.ts` and `stator.config.*` — and everything else is copied because it was reached. `templates/` and `lib/` land in `dist/` because your routes import them, not because of what they are called, so renaming or adding a directory needs no configuration. `static/` still comes along, since the framework serves it by path.

  - Resolution is the bundler's own, so a tsconfig `paths` alias, an extensionless specifier, an `index.ts` and an `exports` map all behave exactly as they do at runtime. A regex over import statements cannot see a path alias; this can.
  - `.stator` files are compiled during the walk, so frontmatter imports are followed like any other import — a `lib/` module reached only by a template is found.
  - Copying is per top-level directory, which is what lets a data file nothing imports ride along with its neighbours: a JSON fixture read with `readFile`, a mail template beside the module that reads it. A root-level file opened through a literal `new URL('../app.db', import.meta.url)` is copied too.
  - The build prints what it decided — `copied: …`, and `not copied: …` for directories nothing reached — because a copy set derived from code should be visible rather than inferred from what turns up in `dist/`.
  - **`build.include`** in `stator.config.ts` names anything no import graph can see, such as a directory read through a path built at runtime.
  - **An `import()` the build cannot follow now fails the build**, naming each file and line. A string literal is followed; a template literal with a fixed prefix has every match included; only a fully computed specifier is opaque, and a `dist/` built around one is missing a module that some request will reach. Make it analysable, list what it reaches in `build.include`, or set `build.untracedImports: 'warn'`.
  - `resolveCopySet` is exported from `@statorjs/stator/build` for tooling. `BuildConfig.dirs` still overrides the copy set outright.
  - `stator build` is now covered on Windows and macOS in CI, not just Linux — a new build smoke runs beside the dev-loop smoke on all three. Resolution is where platforms diverge, and the failure it guards is silent: get containment wrong and every app file looks external, so the build "succeeds" and ships a `dist/` holding nothing but `static/`.

  Upgrading: an app that relied on a directory being copied _incidentally_ — never imported, but read at runtime through a computed path — needs it in `build.include`. The build's `not copied:` line tells you which directories are candidates.

- be57290: `dist/` is now the whole deployment: copy that one directory to a server, install inside it, and start.

  Two things stopped that from being true. `stator.config.ts` was never copied into the build, and `stator start` read it from the source tree — so a deploy that shipped only `dist/` found no config at all and started on in-memory persistence without a word, silently losing every session on restart. And when the source tree _was_ present, its config imported `./lib/db.ts` while the machines imported `dist/lib/db.ts`: two live copies of one module in one process, two database connections, two caches, and two versions of the same code whenever the source had moved on since the build.

  - **Config comes from the artifact and nowhere else.** The build copies `stator.config.*` along with everything it imports, and `stator start` reads it from `dist/`. No fall back to the source tree — a fall back is what let one build behave two different ways.
  - **`stator start` serves a built directory in place** when it finds the manifest beside `routes/`, so the artifact needs no source tree around it. Point `--root` at it, or run from inside.
  - **The manifest records the config file and the version that built it.** An artifact whose recorded config is missing is a partial copy and `stator start` refuses it; one built before this record existed says to rebuild rather than guessing, because "this app has no config" and "the config didn't travel" are otherwise indistinguishable and guessing wrong downgrades persistence in silence.
  - **The build declares dependencies for the target to install.** `node_modules` is never copied — that would bake the build machine's platform into the artifact, and a traced `sharp` ships `@img/sharp-darwin-arm64` where the container needs `@img/sharp-linux-x64`. Instead: an app with its own lockfile gets `package.json` and the lockfile copied verbatim, and the build names the frozen install to run (`npm ci --omit=dev`, `pnpm install --frozen-lockfile --prod`, …) so the target installs exactly what was locked. Resolving dependencies at deploy time is how a deploy picks up a transitive nobody tested; `npm install` in production is the bug, not the fix.
  - **A workspace member gets a generated `package.json`** instead, since its lockfile lives at the monorepo root and `workspace:*` cannot be installed from a registry. Every dependency the app's code reached is pinned to the version that was actually installed — pins come from the installed tree, never from a declared range, because `npm ci` validates the lockfile against the manifest and refuses a mismatch. Direct dependencies are exact, transitives are not locked, and the build says so out loud: resolve at build time (`pnpm deploy --prod`, or build in the image) if that matters.
  - **An artifact compiled by a different framework minor is refused.** `dist/` holds output emitted by one specific compiler, and serving it against a different minor makes the runtime and the emit disagree — which surfaces as a template read complaining it was called outside a render, because two copies of the framework hold separate render state. An app whose lockfile pins an older version than the machine that built it produces exactly that, silently. A patch difference is fine and passes.

  The build prints its dependency decision, so nothing about the artifact has to be inferred from what turns up in it.

- ac10c7c: An app can no longer end up on in-memory session storage in production without saying so.

  Every startup now states the persistence posture in its notice — printed at any log level, so a deploy log never leaves it to inference:

  ```
  stator v2.10.0 · http://localhost:3000/ · 4 machines · 4 routes · sessions CachedStore
  stator v2.10.0 · http://localhost:3000/ · 4 machines · 4 routes · sessions in-memory
  ```

  In production, anything actually at risk also logs a warning: session machines on ephemeral storage, or `persist: true` app machines with no durable app store. An app with no session machines has nothing to lose here and is left alone, and nothing ever refuses to start — persistent storage is assumed to be what you want, never required.

  **`sessionStore` and `appStore`** are the new way to pick a store from the environment, and they exist because the conditional every app was writing degrades in silence:

  ```ts
  // before — correct in dev and CI, silently wrong in production
  const store = url
    ? new CachedStore(new RedisStore(url))
    : new InMemoryStore();

  // after
  persistence: {
    session: sessionStore({ redisUrl: process.env.REDIS_URL, cache: true });
  }
  ```

  Written in userland, the framework could not tell "deliberately in-memory" from "wanted Redis and the variable was empty". Written here it can, so the production warning names the variable — `REDIS_URL is empty, so session state is in memory and will not survive a restart` — instead of reporting a generic posture. A URL means Redis wherever it comes from, so pointing CI at a test Redis is just the variable being set; absent, empty and whitespace-only all mean in-memory. Passing the key is what declares the intent: `sessionStore()` with no arguments chooses in-memory deliberately and is never reported.

  `stator build` also notes when a config declares no session store at all. That check is deliberately about the _shape_ of the config and never about the value: whether a store is declared is knowable from the code, while which store a declared one resolves to depends on the production environment — which a build machine does not have, and should not. A build that errored on the store it resolved with CI's environment would fail every correctly configured deployment.

  Enforcement — failing to start when a variable is missing — is not part of this. It belongs to declared environment variables, where one mechanism covers every required value rather than just this one.

## 2.9.1

### Patch Changes

- af0a1bf: Stopping a server with a live page open no longer hangs. `SIGTERM` now exits in milliseconds instead of stalling until the platform gives up and kills the process.

  `server.close()` stops accepting new connections and then waits for every existing one to end — which never happens for a live route, because an SSE response is a single request that lasts as long as the page is open. Waiting on it meant a `systemctl stop` or a container rollover sat there until the kill grace expired (systemd's default is 90 seconds) and the process died by signal, reported as a failed stop. In dev it meant Ctrl+C did nothing until you pressed it twice.

  Live connections are hung up rather than waited for, which is what every graceful-shutdown implementation converges on — Go's `http.Server.Shutdown` says outright that the caller must close long-lived connections itself. Dropping a live channel is cheap by design: the browser reconnects and re-syncs from the server's baseline, or reloads if it comes back to a newer build.

  - The drain, in order: stop accepting, run the `boot.ts` teardown, hang up every live connection, then wait for in-flight requests. Teardown used to run _before_ the server stopped accepting, so a request could arrive after its sources were unsubscribed.
  - **`STATOR_SHUTDOWN_TIMEOUT_MS`** bounds the wait for real request work, default `5000`. When it expires the remaining sockets are destroyed and the process exits anyway, warning with the deadline it passed. A wedged teardown can no longer hold the process either — it is inside the deadline, and one that throws is logged instead of aborting the drain.
  - Idle keep-alive sockets are reaped on a tick while the drain waits, not once up front. A hung-up stream's socket becomes idle a moment _after_ the stream ends, and until something closes it, `close()` stays pending for as long as the client's own keep-alive timeout — four extra seconds in practice.
  - A second signal still exits immediately, and a signal still exits `0`.

## 2.9.0

### Minor Changes

- 26221e3: Live pages now give their SSE connection back when nobody is watching, so open tabs stop exhausting the browser's per-origin connection budget.

  A browser never reclaims an idle tab's sockets on its own, and the HTTP/1.1 pool (6 per origin in Chrome) is shared across every tab in the profile — so background tabs spend the budget of the tab you're actually using, and enough of them block _every_ request to the origin, not just the live ones. Dev was worse than production: each page held two event-streams, one for the live channel and one for the reload client, wedging a dev session at three tabs.

  - A live page releases its channel 30 seconds after its tab is hidden, immediately on `pagehide` (bfcache included) and on `freeze`, and reconnects on visibility, `pageshow`, and `resume`. Reconnect is a full resync, and nothing durable rides the connection — session state is in the store, `after` timers and in-flight effects are process-wide — so a release costs a re-render on return and nothing else.
  - `data-stator-connection` gains a fourth value, `idle`, for a deliberate release. Offline banners keyed to `disconnected`/`stale` keep working unchanged, and don't fire on tab switches.
  - New `stator:live-message` window event carrying each raw wire envelope, for inspectors and devtools.
  - `stator dev` no longer opens a second event-stream on a live page — the rebuild and build-error signals ride the live channel, halving connections per dev tab. Pages without a live channel keep `/__stator_dev`.
  - The dev build id is now per build rather than per process, so a page that reconnects after missing a rebuild is told to reload instead of resyncing onto a stale slot map.
  - The connection registry evicts a superseded connection from the same page-load, and re-initializing the client's live channel replaces the previous one instead of stacking a second `EventSource` and watchdog beside it.
  - **Fixed a server-side leak that predates the rest of this work:** a client that disconnected during the connect-time render — after the connection was registered, but before the handler subscribed to the abort — was never unregistered, holding its `SessionRuntime` and a slice of every fan-out for the life of the process. Hono fires a stream's abort subscribers exactly once, at abort time, so the late subscription simply never ran. A page that opened the channel and immediately navigated away hit this every time, not occasionally.

  Served directly over HTTP/1.1 the ~6-per-origin ceiling still applies; behind a TLS-terminating proxy the browser hop is HTTP/2 and streams multiplex over one connection.

### Patch Changes

- 37164a6: Per-element JSX types learn the attributes real forms and images need: `enctype` on `form`, `accept`/`multiple` on `input`, and `srcset`/`sizes`/`decoding`/`fetchpriority` on `img`. Found the same way `<time datetime>` was — the first app to build an upload form and photo markup hit each as a compile error.

## 2.8.0

### Minor Changes

- 84b46b1: The serving layer learns to cache. `/static/*` responses now carry caching headers: the framework's hashed-output namespace `/static/assets/*` (island bundles, emitted URL assets) is served `public, max-age=31536000, immutable` — content-addressed names make a year of caching correct by construction — while every other static file gets an `ETag` (size + mtime) and `Last-Modified` with `public, max-age=0, must-revalidate`, so repeat requests answer with a bodyless 304 instead of the full file. Previously static responses carried no caching headers at all and every request paid for the full body. The dev servers are unchanged — they keep serving `no-cache` so edits always show.

  Riding along: `image/avif`, `font/ttf`, and `font/otf` join the static content-type table (they previously fell through to `application/octet-stream`), and catch-all route params — `routes/media/[...path].ts` matching zero or more segments with the raw remainder in `params.path` — are now documented and integration-tested. They have worked since route discovery shipped; the docs never said so.

### Patch Changes

- 1891999: The island-bundling seam gains its second implementation: `STATOR_ISLAND_BUNDLER=esbuild` bundles islands through esbuild with code splitting instead of Vite. Experimental and off by default — the Vite implementation remains the default and nothing changes without the variable set. On the framework's own multi-island example the esbuild output dedupes the client runtime into one shared chunk and comes out smaller than the Vite output; the measurements live in the toolchain spec's Spike 1 results.

## 2.7.0

### Minor Changes

- 774d51c: The dev inspector now inspects machines, not just wire traffic. The toolbar gets a **Machines** tab in a master-detail layout: a nav listing every machine with its live state inline — your session's machines first, then app-lifecycle machines under a "process-global" heading, then the route table with each route's `reads` — and a detail pane with the selected machine's context and the events its current state accepts (server-only and guarded ones marked). When a persisted snapshot was written by different machine code, a `stale` chip shows the session will start fresh on its next request — the snapshot hydration policy made visible instead of inferred from logs. The drawer's top edge is now draggable, and its height, open state, active tab, and selected machine all persist across the dev loop's reloads. The tab is a navigable graph, not two lists: a route's `reads` chips jump to that machine's detail, a machine's detail names the machines it reads and the routes that read it ("read by"), and static GET routes render as real links — click `/cart` in the toolbar and you're on `/cart`.

  Behind the tab are two additive pieces of public surface. `describeMachine(def)` (exported via `@statorjs/stator/machine`) serializes a machine def to plain JSON-able data — states, per-event transition candidates (`to`/guard/action/emits/effect), entry effects and `after` timers, machine-level fallbacks, `serverOnly`, emits, selectors, reads, subscribes — with closures reported as presence, never bodies. And `GET /@stator/inspect` serves the catalog plus snapshots, scoped to the caller's own session cookie by construction.

  The endpoint is served by the dev servers only. Production never registers it — including when a site opts into the wire toolbar with `dev.inspector: true` — because machine context is working state and may hold anything; the tab degrades to a notice there. The endpoint is read-only: no actors are instantiated, no session lock is taken, nothing dispatches. A session machine you've never touched reads as `null` and the tab shows the def's initial context, dimmed — truthfully "what a fresh instance would start from," not fake state.

## 2.6.0

### Minor Changes

- f1f8482: `meta.session` on effects. For session machines, every effect — entry and transition — now receives the session it runs for: `meta.session.id` and `meta.session.claims<T>()`, the same app-defined claims middleware reads with `stator(c).claims()`. It is what lets an entry effect reload a durable fact by identity on a fresh start, after TTL expiry, or after a snapshot reset — `loadCart(meta.session.claims<Me>().userId)` — with no client round trip. App machines have no session and client islands run no host, so `meta.session` is `undefined` there. The engine stays session-unaware: `EffectInvocation.run(signal, session?)` merges whatever the host passes.
- f1f8482: `stator dev` now runs your app natively — the same way production runs it. The dev server no longer embeds Vite: `.stator` files compile on import in Node's module loader, your app runs from its **source tree** (so `import.meta.url`-relative paths — a SQLite file, a data dir — mean the same thing in dev as in prod), and islands bundle behind the same seam the production build uses, served from memory on the production URLs with the production `<head>` shape. The dev/prod divergence class this closes is structural: there is no second module graph for a file to load twice into, no transform that runs in dev and vanishes in prod.

  The loop got faster and more precise with it. An edit re-evaluates exactly the changed modules and their importers — a `lib/db.ts` that opens a connection at top level runs once per session, not once per edit — and a failed rebuild keeps the last good build serving while the compile error (code frame included) shows in an overlay. Live reload arrives over a small SSE channel instead of Vite's HMR socket.

  Fixed alongside: both dev servers recreated the default in-memory session store on every machine-touching rebuild, silently resetting **all** sessions even when no machine's code changed. The store now lives as long as the dev process, so the snapshot hydration policy does what it promises in dev: only the machines whose code actually changed start fresh, everything else carries over — cart contents and all.

  Transitional surface: `STATOR_VITE_DEV=1` keeps the previous Vite-embedded dev server for one minor as an escape hatch (if something forces you onto it, please open an issue). `DevApp.vite` is deprecated — `undefined` on the native server with a one-time warning, removed in the next major. App code, config, and the CLI surface are unchanged.

- f1f8482: Sessions never outlive the code that made them. Every persisted machine snapshot is now stamped with a hash of the machine's code — the machine file plus every module it reaches, tree-shaken — and hydration discards a snapshot whose hash no longer matches the running machine, starting that machine fresh (logged once per machine, then at 10, 100, …). A renamed state can no longer strand a session in a state the chart doesn't have, and a session can no longer keep running under guards it wasn't created under. The rule is identical in development and production and for every Store.

  **This release resets all persisted machine state once**, because existing snapshots carry no hash. From here on, a machine's sessions reset only when that machine's code changes, and `stator build` prints which machines each deploy resets (`machine code changed — sessions reset on deploy for: …`). Machine state is working state with a TTL, not persistence: anything whose loss would be an incident belongs in your own store, written by an effect and reloaded by an entry effect — see the persistence guide.

  Mechanics: `stator build` hashes every machine in one esbuild pass and fails the build if a machine's closure can't be bundled (so an import problem surfaces in CI, not at a production boot); the hashes ship in `stator-manifest.json` and `stator start` consumes them. `createApp` accepts `machineHashes` (`loadProductionHead(dist).machines`); without it, machines are hashed live at boot, as the dev servers do. `Snapshot` gains optional `format` and `code` fields; `BuildResult` gains `machines`, `machineHashMs`, `resetMachines`. `persist: true` app machines follow the same rule: they survive restarts while their code is unchanged.

### Patch Changes

- ff3067d: Stack traces and island debugging now resolve to source. The `stator` CLI opts the process into Node's sourcemap application (the runtime equivalent of `--enable-source-maps`) — the inline maps the loader pipeline already emitted now actually reach server stack traces, in `stator dev` and `stator start` alike. TS frames resolve exactly; a `.stator` frame resolves to the compiled server module (right file, generated lines). And the dev server bundles islands with inline sourcemaps, so browser devtools show your island source instead of bundled output — production bundles still ship unmapped (`sourcemap` is a dev-only option on the `bundleIslands` seam).

## 2.5.1

### Patch Changes

- 9f5b9fe: Fix a dev/prod divergence: the dev server no longer reads a user `vite.config.*`. Production (`stator build`) already ignored it (`configFile: false`), so a Vite plugin configured there would run under `stator dev` and then silently vanish from the build — an app that "worked" in dev but shipped broken. `stator dev` now sets `configFile: false` too, matching production; Stator's own plugins are unaffected (they're applied inline). Nothing in the framework, examples, or docs relied on the config being read.

## 2.5.0

### Minor Changes

- fe14c65: `boot.ts` — run code once when the server starts. A root-level `boot.ts` (auto-discovered like `middleware.ts`) is the home for a long-lived inbound source: query config at startup, then start a poll or subscription that feeds events into the app-machine graph.

  ```ts
  // boot.ts
  import { defineBoot } from "@statorjs/stator/server";
  import FleetMachine from "./machines/fleet.ts";

  export default defineBoot(async ({ dispatchToApp }) => {
    const timer = setInterval(
      async () =>
        dispatchToApp(FleetMachine, { type: "TICK", data: await poll() }),
      30_000
    );
    return () => clearInterval(timer); // teardown, composed into graceful shutdown
  });
  ```

  - Runs **once per process** when the app starts listening (a dev restart re-runs it; an in-process rebuild does not; tests that only `app.fetch` never trigger it).
  - **`BootContext` is deliberately narrow** — `dispatchToApp` (feed the app-machine graph) and a read-only `config`. Not the raw app: no `listen`/`fetch`/`hono`/store, because boot is a _source_, not a controller. Env stays ambient (`process.env` is loaded before boot runs).
  - Return a **teardown** to clean up on shutdown (clear a timer, unsubscribe a source).

  Cadence _policy_ belongs in the machine (a guard can debounce a `TICK` by state — unit-testable with `createActor`), not in the boot closure.

- 1a55a96: Deploy-aware reload — a live page from a stale build reloads itself. The server now stamps a build identifier into every live page (`<meta name="stator-build">`) — per-boot in dev, per-build in production (written to the build manifest). The client echoes it on the `/__sse` connection, and if the server is now serving a different build, it tells the page to hard-reload instead of resyncing onto a slot map that may no longer match.

  This closes two gaps:

  - **Dev:** a `tsx`-side server restart previously fired no browser reload, so a changed DOM↔slot-ID contract could silently break patches. Now the restart is a new build-id → the client reloads on reconnect.
  - **Prod:** after a deploy, still-open pages reconnect to the new build and reload, rather than applying patches against the old layout.

  Per-build (not per-boot) in production, so a crash-restart of the _same_ build doesn't reload everyone — only an actual deploy does. Fully graceful: an app with no build-id (a build predating this, or a hand-written server that doesn't set one) simply keeps today's resync-never-reload behavior.

### Patch Changes

- 1a55a96: Fix: `stator start` now passes the config `secret` through to the running app. Previously the production server only picked up the signing secret from `STATOR_SECRET` in the environment — a `secret` set in `stator.config.ts` was silently dropped in production (it worked in dev via `createDevApp`). Signed cookies configured with an explicit `secret` now work under `stator start` too.

## 2.4.0

### Minor Changes

- ae602ac: `.env` file loading. Stator now loads `.env` files into `process.env` at startup, so server config and secrets (a store URL, an auth provider secret, `LOG_LEVEL`, `PORT`) have a uniform home across dev and prod — no more relying on the shell to export them, and no `import.meta.env` (which is Vite-transform-time and absent in production).

  Precedence, highest first: **real shell env → `.env.local` → `.env`**. Commit `.env` for defaults; keep machine-local secrets in `.env.local` (gitignored). A real environment variable always wins, so production secrets injected by the host are never shadowed by a stray file.

  Loaded by `createApp`/`createDevApp` (covering a hand-written `server.ts`) and by the `stator` CLI _before_ it imports `stator.config.ts` (so your config file can read `process.env.*`). Uses Node's native `process.loadEnvFile` — no new dependency. Absent files are skipped.

  Scaffold templates now gitignore `.env.local` / `.env*.local`.

- cef2bd1: Signed cookies — the sealed short-lived-state primitive. The cookie jar (`stator(c).cookies` / `ctx.cookies`) gains `setSigned`/`getSigned`, adding a tamper-evident signature over a cookie value using an app secret:

  ```ts
  await cookies.setSigned("oauth_state", state, {
    httpOnly: true,
    maxAge: 600,
  });
  const state = await cookies.getSigned("oauth_state"); // string | undefined
  ```

  This is the substrate for auth flows that hand short-lived state to the browser and must trust it on the way back without server-side storage: the OAuth `state`/PKCE handshake, a magic-link token, a WebAuthn challenge.

  - **Secret:** new top-level `secret` in config, falling back to `process.env.STATOR_SECRET` (loadable via `.env`). Use a long random string, kept out of source.
  - **`getSigned` returns `undefined`** for a missing _or_ invalid signature — a tampered value, or one signed with a since-rotated secret, is never trusted (no `false` to handle, no leak of the distinction).
  - **No secret configured → a clear throw** at call time (not a silent weak signature).
  - Signing is tamper-_evidence_, not encryption — the value stays client-readable, so seal a nonce, not a secret. Server-stored state keyed by an opaque cookie id remains the env-free alternative.

  Continues the 2.3 session-identity thread (auth primitives, part 2). Bundles into 2.4.0 with `.env` loading.

## 2.3.0

### Minor Changes

- e216ab1: Cross-site (CSRF) write protection is now composable and config-tunable. The guard Stator already applied — `Sec-Fetch-Site`/`Origin` on state-changing requests — is exported as `crossSiteGuard()` and applied ahead of route matching, so a cross-site write to an unknown path returns 403 rather than revealing the route with a 404. Two config knobs, both data (no behavior toggles):

  - `trustedOrigins` — origins allowed to make cross-site writes despite the guard, exact (`https://app.example.com`) or wildcard-subdomain (`https://*.example.com`). Matching is boundary-safe: `https://*.example.com` matches `app.example.com` and `a.b.example.com`, never `example.com.evil.com` or the apex.
  - `sessions.cookie.sameSite: 'Strict'` — the controlled posture. Sets the session cookie `SameSite=Strict` (withheld from every cross-site request) and flips the guard to allowlist-only for same-site writes too, so `trustedOrigins` becomes the whole gate.

  Non-breaking: with no config the behavior is exactly as before (same-origin/same-site allowed, cross-site blocked).

- 4a060b8: HTTP middleware and a security-primitive toolkit. Add a `middleware.ts` at your app root — `export default defineMiddleware([...])` — for cross-cutting request logic (auth guards, CORS, headers). The framework's security defaults run first, then your handlers, then the route, so a guard here can't be missed by a route added later; with no `middleware.ts` the defaults still apply (safe by default). `dangerouslyDefineMiddleware([...])` opts out of the defaults — a deliberate, greppable _code_ act, never a config flag, and it skips only the security defaults, never framework plumbing.

  New exported middleware primitives:

  - `cors()` — cross-origin _read_ policy (distinct from `trustedOrigins`, which governs cross-site _writes_); reflects an allowed `Origin` for credentialed reads and answers preflight. `cors.origins` defaults to `trustedOrigins`.
  - `securityHeaders()` — opt-in baseline headers (`nosniff` always; frame/referrer with safe defaults; HSTS/CSP opt-in).
  - `crossSiteGuard()` — the default write guard, exported so a `dangerously…` app can re-add it.

  Middleware read resolved config off the request via `stator(c)`. New config data: `origin` (canonical URL), `host` (bind address), and `cors`. `createApp`/`createDevApp` also expose the raw Hono app as `.hono` for break-glass extension.

- 1a3daa1: `serverOnly` event declaration — seal the events no client should ever send. A machine can now list event types that are server-generated only (effect completions like `CHARGE_APPROVED`, `after:` timers, cross-machine internals):

  ```ts
  defineMachine({
    name: "CartMachine",
    events: {} as Events,
    serverOnly: ["CHARGE_APPROVED", "CHARGE_DECLINED"],
    // ...
  });
  ```

  A client `POST /__events` of a server-only event is rejected with **403** at the wire boundary, before dispatch — closing the forged-completion hazard (a `CHARGE_APPROVED` that fakes a settled charge). The list is typechecked against the machine's event union, so a name that isn't a real event is a compile error.

  The completion still reaches the machine normally: an effect returning `{ type: 'CHARGE_APPROVED' }` re-enters through the internal dispatch path, which never touches `/__events`. The gate blocks only the forgeable client wire path.

  Enforced in **dev and prod alike** — the declaration is explicit, so there's no false-positive risk and no dev/prod divergence (a UI that accidentally dispatches a server-only event fails the same 403 locally). This is a coarse origin gate ("could a client ever send this"), not per-user authorization — machine guards still own that.

  The reference storefront's cart uses it on its charge completions; the new [Server-only events](https://stator.dev/recipes/server-only-events/) recipe walks the pattern (including the nonce-guard for completions that cross a trust boundary inside the server).

- 481220b: Session identity primitives — the machine-unaware layer a third-party auth toolkit builds on. Stator ships the primitives, not an auth system: what a claim contains and whether it's still valid stays the app's job.

  - **Session claims** — opaque per-session identity/data, readable from middleware (which runs upstream of the machine pipeline and cannot read a machine). `stator(c).claims()/setClaims()/clearClaims()` in middleware; the same three on the API-route handler `ctx`. Claims persist per session at a reserved `__claims` key; machine names may no longer start with the reserved `__` prefix. This is the projection a coarse edge-admission check needs — a redirect at the door — while your machines stay the source of truth.
  - **Session lifecycle ops** — `rotateSession()` (fixation defense on privilege change: state moves to a fresh id) and `clearSession()` (delete the session, browser goes anonymous). Immediate in middleware (`await stator(c).rotateSession()`), deferred on the handler `ctx` (applied after the handler returns, so state persists before the id changes). Claims set the same request follow the rotation to the new id.
  - **Cookie jar** — `stator(c).cookies` and handler `ctx.cookies`: `get`/`set`/`delete` over app-owned cookies (a login `returnTo`, a consent flag), distinct from the framework-managed session cookie. Thin over the platform; `get` reads the inbound request cookie.

  The session is now established once per request and shared across middleware and handlers (one `sid`, one claims snapshot) — closing a latent double-issue on a request's first sight. A no-JS form POST that rotates the session or sets a cookie no longer drops the `Set-Cookie` on the empty-directive 204 path.

  Non-breaking: apps that set no claims and touch no session ops are unaffected. The `with-auth` example gains a layered demonstration — coarse admission in middleware off the claims projection, fine-grained authorization still in the machine chart and in-route guards.

## 2.2.0

### Minor Changes

- 7fe66d7: Log-level control and a quieter production default. `createApp` (the production entry) now defaults to `warn` — errors and warnings only — while the dev server stays at `info`; the per-request HTTP lines and per-connection SSE lines that used to log at `info` are now `debug`, so a production server no longer narrates every request and connection. The one-line startup notice (`stator vX · http://localhost:PORT/ · N machines · N routes`) now prints independent of the log level, so a quiet `warn` server still confirms it booted. Set the level in `stator.config.ts` via `logging.level` (`'silent' | 'error' | 'warn' | 'info' | 'debug' | …`), or override anywhere with the `LOG_LEVEL` env (precedence: `LOG_LEVEL` > `logging.level` > default).
- 0259433: A `stator` CLI and a first-class `stator.config.ts`. The CLI (`stator dev/build/start/check/test`) replaces the hand-written `server.ts`/`build.ts`/`start.ts` an app used to wire itself; `stator build` now runs `stator check` first — a full server-stack typecheck, not just islands — so a broken server import fails the build instead of shipping silently. `defineConfig` in `stator.config.ts` carries what those entry files held, grouped by concern: `persistence` (the session and app stores), `sessions` (TTL), `realtime` (SSE heartbeat), `dev` (inspector), and `port` — every field optional, in-memory and port 3000 by default. Non-breaking: `createApp`/`createDevApp` still accept the previous flat options (`store`, `appStore`, `sessionTtlSeconds`, `ssePingMs`, `inspector`), now `@deprecated` in favor of the nested shape and slated for removal in a future major.

## 2.1.0

### Minor Changes

- 424ea40: Island files may now carry a frontmatter fence. It runs server-side, per shell render — exactly a server component's contract — and its bindings are in scope for the template; the `<script>` never sees it, in either direction. Fences are for server work the island owns (imports, computed constants, queries); per-use data stays props. `Stator.*` markers are rejected in island fences with located errors, and a fence binding sharing a name with a `use()` field is a located error rather than a precedence rule.

## 2.0.2

### Patch Changes

- a568762: An island file's frontmatter was silently discarded — the shell either crashed at first render with a dangling identifier (fence bindings referenced in the template) or carried a fence that never executed. It is now a located compile error explaining the model: an island's shell renders from props, so server work belongs in the route or component that renders the island.

## 2.0.1

### Patch Changes

- cd06c4e: `defineMachine`'s state union is inferred from the `states` map's keys alone — every interior `S` position (`to:` targets, the machine-level `on:` map) is now `NoInfer`. Previously `to:` string literals were competing inference candidates, so whenever the transition graph didn't happen to target every state the union silently collapsed to the covered subset: valid definitions failed to typecheck (`initial` rejected, selector maps degraded to their default) as soon as duplicated per-state handlers moved to machine-level `on:`. Surfaced by the store's cart machine; regression-pinned in the machine-level `on:` tests.
- cd06c4e: `<time datetime={…}>` typechecks — the per-element attribute set was missing `time`'s `datetime`, so microformats `dt-published` markup was a compile error.

## 2.0.0

### Major Changes

- 7adbfa8: `bind:` and the engine's `@set` event are removed. Display is `read()`, everywhere — `{read(m, (s) => s.value)}` in text position, `attr={read(m, …)}` in attribute position, on server and client machines alike — and every state change is a declared, typed event through `on:`. The directive surface is now `on:` (events in) + `ref:` (identity). For form drafts, the input owns its text: platform constraints guard the draft, a typed event commits it (`ref:`/`FormData` at the boundary), and pre-fill is a server-rendered attribute. `bind:` anywhere is a located compile error with migration guidance.

  Also removed: the deprecated one-bag `machine(config)` form (use `machine(context, behavior)`), and data-only client machines now accept no events at all (`send` is a compile error — they are seed-and-display). The wire's reserved `@`-prefix rejection stays as defense-in-depth.

  Additional 2.0 surface trims: `defineDirective`/`invoke` and the `Directive*` types leave the public `/template` barrel (documented but unusable from `.stator` files — the directive namespace is closed; a future custom-directive system would be global configuration), and the `StatorDirectiveAttributes` type no longer advertises `bind:`/`class:*`/`style:*` forms the compiler rejects. The Toolchain tier of `/server` is documented as reserved to move to `@statorjs/stator/server/runtime` in a 2.x minor.

### Patch Changes

- 65b70dd: Seam consolidation: cross-tier contracts now have one implementation each. The attribute-value contract (`attrValue`/`sanitizeAttr`/`setAttr` in `wire/attr-value.ts`) is shared by static render, the live diff, the island writer codegen, and the wire applier — previously four drifting copies. Text interpolation shares `textValue` between render and patches, fixing a latent disagreement where a patched array value rendered comma-joined ("a,b") while the static render concatenated ("ab"). Island marker formats are shared constants (`wire/island-markers.ts`), and the component props type is computed once (`statorPropsType`) for both the `.d.ts` generator and the language-server virtual emit. New seam tests pin static-render ≡ patch-apply for attribute and text values, and `.d.ts` ≡ virtual-code props.

## 1.9.0

### Minor Changes

- bc06fb5: Attribute spread `{...rest}` now works in templates, on both elements and components. `<button {...rest}>` forwards a bag of attributes onto the element — static values (with the shared boolean/url semantics) and live machine `read(...)` values, which become real attribute bindings that patch on events — and `<Card {...rest} />` spreads into the component call in source order. This makes the `HTMLAttributes<Tag>` pattern practical: a component can extend a native element and forward every native attribute without hand-plumbing each one (`const { variant, ...rest } = Stator.props<HTMLAttributes<'button'> & { variant }>()` → `<button {...rest}>`). An item read (`read(item, …)`) or a directive invocation used as a spread value is rejected with a clear error.
- 49ff735: `on:` event directives can now be forwarded to a component. `<Button on:click={() => cart.send(…)}>` no longer errors — the parent packs component-level directives into a reserved bag, and the component reads one back with `Stator.forwarded('on:click')` and re-attaches it to whichever inner element it chooses (`<button on:click={onClick} {...rest}>`). This keeps directive syntax on both sides and leaves placement to the component author (no forced forwarding to the root). A forwarded handler that's absent renders no binding rather than crashing. `bind:`/`ref:` forwarding and client-island forwarding are not yet supported.
- 0e6eebd: Components can extend a native element's attributes with `HTMLAttributes<Tag>` — `Stator.props<HTMLAttributes<'button'> & { variant }>()` types and validates every native button attribute plus the component's own props, with no per-attribute forwarding. Attribute values accept live `read(…)` bindings as well as literals. Separately, `JSX.IntrinsicElements` is now typed per element, so a typo on a plain element (`<button typ=…>`) is a compile error; custom-element islands, `raw()` SVG, and unlisted tags stay permissive.
- 9cfd282: A machine instance in a template now types `state` to the machine's state-name union and `send()` to its event union, so `s.state === 'ready'` and `m.send({ type: 'SAVE', … })` autocomplete and a typo — a bad state name, event name, or event payload — is a compile error. Both were previously loose (`state: string`, `send({ type: string })`), so template typos slipped through.

## 1.8.0

### Minor Changes

- 2bac20f: Machines can declare a top-level `on:` — handlers that apply in any state, consulted only when the current state does not declare the event (a state-scoped handler always wins). This is the home for a completion event whose handling must not depend on an unrelated machine-wide state — e.g. a per-record save completing while the machine is busy reloading a collection. Without it, such a completion was silently dropped wherever the current state had no handler for it.
- 425f79d: Reactive regions (`each`/`when`/`match`/`defer`) are now delimited by HTML comment markers (`<!--s:id-->…<!--/s:id-->`) instead of a wrapper `<span style="display:contents">`. This fixes reactive lists and branches inside `<table>`/`<tbody>`/`<tr>`/`<select>`/`<ul>`, where the parser foster-parented the wrapper span out of its container and broke rendering — a reactive `each` of `<tr>` now works. It also stops the framework from injecting a node into your authored DOM, so CSS sibling/child selectors (`.a + .b`, `:nth-child`) match the elements you wrote. No API change; live-update patches address the same slot ids. Region-materializing patches parse through a `<template>`, so table-context fragments survive.

### Patch Changes

- 3fe4620: Fix JSX text whitespace: an inline space next to an interpolation is now preserved, so `{count} unsaved` renders with its space instead of `{count}unsaved`. Text after an expression was losing its leading space (the compiler skipped the text node's leading trivia); whitespace now follows JSX's own rules — inline spaces are significant, newlines and indentation between tags collapse.

## 1.7.1

### Patch Changes

- 23170d0: Data GET routes (`defineApiRoute({ method: 'GET', reads: [...] })`) now type `machines` off the `reads:` tuple, so `machines.SomeMachine` is a typed read proxy instead of `unknown` — selector access typechecks without a cast, and a mistyped machine name is a compile error. A route with no `reads:` gets an empty `machines`.

## 1.7.0

### Minor Changes

- 3a8e5f5: Data GET routes: `defineApiRoute({ method: 'GET', reads, handler })` declares a read-only data route — the handler receives `machines` (read proxies keyed by machine name, the same shape a page render context uses) and structurally no `dispatch`, which is what makes handler reads safe. Machines hydrate under the session lock and the lock is released before the handler runs. A plain return value is served as JSON; a string takes its `Content-Type` from the URL's extension (`routes/feed.xml.ts` serves `/feed.xml` as `application/xml`; also `.txt`, `.ics`, `.csv`); a raw `Response` passes through verbatim. Synthesized responses carry a strong `ETag` and answer `If-None-Match` with a bodyless 304. Extension-named route files that export nothing route-shaped now error at discovery instead of being skipped, `/__sse` and `/__events` refuse route keys that target data routes, and the dev server warns when a `public/` file shadows a data route's URL.
- 9f3c287: `dispatchToApp(machine, event)` is now a method on both `StatorApp` and `DevApp` — the server-originated dispatch plane (webhooks, cron) no longer requires a `store` the dev server never exposed. The dev method follows the current store across rebuilds and runs through the Vite-loaded runtime, so SSE fan-out reaches live connections instead of a second module instance's empty registry. Also in this release: a route file exporting an HTTP-method name with the wrong constructor now errors at discovery instead of being silently skipped as a utility file, and a raw `Response` returned from an API route handler is recognized by shape (not only `instanceof`), with a warning when a return value is neither a `Response` nor a `{patches, directives}` envelope.
- 9f05605: Param segments compose with the data-route extension convention: `routes/p/[id].json.ts` serves `/p/:id.json` — the captured param excludes the literal `.json` (lazily, so dotted ids resolve), and the suffixed route ranks above a bare `/p/:id` page at match time, so a page and its data twin coexist at one URL depth. A rest segment carrying a suffix is an error at discovery.

## 1.6.1

### Patch Changes

- de7d779: Four documented types are now actually importable: `EntryEffect` and `AfterEntry` from `@statorjs/stator/machine` (the field types of the public `StateNode` shape), and `DispatchResult` / `DispatchError` from `@statorjs/stator/client` (what island `dispatch()` resolves with — previously described in the reference but unreachable for annotations). Type-only, no runtime change.

## 1.6.0

### Minor Changes

- e8a60dd: Event dispatch now signals its state instead of failing silently. The dispatching element carries `data-stator-pending` while its POST is in flight, live routes carry `data-stator-connection` on `<html>` (`connected` / `disconnected` / `stale`), every request gets a 10-second deadline instead of hanging on browser defaults, and failures fire a `stator:dispatch-error` window event (also shown as a row in the dev inspector). Island `dispatch()` results gain an `error` field saying whether the failure was `network`, `timeout`, or `http`.
- e8a60dd: Event POSTs are now idempotent and retried. Every machine-event dispatch carries a client-generated `eventId`; the server caches the response per session and replays a duplicate verbatim instead of re-applying it (keyed-list patches are positional, so a double-apply was never safe). On top of that, the client retries network failures and timeouts twice with backoff, reusing the same id — a tap on flaky wifi now recovers instead of silently dropping. Non-2xx responses and enhanced form submits are never retried.

### Patch Changes

- e8a60dd: Live pages resync instead of reloading after a dropped or stale SSE connection. The server already pushes a full initial sync on every fresh connection, so the client now just reopens the channel and lets that sync converge the page in place — scroll, focus, and island state survive where a reconnect previously forced a full page reload. The half-open-channel watchdog rebuilds the connection the same way.

## 1.5.2

### Patch Changes

- 3cb1fc3: Live pages recover from zombie SSE connections. The server heartbeat is now an observable data frame (`{"ping":true}`) instead of a comment, and the client runtime watches for it — two missed pings on a visible page closes the dead channel and reloads to re-sync. Fixes live updates silently stopping after device sleep or a silent network drop, which previously left pages looking connected while receiving nothing (surfaced as a refresh spinner that never stopped).

## 1.5.1

### Patch Changes

- 27d2efc: The circular-import subscription error now recommends the read/write split (a third machine reading both sides) and no longer suggests defining both machines in one module, which directory discovery — default exports only — cannot load.

## 1.5.0

### Minor Changes

- 9912f0c: Template internals are typecheckable in CI. `syncTypes` now also emits each template's virtual TSX under `.stator/check/` — add it to a project's tsconfig `rootDirs`/`include` and plain `tsc --noEmit` catches frontmatter and prop errors that previously surfaced only as runtime ReferenceErrors. Client-island d.ts props now derive from `static attrs` and accept live `read()` bindings, matching what the runtime always supported.
- 913edf3: Work-lifetime contract for state-anchored effects and timers. Entry effects are the load role — re-invoked on hydration when a process died mid-flight (same effectId), abortable via meta.signal on state exit. Transition effects are the command role — at-most-once, never re-invoked. `after` timers re-arm on hydration with elapsed credit, so restarts no longer silently kill countdowns. Machine-driven re-entries no longer refresh the session TTL, and out-of-band events for expired sessions are dropped instead of resurrecting fresh machines.

### Patch Changes

- bfda194: The dev server warns when a session machine self-reschedules through `after` with a data-loading entry effect on the loop — server-side polling that runs for sessions nobody is watching. After-rescue timeouts and app-machine housekeeping stay quiet.
- 9912f0c: The editor's virtual code applies the same HTML-to-TSX compatibility as the emitted check files — HTML comments, is:inline scripts, and unclosed void elements no longer produce false syntax errors in-editor, and offset mappings stay exact around every edit. One transform, both surfaces.

## 1.4.1

### Patch Changes

- 27c3e64: class:list and style:list specs re-resolve their machine reads against the current proxy on fan-out recompute — a long-lived SSE connection previously composed the attribute from the actor frozen at connect time, so the attribute never patched over a live connection.

## 1.4.0

### Minor Changes

- c1ead4a: Item reads work in attribute position — `checked={read(item, (i) => i.done)}`, `style={read(item, (i) => `width: ${i.pct}%`)}` — with the same semantics as machine attr reads (false/null removes the attribute, true renders it bare), patching the row's stable element id across moves.
- 4364f6e: Add `defer` for async data in synchronous routes. `defer(thunk, { ready, error })` marks an async region the framework resolves outside the sync render — the thunk is kicked during render, awaited in parallel with every other defer on the page (bounded by the slowest), then rendered inline. Frontmatter stays synchronous; sync/already-resolved data fills with no placeholder. The thunk never runs under the `/__events` lock.

  `defer` is the one-shot, view-scoped door for async data (a machine is the reactive door). A machine read inside a defer arm is a build-time error — caught in the compiler, dev overlay, and editor — since a defer slot is static and never re-diffed. See the "Fetching data: defer vs a machine" recipe.

- c519a1d: `read(item, selector)` inside an `each` makes an item field live: a content change patches just that field in place instead of re-rendering the row (keyed and non-keyed), and identity churn no longer re-renders it. `read()` stays the one marker for live data — a plain `{item.field}` still renders once.

### Patch Changes

- c8ced68: Dev inspector: the change-flash no longer masks the element it highlights (outline-only), and its styles are isolated in a low-priority `@layer stator-inspector` so your app's styles always win.
- 8becc64: Dev inspector: the toolbar is now a `<stator-inspector>` custom element with a shadow root, so an app's global styles (e.g. a bare `button` reset) can no longer restyle it. The element flash stays document-level in the lowest-priority `@layer stator-inspector` — the app still always wins over anything the inspector paints on the page.
- 18e5004: Dev inspector: live (SSE) updates now show their apply time in the panel, and the element flash only fires while the drawer is open.
- c224272: An item read is owned by its `each` row, and the compiler now enforces the placement that implies: `read(item, …)` inside a `when`/`match`/`defer` arm, reading an outer item from a nested `each`, or inside a `class:list`/`style:list` spec are compile-time errors that name the fix. Arms re-render without their row — previously this crashed recompute at runtime.

## 1.3.0

### Minor Changes

- 3577147: Add `after` state timeouts: a state may declare `after: [{ delay, send }]` to dispatch `send` after `delay` ms in the state (armed on entry, cancelled on exit; `delay` may depend on context). The companion to entry effects — rescues a state whose entry effect never completes. Timers are in-memory and non-durable (a restart drops them); on fire the event is guard-dropped if the state has already moved on.

  Entry effects and `after` now also work on app-lifecycle machines, firing on wall-clock with no session (self-revalidating caches, circuit breakers). Also fixes a chained effect being dropped when one effect's completion triggers another.

- 19aa165: Entry effects. A state can now declare an `entry` async effect that the host schedules when the state is _entered_ — a fresh start at the initial state, or a value-changing transition; never on hydration. It reuses the transition-effect pipeline (host-scheduled off the session lock, at-most-once, completion re-enters through the normal event path and reaches live pages over SSE), minus the event argument, and its return is type-checked against the machine's event union like a transition effect.

  This is the trigger the reactive-load pattern needs: a machine that starts in `loading`, fetches in its entry effect, and moves to `ready`/`error`. A GET that first loads such a machine now persists the entered state (so it isn't re-created and re-fired next request) and schedules the effect off-lock after the response; the common GET with no entry effect stays a lock-free read.

## 1.2.2

### Patch Changes

- a1e027d: Language server: frontmatter is now modelled as a synchronous function body in the editor, matching the runtime. The virtual-code emitter hoists imports/types to module scope and places the executable frontmatter inside the render function, so a top-level `await` (or `return`) in a `.stator` frontmatter is flagged as a TypeScript error in-editor instead of being silently accepted. Closes a divergence where the editor typechecked frontmatter at module scope — where top-level `await` is legal — while the runtime wraps it in a sync function.

## 1.2.1

### Patch Changes

- d0963de: Security hardening across the server, engine, template, and wire layers. Same-origin apps are unaffected; the behavior changes only reject abusive or unsafe inputs.

  - **Engine `@set` is no longer dispatchable from the wire.** The built-in `@set` context-write (which powers client-island `bind:value`) is now honored only by client-island actors; server actors ignore it and `/__events` rejects any reserved `@`-prefixed event with a 400. Previously a client could `@set` arbitrary context on any session machine, bypassing every guard (privilege escalation / identity forgery).
  - **Static file serving is contained to its root.** `/static/*` now verifies the resolved path stays under `staticDir`, closing an absolute-path escape (`/static//etc/passwd`) that allowed unauthenticated arbitrary file reads.
  - **URL-scheme sanitization.** `href`/`src` and other url-bearing attributes strip `javascript:`/`vbscript:` (both at render and on live diffs; `data:` images preserved); navigation directives and server redirects reject `javascript:`/`vbscript:`/`data:` targets and only bounce back to a same-origin `Referer`.
  - **Attribute escaping** now also escapes single quotes (`'`), closing a single-quoted-attribute breakout.
  - **CSRF origin check.** Mutating routes (`/__events` and API routes) reject browser requests whose `Sec-Fetch-Site`/`Origin` is cross-site; cookieless server-to-server callers are unaffected.
  - **Session-lock timeout.** A hung mutation no longer wedges a session's mutation path indefinitely.
  - **`style:list`** reactive property values are cut at the first `;` to prevent CSS declaration injection.

## 1.2.0

### Minor Changes

- 1b8eb1f: `rotateSession()` in API route helpers — the session-fixation defense for
  privilege changes. Call it on login and the whole session (every persisted
  machine) moves to a freshly minted id, with the response carrying the new
  cookie; call `rotateSession({ clear: true })` on logout and the old
  session's state is deleted outright. Backed by a new optional
  `renameSession` on the `Store` interface, implemented by all built-in
  stores (in-memory, Redis via atomic `RENAME`, cached write-through).

### Patch Changes

- 8739e88: Every server dispatch surface now reports whether the event actually
  committed, matching the client dispatch contract: API-route `dispatch()`
  and `dispatchToApp()` both return `{ committed: boolean }`. Login-style
  handlers can distinguish a guard-dropped event (wrong credentials) from a
  committed one, and webhook receivers can tell a processed event from a
  guard-dropped duplicate.

## 1.1.1

### Patch Changes

- e8871d3: Port collisions stopped being stack traces. The dev server now shifts to the
  next free port when the requested one is busy (noted in the banner) and
  probes a free HMR websocket port, so two Stator apps run side by side
  without fighting over 24678. Production stays strict about its port but
  fails with a one-line message instead of an unhandled `EADDRINUSE`.
