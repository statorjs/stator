---
"@statorjs/stator": major
---

A shared machine can have an instance per key.

- **`key` on a shared machine** is a schema for a key, a string or a number, and gives the machine an instance for each one. `Machine.at(key)` names an instance on a page, in a route's `dispatch` and in `app.dispatch`. Naming a machine that has a key without one is a type error.
- **A page's machines can be a function of the request**: `Stator.machines((request) => [StaffMachine, OrgCustomers.at(request.params.org)])`. It is how a page names an instance, since which one is the request's to say. The function runs before the rest of the frontmatter, the page renders once every instance it names is ready, and it uses the request and nothing else the frontmatter declares. The compiler holds it to reading: it is an arrow that returns its array directly, and a key is made of the request and what is on it, a constant and `??`. A change of shape is the key schema's. A list still works for machines with no key.
- **`access` is given the key** as its second argument: `access: (claims: Member | undefined, key: string) => claims?.orgId === key`. The key's type is checked against what the schema gives, and `meta.key` in an effect is typed from it, so a branded key stays branded. The key is checked against the schema first, and the rule is asked before an instance is started.
- **An instance starts when something first reaches it** and is held in memory. Its entry effect is how it fills itself, and effects read the key as `meta.key`. Each instance has its own state, effects and `after` timers.
- **A page is patched by its own instance.** Fan-out is by instance, so a change to one key reaches the pages that show that key.
- **A page's events go to the instance it named.** An event for an instance the page's render did not reach is refused.
- A key that does not fit its schema is a page that is not found, and a refusal with `code: 'invalid'` from `dispatch`.
- `at(undefined)` and `at(null)` name nothing, for a key read from claims a visitor may not have. The page's `canReach` says no.
- `defineRoute` and `defineDataRoute` take the same function as `machines`, and a page's `render` is handed its machines in order as a third argument.
- A machine's name cannot hold a `[`.

Not built yet for a machine with a key: `persist`, `peers`, `subscribes`, and `dispatch` from an island. A machine holds at most 10,000 instances.
