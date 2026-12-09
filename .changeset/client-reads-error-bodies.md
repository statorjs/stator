---
'@statorjs/stator': minor
---

The client reads the body of a non-2xx `/__events` response, so the server's error message reaches `dispatch()` as `error.message`. `DispatchResult` is now a union on `ok`, and a malformed 200 resolves `ok: false` instead of rejecting.
