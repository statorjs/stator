---
"@statorjs/stator": major
---

A shared machine can have an instance per key.

- **`key` on a shared machine** is a schema for a key, a string or a number, and gives the machine an instance for each one. `Machine.at(key)` names an instance in `Stator.machines([…])`, in a route's `dispatch` and in `app.dispatch`. Naming a machine that has a key without one is a type error.
- **`access` is given the key** as its second argument: `access: (claims: Member | undefined, key: string) => claims?.orgId === key`. The key's type is checked against what the schema gives, and `meta.key` in an effect is typed from it, so a branded key stays branded. The key is checked against the schema first, and the rule is asked before an instance is started.
- **An instance starts when something first reaches it** and is held in memory. Its entry effect is how it fills itself, and effects read the key as `meta.key`. Each instance has its own state, effects and `after` timers.
- **A page is patched by its own instance.** Fan-out is by instance, so a change to one key reaches the pages that show that key.
- **A page's events go to the instance it named.** An event for an instance the page's render did not reach is refused.
- A key that does not fit its schema is a page that is not found, and a refusal with `code: 'invalid'` from `dispatch`.
- `at(undefined)` and `at(null)` name nothing, for a key read from claims a visitor may not have. The page's `canReach` says no.
- A route written with `defineRoute` names an instance in its `render` with `instanceAt(Machine.at(key))`, from `@statorjs/stator/template`.
- A machine's name cannot hold a `[`.

Not built yet for a machine with a key: `persist`, `peers`, `subscribes`, and `dispatch` from an island. A machine holds at most 10,000 instances.
