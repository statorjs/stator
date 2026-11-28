---
'@statorjs/stator': minor
---

A guard's refusal reaches the caller: `/__events` answers 422 with `refusal` in the envelope, and API-route `dispatch` and `dispatchToApp` return `{ committed, refusal? }`. A bare `committed: false` is unchanged.
