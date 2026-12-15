---
'@statorjs/stator': minor
---

The `serverOnly: [...]` list on `defineMachine` is deprecated. Mark the event in the `events()` map instead, with `serverOnly<T>()` or `serverOnly(schema)`, which says the same thing beside the event's type. Nothing changes at runtime: the list keeps working through 3.x, including together with the map, and is removed in a later major. Editors show it struck through.
