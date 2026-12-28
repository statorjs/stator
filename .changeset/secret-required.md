---
"@statorjs/stator": major
---

An app needs a secret, and the session cookie is always signed. The server takes back only a session id it issued, so a client can no longer send one of its own making and be given a session under it.

- **In production an app does not start without one.** `stator start`, and `createApp` under `NODE_ENV=production`, throw at boot and name the fix: set `STATOR_SECRET` where the app runs, or `secret` in `stator.config.ts`. `stator build` prints a note when none is set where it builds.
- **The dev server needs none.** It makes a secret the first time and keeps it in `.stator/dev-secret`, which is not committed, so a session outlives a restart of the dev server.
- **Outside production `createApp` makes one for the process**, which covers tests and a preview run with `NODE_ENV` set to something else.
- **A session id with no signature is not taken.** 3.5 kept one when the store already held that session, to carry visitors over to a signed cookie. That is gone: a visitor whose cookie was never signed starts a new session.
- **A test that names its own session id** must sign it. Take the cookie from a first response instead, which is signed already.
- The signed-cookie methods no longer throw for a missing secret, since there always is one.

Set `STATOR_SECRET` on every deployment before upgrading. `stator secret` prints a new one and writes nothing, so it works on any machine Stator runs on.
