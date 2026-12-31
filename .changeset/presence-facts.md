---
"@statorjs/stator": minor
---

`Sessions` says when a session opens a live page and when it leaves, so a machine can keep a list of who is here.

```ts
export const joined = defineFlow({
  from: Sessions,
  event: 'connected',
  when: (_page, { who }) => who.session,
  send: (page, _helpers, session) => to(Room.at(page.params.id), { type: 'JOINED', session }),
})
```

- **`connected`** is announced when a session opens a live page it did not already have open, with the page's `route` and `params`.
- **`disconnected`** is announced when the session's last connection to that page goes, with a `reason`: `asleep` when the browser let the connection go because the tab was hidden, and `offline` for a closed tab or a lost network.
- **Two tabs on one page are one arrival and one departure**, and a page that reconnects within 30 seconds never left. `realtime.offlineAfterMs` sets that wait.
- **A hidden tab tells the server why it is letting go**, with a small request to `/__away` before it closes its connection.
- **These are this process's alone.** A restart announces nothing for the connections it dropped, so a list kept from these facts is held in memory and not persisted. Each page reconnects and is announced again.

An app with no flow that hears them pays nothing.
