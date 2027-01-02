---
"@statorjs/stator": major
---

A machine's events are declared with `events()` and nowhere else, so every event the server takes has something to check it against.

- **`events: {} as MyEvents` is gone.** It is a type error on the `events` line, and `defineMachine` throws for it. Declare the map: `browserAllowed(schema)` for an event a page sends, `browserAllowed()` for one with no payload, `serverOnly<T>()` for one only server code raises.
- **A machine with no `events` handles none.** A handler for an event that is not declared is a type error, and an error when the machine is defined. A machine that only holds state needs no `events` at all.
- **The `serverOnly: [...]` list is removed.** Mark the event in the map with `serverOnly<T>()`, or `serverOnly(schema)` to keep a schema. A machine that still lists an unmarked event throws with that instruction.
- **`events.schemas` is removed from the config**, along with the list `stator dev` printed and the pass `stator check` ran under `'require'`. A config that still sets it throws and says to remove the key.
- `events()` takes a map. Called with none it declared nothing that could be checked.
- A def's `events` is always there, empty for a machine that declares none, and `describeMachine().declared` is always a list.

The value `events()` returns is still the event union, so `type CartEvent = typeof CartEvents` goes on naming it for an effect's return type. A client `machine()` is not affected: its events never come from outside, so `events: {} as MyEvents` there stays a type and nothing more.
