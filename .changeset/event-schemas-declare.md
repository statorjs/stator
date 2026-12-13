---
'@statorjs/stator': minor
---

A machine can declare its events as a map of payload schemas: `events: events({ ADD: v.object({ by: v.number() }), RESET: null })`, with `events` and `serverOnly` from `@statorjs/stator/machine`. The event union is inferred from the map, so guards, actions and effects are typed with no separate union, and a schema is any Standard Schema validator the app brings (Valibot, Zod, ArkType). `serverOnly<T>()` and `serverOnly(schema)` mark an event the browser may not send. Nothing validates with the map yet, and `events: {} as Events` works as before. This release changes the engine, so sessions reset once on upgrade.
