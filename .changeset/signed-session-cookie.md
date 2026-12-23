---
"@statorjs/stator": minor
---

The session cookie is signed when the app has a secret. With `secret` set in `stator.config.ts`, or `STATOR_SECRET` in the environment, Stator signs every session id it issues and takes back only an id whose signature verifies. A client can no longer send a well-formed session id of its own making and be given a session under it. A visitor who was signed in before the secret was set stays signed in: an unsigned id is kept when the store already holds that session, and its cookie is set again with a signature. Without a secret the cookie is unsigned, as before, and `stator start` logs a warning in production. Changing the secret ends every session. A secret is required in 4.0.
