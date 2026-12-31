---
"@statorjs/stator": major
---

What happens between machines is a flow, and a machine no longer has `subscribes`.

```ts
// flows/orders.ts
import { defineFlow, to } from '@statorjs/stator/server'

export const reserve = defineFlow({
  from: Cart,
  event: 'CHECKED_OUT',
  send: (order) => to(Inventory, { type: 'RESERVE', items: order.items }),
})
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
- **No event is handed a session's id.** The `sourceSessionId` a subscription added to an event is gone. An event that needs to name a session carries a `SessionRef`, which `sender().session` and a flow's `who.session` give.

**To move a subscription:** take the entry out of the machine's `subscribes` and write it as a flow from the machine that emits, sending to the machine that subscribed. A machine that still declares `subscribes` throws where it is defined and says so.

`stator build` carries the `flows/` directory, and a change to a flow does not reset any machine's stored state.
