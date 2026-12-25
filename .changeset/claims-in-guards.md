---
"@statorjs/stator": minor
---

A guard can read its session's claims.

A guard's helpers gain `claims<T>()`, which returns the claims of the session the machine belongs to, the same ones `stator(c).claims<T>()` reads. A check on who is signed in no longer needs the role copied into a session machine for `peers` to read:

```ts
when: (_ctx, _ev, { claims, refuse }) =>
  claims<Staff>()?.role === 'admin' || refuse('forbidden'),
```

The claims are read as they stand when the event is sent. A handler that sets claims and then sends has its guard read the new ones, and an effect's completion or a timer reads what the session has stored. An app machine and a machine in an island belong to no session and get `undefined`. `createActor` takes a `claims` option for tests.
