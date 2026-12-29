---
"@statorjs/stator": minor
---

An action and a transition's effect are told who sent the event, as a guard is.

- **`sender()` is in an action's helpers**: `do: (ctx, ev, { sender }) => …`.
- **`meta.sender()` is in a transition's effect**, and says who sent the event the effect follows. The effect's completion is still sent by the system.

A shared machine can now keep something for the person who asked without an id in the event. A state's entry effect follows no event and has no `sender`.
