---
"@statorjs/stator": minor
---

`stator check` refuses two mistakes between machines.

- **Flows that set one another off without end.** A chain of flows that leads back to where it began is an error that names each flow in it.
- **An event a flow or an `after` timer sends to a shared machine that a browser may send too.** A browser the machine's `access` rule lets in could send the same event and be taken for the server. Mark the event `serverOnly`. A shared machine with no `access` rule is reached by no browser and is not held to this, and neither is a session machine.

Both are read from the source, so a flow or a timer written in a way the check cannot follow is not covered.

The list of open events printed when the dev server starts is gone. The check replaces it.
