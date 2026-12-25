---
"@statorjs/stator": minor
---

A guard can read who sent the event.

A guard's helpers gain `sender<T>()`, which is `{ system: true }` or `{ system: false, claims }`. A machine that is not one session's own, such as an app machine, can now decide who may change it:

```ts
when: (_ctx, _ev, { sender, refuse }) => {
  const who = sender<Staff>()
  return who.system || who.claims?.role === 'admin' || refuse('forbidden')
},
```

A browser's event is a person's, with the session's claims. A route's `dispatch` is sent for the person whose request it is, and takes the system's authority only with `{ as: system }`, where `system` is exported from `@statorjs/stator/server`. `app.dispatchToApp`, `boot`, an `after` timer and an effect's completion are the system's, the app's own code acting with no person asking. `dispatch` and `dispatchToApp` take `{ as: claims }` to send for someone else.

A subscription keeps the sender. An event a session machine passes on to an app machine reaches that machine's guard as sent by the person who sent the first one, so the permission check can sit in the machine that holds the data.

`actor.send` takes the sender as a second argument, and with none it is a person with the claims `createActor` was given. An `actor.on` listener is given the sender after the emitted event.
