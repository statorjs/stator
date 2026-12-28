---
"@statorjs/stator": major
---

The names 3.1 deprecated are removed.

| Removed | Use | Where |
| --- | --- | --- |
| `Stator.reads([...])` | `Stator.machines([...])` | a route's frontmatter |
| `reads: [...]` | `machines: [...]` | `defineRoute`, `defineApiRoute`, `defineDataRoute` |
| `reads: [...]` | `peers: [...]` | `defineMachine` |
| `helpers.reads`, `{ reads }` | `helpers.peers`, `{ peers }` | actions, guards and selectors |
| `ReadsMap` | `PeersMap` | types |
| `defineApiRoute({ method: 'GET', … })` | `defineDataRoute({ … })` | a read-only data route |

Each is a type error where it is written. A definer that is still handed `reads` or `method` at runtime throws with the new name, so a plain JavaScript app is told too. A definition no longer carries a `reads` alias beside `machines` or `peers`, `describeMachine()` no longer lists `reads`, and a helpers object built by hand for a test needs `peers` alone.

Renaming inside a machine changes its source, so that machine's persisted state is reset once, as it is for any change to a machine.
