---
"@statorjs/stator": minor
---

The event gate checks the machine as well as the event type.

A page's events were taken when the page sent that event type to any machine. One page that sent `CLEAR` to its cart let a browser post `CLEAR` to every other machine it could reach. An event is now taken only when its machine is one of the page's own, and its type is one the page sends. A page's own machines are those the route names and those its code imports, however far down, as an island that dispatches does.

- **A route with a send the build cannot read is still open, but only for its own machines.** It used to accept every event of every machine.
- **The build manifest lists each route's machines** beside its event types. A `dist` built before this has none listed and is gated by type alone until it is built again.
- A machine whose `name` is not written as a literal cannot be listed, and leaves the routes that import it gated by type alone.
- An island that dispatches to a machine imported from outside the app, which the route does not name, is refused. Name the machine in the route's `machines`.

`serverOnly`, `access` and guards are unchanged, and are still what decides who may send an event.
