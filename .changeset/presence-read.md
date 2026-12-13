---
'@statorjs/stator': minor
---

`presence.sessions()` says which sessions have a live page open right now: one entry per session, route pattern and params, with the number of connections it holds. `boot.ts` receives `presence` on its context and a `StatorApp` carries it as `app.presence`, so a poll loop can work often for what someone is watching and rarely for the rest. It reads this process's connections only.
