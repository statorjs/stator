---
"@statorjs/stator": major
---

A shared machine can have an instance per key.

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

An island sends to an instance with `dispatch(Machine.at(key), event)`, which reaches an instance its page named.

Not built yet for a machine with a key: `peers` and `subscribes`.
