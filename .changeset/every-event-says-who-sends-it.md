---
"@statorjs/stator": major
---

Every event of every machine says who sends it.

In an `events()` map each entry is now `browserAllowed(schema)` or `browserAllowed()` for an event a page, a form or an island may send, or `serverOnly<T>()` or `serverOnly(schema)` for one only server code sends. A bare schema or `null` is a type error, and `defineMachine` throws for it and names the event. The rule held only for a shared machine with an `access` rule. It now holds for session machines and for shared machines with no rule as well.

The reason is the session machine. Its own browser could post any event it handled, and that included an effect's completion, such as the event that says a charge was approved. Nothing asked whether a browser was meant to send it. Marking is how the question gets asked.

To migrate, go through each machine's `events()` map. An event a template, a form or an island sends becomes `browserAllowed(…)`. An event an effect returns, an `after` timer sends or a flow delivers becomes `serverOnly(…)`. A shared machine with no `access` rule takes nothing from a browser, so all of its events are `serverOnly`.
