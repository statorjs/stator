---
"@statorjs/stator": major
---

A shared machine with an `access` rule says who sends each of its events.

An `access` rule lets browsers reach a shared machine, and until now every event not marked `serverOnly` was then open to them. Adding the rule to show a machine on a page opened its events without anyone deciding to.

- **`browserAllowed(schema)` marks an event a page, a form or an island sends**, and `browserAllowed()` marks one with no payload. The payload is checked as any event's is.
- **A shared machine with an `access` rule must mark every event** `browserAllowed` or `serverOnly`. A bare schema or `null` there is a type error on the `events` line, and `defineMachine` throws for it and names the event.
- **A session machine and a shared machine with no `access` rule are unchanged.** Only its own session reaches the first and no browser reaches the second, so a bare entry is fine. `browserAllowed` may still be written there.

`browserAllowed` says a browser may send the event. It does not say which visitor may: that is still the guard on the transition.

To move a machine over, go through the events of each shared machine that has `access`. One a template's `send`, a form or an island's `dispatch` sends becomes `browserAllowed(…)`. One that only an effect, a timer, a flow or server code sends becomes `serverOnly<T>()`.
