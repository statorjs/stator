---
'@statorjs/stator': patch
---

An `after` timer on a session machine's initial state fires. A machine that had only just been created was not saved unless something else committed it, and the timer's event is dropped for a machine the store does not hold, so the timer never moved the machine and every page load started the countdown again. A new session machine whose initial state declares `after` is now saved by the request that creates it. App machines were not affected. This release resets every session once, as any change to the engine does.
